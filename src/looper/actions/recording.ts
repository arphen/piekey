// The pedal: count-in, recording, overdubbing, ending on the bar. By hand, by pickup switch or by the first strum.

import { IDLE_BEAT } from "../../song/pulse";
import { clampLoopBars, MAX_LOOP_BARS, resolveDynamicBarCut, resolveDynamicCycleCut } from "../presets";
import { toPlaybackConfig } from "../workspace";
import type { LooperCore } from "./core";
import { clearPoll, getActivePart } from "./stage";
import { finishTake, followOpening, launchOpeningIfReady } from "./takes";

const SWITCH_GUARD_MS = 320;
const DOUBLE_FLIP_WINDOW_MS = 750;
const STRUM_RMS_THRESHOLD = 0.018;

/**
 * True once the AudioWorklet has actually delivered PCM up to `targetFrame`.
 * Checking `currentFrame` alone would cut up to 2048 samples (~43 ms) early while the last chunk is still
 * buffered on the audio thread; a short wall-clock stall guard prevents hanging if capture stops or is mocked.
 */
function captureReady(engine: LooperCore["engine"], targetFrame: number): boolean {
  if (engine.capturedUntil >= targetFrame) return true;
  return engine.currentFrame >= targetFrame + Math.round(engine.sampleRate * 0.18);
}

/** Ensure audio context & shared mic stream are open before recording. */
export async function prepareForRecording(core: LooperCore): Promise<boolean> {
  const { input } = core.now;
  const { setError } = core.set;
  setError("");
  const engine = core.engine;
  try {
    await engine.init();
    if (input.status !== "listening" || input.paused) {
      await input.start();
    }
    const stream = input.stream?.() ?? null;
    if (!stream) {
      setError("Enable your guitar input below before recording.");
      return false;
    }
    const ok = await engine.attachInputStream(stream);
    if (!ok) {
      setError("Could not attach the audio input to the looper.");
      return false;
    }
    return true;
  } catch {
    setError("Audio could not start. Click Record once more.");
    return false;
  }
}

/** Start polling the AudioContext sample frame for bar-accurate recording / overdub transitions. */
export function startRecordingPoll(core: LooperCore): void {
  const { setPhase, setStatusNote } = core.set;
  clearPoll(core);
  core.pollTimer = window.setInterval(() => {
    const engine = core.engine;
    const job = core.job;
    if (!job) return;
    const heardFrame = engine.heardFrame;

    if (core.now.phase === "count-in" && heardFrame >= job.startFrame) {
      setPhase("recording");
      setStatusNote(
        job.dynamic
          ? "Recording — play as many bars as you want, then flip switch (or Space) after your last bar to loop in-phase."
          : `Recording ${job.bars} ${job.bars === 1 ? "bar" : "bars"} — auto-closes on Beat 1 (flip anytime to cut early).`,
      );
    } else if (core.now.phase === "armed-overdub" && heardFrame >= job.startFrame) {
      setPhase("overdubbing");
      setStatusNote(
        job.dynamic
          ? "Overdubbing — play 1×, 2×, or more cycles, then flip switch (or Space) after your last bar to lock in."
          : "Overdubbing — auto-closes on Beat 1.",
      );
    }

    const taking = core.now.phase === "recording" || core.now.phase === "overdubbing";
    const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + core.settings.offsetTrimMs);
    const latencyFrames = Math.round((latencyMs / 1000) * engine.sampleRate);
    if (taking) followOpening(core, job, latencyFrames);
    if (taking && job.unquantizedFree && job.freeStopFrame !== undefined) {
      if (captureReady(engine, job.freeStopFrame + Math.round(engine.sampleRate * 0.06))) {
        const done = job;
        core.job = null;
        clearPoll(core);
        finishTake(core, done);
      }
      return;
    }
    if (taking && job.endFrame !== null) {
      if (captureReady(engine, job.endFrame + latencyFrames + 128)) {
        const done = job;
        core.job = null;
        clearPoll(core);
        finishTake(core, done);
      }
    }
  }, 16);
}

/** Begin recording Layer 1. Dynamic ("free") stays open-ended until the player flips to cut! */
export async function beginFirstLayer(core: LooperCore, immediateFromStrumFrame?: number, triggeredBySwitch = false): Promise<void> {
  const { setActiveBars, setGrooveMuted, setPendingCut, setDrumsPlaying, setPhase, setStatusNote } = core.set;
  core.sessionLoadGen++;
  const gen = ++core.actionGen;
  const ok = await prepareForRecording(core);
  if (!ok || !core.alive || !core.now.active || core.actionGen !== gen) return;
  const engine = core.engine;

  const s = core.settings;
  // Dynamic mode OR switch-triggered when on default Free: NEVER auto-stop at 4 bars!
  const isDynamic = s.barChoice === "free";
  const nominalBars: number = s.barChoice === "free" ? 4 : clampLoopBars(s.barChoice);
  setActiveBars(nominalBars);
  const totalB = nominalBars * s.beatsPerBar;
  const sr = engine.sampleRate;
  const spb = 60 / s.bpm;
  const loopSamples = Math.round(totalB * spb * sr);

  const unquantizedFree = isDynamic && immediateFromStrumFrame !== undefined && !triggeredBySwitch && s.groove === "off";
  if (unquantizedFree) {
    setGrooveMuted(true);
  } else {
    setGrooveMuted(false);
  }

  engine.setCountOutBoundary(null);
  setPendingCut(null);
  const preFrames = Math.round(0.25 * sr);
  const currentPartId = core.activePartId;

  // Drums already rolling: they keep playing, one full bar is counted over them, and the take starts on the next 1
  if (core.drumsPlaying && engine.isJamOnly() && immediateFromStrumFrame === undefined) {
    const boundary = engine.nextBarBoundary(s.beatsPerBar - 0.5);
    engine.attachToRunningGroove({
      bpm: s.bpm,
      beatsPerBar: s.beatsPerBar,
      totalBeats: totalB,
      loopSamples,
      cycleStartTime: boundary.timeS,
    });
    engine.beginCaptureRetention(Math.max(0, boundary.frame - preFrames));
    core.job = {
      kind: "first",
      partId: currentPartId,
      dynamic: isDynamic,
      unquantizedFree: false,
      startFrame: boundary.frame,
      endFrame: isDynamic ? null : boundary.frame + loopSamples,
      loopSamples,
      baseLoopSamples: loopSamples,
      totalBeats: totalB,
      bpm: s.bpm,
      bars: nominalBars,
      layerIndex: 0,
      reanchorOnFinish: isDynamic,
    };
    core.drumsPlaying = false;
    setDrumsPlaying(false);
    setPhase("count-in");
    setStatusNote("Counting in over the drums…");
    startRecordingPoll(core);
    return;
  }

  if (immediateFromStrumFrame !== undefined && !triggeredBySwitch) {
    // `immediateFromStrumFrame` is already in the capture timeline (delayed by input lag).
    // For quantized on-strum, anchoring the transport `latencyFrames` earlier places Beat 2 of the drums
    // exactly one beat after the strum was played, and makes `startFrame + latencyFrames` land back on the strum.
    const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + s.offsetTrimMs);
    const latencyFrames = Math.round((latencyMs / 1000) * sr);
    const startFrame = unquantizedFree ? immediateFromStrumFrame : immediateFromStrumFrame - latencyFrames;
    const anchorTimeS = startFrame / sr;
    engine.beginCaptureRetention(Math.max(0, immediateFromStrumFrame - preFrames));
    engine.startTransport({
      bpm: s.bpm,
      beatsPerBar: s.beatsPerBar,
      totalBeats: totalB,
      loopSamples,
      countInBeats: 0,
      anchorTimeS,
    });
    core.job = {
      kind: "first",
      partId: currentPartId,
      dynamic: isDynamic,
      unquantizedFree,
      startFrame,
      endFrame: isDynamic ? null : startFrame + loopSamples,
      loopSamples,
      baseLoopSamples: loopSamples,
      totalBeats: totalB,
      bpm: s.bpm,
      bars: nominalBars,
      layerIndex: 0,
      reanchorOnFinish: isDynamic,
    };
    core.drumsPlaying = false;
    setDrumsPlaying(false);
    setPhase("recording");
    setStatusNote(
      isDynamic
        ? "Recording — Space or switch after last bar to loop."
        : `Recording ${nominalBars}b — auto-closes on Beat 1.`,
    );
    startRecordingPoll(core);
    return;
  }

  // Always give a clean 1-bar count-in so picking hand returns to the strings on Beat 1!
  const countInBeats = s.beatsPerBar;
  const { cycleStartFrame } = engine.startTransport({
    bpm: s.bpm,
    beatsPerBar: s.beatsPerBar,
    totalBeats: totalB,
    loopSamples,
    countInBeats,
  });

  engine.beginCaptureRetention(Math.max(0, cycleStartFrame - preFrames));
  core.job = {
    kind: "first",
    partId: currentPartId,
    dynamic: isDynamic,
    unquantizedFree: false,
    startFrame: cycleStartFrame,
    endFrame: isDynamic ? null : cycleStartFrame + loopSamples,
    loopSamples,
    baseLoopSamples: loopSamples,
    totalBeats: totalB,
    bpm: s.bpm,
    bars: nominalBars,
    layerIndex: 0,
    reanchorOnFinish: isDynamic,
  };
  core.drumsPlaying = false;
  setDrumsPlaying(false);
  setPhase("count-in");
  setStatusNote(`Count-in (${s.beatsPerBar} beats)…`);
  startRecordingPoll(core);
}

/**
 * End an active Layer 1 recording or dynamic multi-cycle overdub cleanly on a full bar / cycle boundary.
 * Snaps forward if flipped within ~1/2 beat of finishing a bar; otherwise cuts back to the most recent
 * completed full bar (or loop cycle multiple) and immediately loops playback in-phase!
 */
export function endTakeAtBar(core: LooperCore): void {
  const { setPendingCut, setStatusNote } = core.set;
  const engine = core.engine;
  const job = core.job;
  if (!job) return;
  const p = core.now.phase;
  const s = core.settings;

  if (p === "recording") {
    if (job.unquantizedFree) {
      const sr = engine.sampleRate;
      const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + s.offsetTrimMs);
      const latencyFrames = Math.round((latencyMs / 1000) * sr);
      // Wait briefly (~40-60 ms) for the audio played at Stop + worklet chunk to arrive so repeat-downbeat snapping sees it.
      job.finishing = true;
      job.freeStopFrame = engine.heardFrame + latencyFrames;
      if (captureReady(engine, job.freeStopFrame + Math.round(sr * 0.06))) {
        clearPoll(core);
        core.job = null;
        finishTake(core, job);
      } else {
        setStatusNote("Closing loop…");
      }
      return;
    }
    const sr = engine.sampleRate;
    const spb = 60 / job.bpm;
    const elapsedBeats = Math.max(0, (engine.heardFrame - job.startFrame) / (spb * sr));
    const targetBars = resolveDynamicBarCut(elapsedBeats, s.beatsPerBar);
    const totalB = targetBars * s.beatsPerBar;
    const newLoopSamples = Math.round(totalB * spb * sr);
    const newEndFrame = job.startFrame + newLoopSamples;

    job.dynamic = false;
    job.finishing = true;
    job.bars = targetBars;
    job.totalBeats = totalB;
    job.loopSamples = newLoopSamples;
    job.endFrame = newEndFrame;
    job.reanchorOnFinish = true;

    const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + s.offsetTrimMs);
    const latencyFrames = Math.round((latencyMs / 1000) * sr);
    if (captureReady(engine, newEndFrame + latencyFrames + 128)) {
      // Completed full bar(s) are already in the capture buffer — cut & start looping RIGHT NOW in-phase!
      const done = job;
      core.job = null;
      clearPoll(core);
      finishTake(core, done);
      return;
    }
    // Book or immediately join the pre-rendered opening so Beat 1 of Cycle 2 sounds without waiting for hardware lag.
    launchOpeningIfReady(core, job);
    // Snapped slightly forward (within the final beat, or still in Bar 1, or waiting <latencyMs) -> finish on Beat 1!
    const endTimeS = newEndFrame / sr;
    engine.setCountOutBoundary(endTimeS);
    setPendingCut({ endTimeS, endFrame: newEndFrame, targetBars });
    setStatusNote(`Finishing bar ${targetBars} — looping seamlessly on Beat 1…`);
    return;
  }

  if (p === "overdubbing") {
    const sr = engine.sampleRate;
    const spb = 60 / job.bpm;
    const baseBars = Math.max(1, s.activeBars);
    const baseBeats = baseBars * s.beatsPerBar;
    const maxCycles = Math.max(1, Math.floor(MAX_LOOP_BARS / baseBars));
    const elapsedBeats = Math.max(0, (engine.heardFrame - job.startFrame) / (spb * sr));
    const cycles = resolveDynamicCycleCut(elapsedBeats, baseBeats, maxCycles);
    const targetBars = baseBars * cycles;
    const totalB = targetBars * s.beatsPerBar;
    const newLoopSamples = job.baseLoopSamples * cycles;
    const newEndFrame = job.startFrame + newLoopSamples;

    job.dynamic = false;
    job.finishing = true;
    job.bars = targetBars;
    job.totalBeats = totalB;
    job.loopSamples = newLoopSamples;
    job.endFrame = newEndFrame;
    job.expandCycles = cycles;

    const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + s.offsetTrimMs);
    const latencyFrames = Math.round((latencyMs / 1000) * sr);
    if (captureReady(engine, newEndFrame + latencyFrames + 128)) {
      const done = job;
      core.job = null;
      clearPoll(core);
      finishTake(core, done);
      return;
    }
    launchOpeningIfReady(core, job);
    const endTimeS = newEndFrame / sr;
    engine.setCountOutBoundary(endTimeS);
    setPendingCut({ endTimeS, endFrame: newEndFrame, targetBars });
    setStatusNote(
      cycles > 1
        ? `Finishing ${cycles}× overdub (${targetBars} bars) on Beat 1…`
        : `Finishing overdub (${targetBars} bars) on Beat 1…`,
    );
  }
}

/** Arm an overdub to begin seamlessly on the upcoming Beat 1! */
export async function armOverdub(core: LooperCore, triggeredBySwitch = false): Promise<void> {
  const { setPendingCut, setPhase, setStatusNote } = core.set;
  const gen = ++core.actionGen;
  const ok = await prepareForRecording(core);
  if (!ok || !core.alive || !core.now.active || core.actionGen !== gen || core.now.phase !== "playing") return;
  const engine = core.engine;

  const first = core.layers[0];
  if (!first) return;
  const baseLoopSamples = first.rawBuffer.length;
  const { frame: startFrame } = engine.nextCycleBoundary();
  const s = core.settings;
  const totalB = s.activeBars * s.beatsPerBar;
  const sr = engine.sampleRate;
  engine.beginCaptureRetention(Math.max(0, startFrame - Math.round(0.25 * sr)));

  // Dynamic overdub stays open across 1×, 2×, 3×… multiples of the loop until you flip/Space to end!
  const isDynamic = triggeredBySwitch || s.barChoice === "free";

  core.job = {
    kind: "overdub",
    partId: core.activePartId,
    dynamic: isDynamic,
    unquantizedFree: false,
    startFrame,
    endFrame: isDynamic ? null : startFrame + baseLoopSamples,
    loopSamples: baseLoopSamples,
    baseLoopSamples,
    totalBeats: totalB,
    bpm: s.bpm,
    bars: s.activeBars,
    layerIndex: core.layers.length,
    expandCycles: 1,
  };
  setPendingCut(null);
  setPhase("armed-overdub");
  setStatusNote(
    isDynamic
      ? "Overdub armed — come in on Beat 1 (play 1× or more cycles, flip switch to lock in · 2× flip stops)."
      : "Overdub armed — come in on the next Beat 1.",
  );
  startRecordingPoll(core);
}

export function cancelPendingRecord(core: LooperCore, keepDrums = false): void {
  const { setQueuedPartIdState, setQueuedRecordNewState, setPendingCut, setBeat, setDrumsPlaying, setPhase, setStatusNote } = core.set;
  core.actionGen++;
  clearPoll(core);
  if (core.job?.openingLayerId) core.engine.removeLayer(core.job.openingLayerId);
  core.job = null;
  core.queuedPartId = null;
  core.queuedRecordNew = false;
  setQueuedPartIdState(null);
  setQueuedRecordNewState(false);
  core.engine.endCaptureRetention();
  core.engine.setCountOutBoundary(null);
  setPendingCut(null);
  if (core.layers.length === 0) {
    // Calling off a count over rolling drums leaves the drums on; Stop silences everything
    const stillJamming = keepDrums && core.engine.returnToJam() === true;
    if (!stillJamming) {
      core.engine.stopTransport();
      setBeat(IDLE_BEAT);
    }
    core.drumsPlaying = stillJamming;
    setDrumsPlaying(stillJamming);
    setPhase("empty");
    setStatusNote("Recording cancelled.");
  } else {
    setPhase("playing");
    setStatusNote("Overdub cancelled.");
  }
}

/** Smart one-button pedal (Spacebar / center ring / guitar pad). */
export function pedalPress(core: LooperCore): void {
  const { setPhase, setStatusNote, setChainRepeatIndex } = core.set;
  const p = core.now.phase;
  if (p === "calibrating") return;
  if (p === "empty") {
    if (core.settings.startMode === "on-strum" && !core.drumsPlaying) {
      const gen = ++core.actionGen;
      void prepareForRecording(core).then((ok) => {
        if (!ok || !core.alive || !core.now.active || core.actionGen !== gen || core.now.phase !== "empty") return;
        setPhase("armed-strum");
        setStatusNote("Armed — play your first chord or note whenever you're ready.");
      });
    } else {
      void beginFirstLayer(core, undefined, false);
    }
    return;
  }
  if (p === "armed-strum" || p === "count-in" || p === "armed-overdub") {
    cancelPendingRecord(core, true);
    return;
  }
  // A second tap while the take is finishing must not throw the take away; Stop still cancels it.
  if ((p === "recording" || p === "overdubbing") && core.job?.finishing) return;
  if (p === "recording") {
    const job = core.job;
    if (job?.dynamic) {
      endTakeAtBar(core);
    } else {
      cancelPendingRecord(core);
    }
    return;
  }
  if (p === "overdubbing") {
    // Lock keeps the take whatever the bar setting: a fixed-length overdub plays out to the loop's end.
    endTakeAtBar(core);
    return;
  }
  if (p === "playing") {
    void armOverdub(core, false);
    return;
  }
  if (p === "stopped") {
    const engine = core.engine;
    const first = core.layers[0];
    if (!first) {
      setPhase("empty");
      return;
    }
    const gen = ++core.actionGen;
    void engine.init().then(() => {
      if (!core.alive || !core.now.active || core.actionGen !== gen || core.now.phase !== "stopped") return;
      const s = core.settings;
      const active = getActivePart(core);
      const activeFirst = active.layers[0];
      if (!activeFirst) {
        setPhase("empty");
        return;
      }
      if (!core.engineLayersSynced) {
        engine.loadPartLayers(active.layers.map(toPlaybackConfig), {
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: active.bars * s.beatsPerBar,
          loopSamples: activeFirst.rawBuffer.length,
          grooveAllowed: core.partPlayMode === "chain" ? active.groove : true,
        });
        core.engineLayersSynced = true;
      }
      core.chainRepeatIndex = 0;
      setChainRepeatIndex(0);
      core.scheduledSwapTime = -1;
      engine.startTransport({
        bpm: s.bpm,
        beatsPerBar: s.beatsPerBar,
        totalBeats: active.bars * s.beatsPerBar,
        loopSamples: activeFirst.rawBuffer.length,
        countInBeats: 0,
      });
      engine.setPartGrooveAllowed(core.partPlayMode === "chain" ? active.groove : true);
      setPhase("playing");
      setStatusNote(`${active.label} · ${active.name} playing.`);
    });
  }
}

export function togglePlayStop(core: LooperCore): void {
  const { setDrumsPlaying, setBeat, setQueuedPartIdState, setQueuedRecordNewState, setPendingCut, setPhase, setStatusNote } = core.set;
  const engine = core.engine;
  const p = core.now.phase;
  if (p === "calibrating") return;
  if (p === "empty") {
    core.actionGen++;
    if (core.drumsPlaying) {
      engine.stopTransport();
      core.drumsPlaying = false;
      setDrumsPlaying(false);
      setBeat(IDLE_BEAT);
    }
    return;
  }
  if (p === "armed-strum" || p === "count-in" || p === "recording" || p === "armed-overdub" || p === "overdubbing") {
    cancelPendingRecord(core);
    return;
  }
  if (p === "playing") {
    core.actionGen++;
    engine.stopTransport();
    core.queuedPartId = null;
    core.queuedRecordNew = false;
    setQueuedPartIdState(null);
    setQueuedRecordNewState(false);
    setPendingCut(null);
    setBeat(IDLE_BEAT);
    setPhase("stopped");
    setStatusNote("Paused — press Play to restart from Beat 1.");
  } else if (p === "stopped") {
    pedalPress(core);
  }
}

// Listen for first strum when in "armed-strum" phase!
export function listenForStrum(core: LooperCore) {
  const { phase } = core.now;
  const engine = core.engine;
  if (phase !== "armed-strum") {
    engine.setInputRmsListener(null);
    return;
  }
  core.armedStrumSince = performance.now();
  let triggered = false;
  engine.setInputRmsListener((rms, endFrame) => {
    if (triggered || core.now.phase !== "armed-strum") return;
    if (performance.now() - core.armedStrumSince < 180) return;
    if (rms >= STRUM_RMS_THRESHOLD) {
      triggered = true;
      engine.setInputRmsListener(null);
      const strumStartFrame = Math.max(0, endFrame - Math.round(engine.sampleRate * 0.02));
      void beginFirstLayer(core, strumStartFrame, false);
    }
  });
  return () => engine.setInputRmsListener(null);
}

// Wire live guitar pickup-switch impulses into hands-free count-in / dynamic last-bar cut / overdub / double-flip stop!
export function listenForSwitch(core: LooperCore) {
  const { setSwitchFlashSerial, setPendingCut, setBeat, setPhase, setStatusNote } = core.set;
  const engine = core.engine;
  engine.setSwitchFlipListener(() => {
    if (!core.settings.switchTrigger) return;
    const now = performance.now();
    // Ignore broadband transients immediately coinciding with a physical keystroke.
    if (now - core.lastKeydownAt < 260) return;
    setSwitchFlashSerial((n) => n + 1);
    const p = core.now.phase;
    if (p === "calibrating") return;

    // Quick double-flip while playing (first flip armed overdub <750 ms ago) -> stop playback immediately!
    if (p === "armed-overdub" && now - core.lastPlayFlipAt <= DOUBLE_FLIP_WINDOW_MS) {
      core.lastSwitchActionAt = now;
      core.lastPlayFlipAt = 0;
      clearPoll(core);
      core.job = null;
      engine.endCaptureRetention();
      engine.stopTransport();
      setPendingCut(null);
      setBeat(IDLE_BEAT);
      setPhase("stopped");
      setStatusNote("Stopped playback. Flip switch or press Space to resume from Beat 1.");
      return;
    }

    if (now - core.lastSwitchActionAt < SWITCH_GUARD_MS) return;
    core.lastSwitchActionAt = now;

    if (p === "empty" || p === "armed-strum") {
      // Flip switch -> 1-bar count-in, then open-ended recording until end flip!
      void beginFirstLayer(core, undefined, true);
      return;
    }
    if (p === "count-in") {
      cancelPendingRecord(core, true);
      return;
    }
    if (p === "recording") {
      // Already finishing: a second flip is ignored, as a second tap is. Stop cancels.
      if (!core.job?.finishing) endTakeAtBar(core);
      return;
    }
    if (p === "playing") {
      core.lastPlayFlipAt = now;
      void armOverdub(core, true);
      return;
    }
    if (p === "armed-overdub") {
      cancelPendingRecord(core);
      return;
    }
    if (p === "overdubbing") {
      // Already finishing: a second flip is ignored, as a second tap is. Stop cancels.
      if (!core.job?.finishing) endTakeAtBar(core);
      return;
    }
    if (p === "stopped") {
      pedalPress(core);
    }
  });
  return () => engine.setSwitchFlipListener(null);
}
