// A finished take becomes a track, on the grid or free.

import { type LooperCore } from "./core";
import { type InternalPart, type TakeSound, takeSoundFor, type RecordingJob, type InternalLayer, newTakeLayer } from "../workspace";
import { getActivePart, syncPublicLayers, forgetRemovedBefore } from "./stage";
import { declickSwitchFrames } from "../switchDetector";
import { earlyPickSamples, cleanRawLoopTake, computeWaveformPeaks, wrapLoopBuffer, estimatePocketShift, alignFreeLoop } from "../dsp";
import { tileNativeBlock } from "../parts";
import { processAndPushLayer, referenceTransients } from "./trackSound";
import { scheduleAutoSave } from "./autosave";
import { addLayerToArrangement } from "../arrangement";

const TAIL_WRAP_S = 0.32;
const PRE_ROLL_S = 0.08;

export function takeSound(core: LooperCore, layerIndex: number, part: InternalPart): TakeSound {
  return takeSoundFor(core.settings, layerIndex, part);
}

/**
 * While a take is still being recorded: get its first bars ready with their effects, and book them for the
 * loop's Beat 1 as soon as the end is known. Called on every recording poll.
 */
export function followOpening(core: LooperCore, job: RecordingJob, latencyFrames: number): void {
  const engine = core.engine;
  if (job.unquantizedFree) return;
  const sr = engine.sampleRate;
  const barFrames = Math.round((60 / job.bpm) * core.settings.beatsPerBar * sr);
  const recorded = engine.capturedUntil - job.startFrame - latencyFrames;
  const part = core.parts.find((p) => p.id === job.partId) ?? getActivePart(core);

  // Most of a bar covers the wait for the rest of a short take; a long one needs more time for its effects
  const bars = [4, 1.5, 0.7].find((b) => recorded >= barFrames * b) ?? 0;
  if (bars > (job.opening?.bars ?? 0)) {
    const opening = { bars, samples: job.opening?.samples ?? null, lead: job.opening?.lead ?? 0 };
    job.opening = opening;
    const pre = Math.round(PRE_ROLL_S * sr);
    const frames = Math.round(barFrames * bars);
    const from = job.startFrame + latencyFrames - pre;
    const captured = declickSwitchFrames(
      engine.extractFrames(from, pre + frames),
      sr,
      engine.getSwitchFramesInRange(from, pre + frames),
    );
    const lead = earlyPickSamples(captured, sr, pre);
    const dry = cleanRawLoopTake(captured, sr, core.settings.monitorSettings.inputGainDb, false).slice(pre - lead);
    const fade = Math.min(frames, Math.round(0.02 * sr));
    for (let i = 0; i < fade; i++) dry[dry.length - 1 - i] *= i / fade;
    for (let i = 0; i < lead && i < 96; i++) dry[i] *= i / 96;
    const sound = takeSound(core, job.layerIndex, part);
    void sound
      .print(dry, sr, job.bpm, false)
      .then((printed) => {
        const newest = job.opening;
        if (newest && newest !== opening) {
          // A longer opening is on its way already. Until it is ready this one can stand in, but its
          // tuning must not take the other's place in the queue.
          if (!newest.samples) { newest.samples = printed; newest.lead = lead; }
          return null;
        }
        opening.samples = printed;
        opening.lead = lead;
        return sound.autotune.amount > 0 ? core.tuner.tune("opening", printed, sr, sound.autotune) : null;
      })
      .then((tuned) => {
        if (tuned) opening.samples = tuned;
      });
  }

  const until = job.endFrame === null ? Infinity : job.endFrame - engine.currentFrame;
  if (until > sr || until <= 0 || job.openingLayerId || !job.opening?.samples) return;
  const id = `layer-${core.layerSerial}`;
  const { tone, fx, volume, pan } = takeSound(core, job.layerIndex, part);
  const booked = engine.queueTakeStart({ id, samples: job.opening.samples, tone, fx, volume, pan, muted: false }, job.startFrame + job.loopSamples - job.opening.lead);
  if (!booked) return;
  core.layerSerial++;
  job.openingLayerId = id;
}

/** Hand a take over once: with its effects if they are printed, never dry first and changed a moment later. */
export function deliverTake(core: LooperCore, layer: InternalLayer, sound: TakeSound, dryRaw: Float32Array, bpm: number, first: boolean): void {
  const gen = (layer.printGen ?? 0) + 1;
  layer.printGen = gen;
  const commit = (samples: Float32Array) => {
    // The track itself, not its id: another loop opened meanwhile has a "layer-1" too
    const host = core.parts.find((p) => p.layers.includes(layer));
    if (!host || layer.printGen !== gen) return;
    layer.nativeRawBuffer = samples;
    layer.rawBuffer = tileNativeBlock(samples, layer.nativeBars, host.bars);
    if (host.id === core.activePartId) processAndPushLayer(core, layer, host.bars * core.settings.beatsPerBar, first);
    else {
      layer.processedBuffer = layer.rawBuffer;
      layer.peaks = computeWaveformPeaks(layer.rawBuffer, 140);
    }
    core.dirtyAudioIds.add(layer.id);
    syncPublicLayers(core);
    scheduleAutoSave(core);
  };
  if (!sound.prints) return commit(dryRaw);
  const printing = sound.print(dryRaw, layer.sampleRate, bpm).then(commit).finally(() => { core.tuning.delete(printing); });
  core.tuning.add(printing); // an export waits for it
}

/** Finalize a completed Layer 1 or Overdub take (including multi-cycle expansion & switch de-clicking). */
export function finalizeJob(core: LooperCore, job: RecordingJob): void {
  const { setPendingCut, setActiveBars, setBlocks, setGrooveMuted, setDrumsPlaying, setPhase, setStatusNote } = core.set;
  const engine = core.engine;
  const sr = engine.sampleRate;
  const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + core.settings.offsetTrimMs);
  const latencyFrames = Math.round((latencyMs / 1000) * sr);
  const preFrames = Math.round(PRE_ROLL_S * sr);
  const tailFrames = Math.round(TAIL_WRAP_S * sr);

  engine.setCountOutBoundary(null);
  setPendingCut(null);

  // If an overdub spanned multiple cycles of the existing loop (e.g., 8 or 16 bars over a 4-bar riff),
  // tile every existing track FROM its retained `nativeRawBuffer` so undoing the overdub restores the base loop losslessly!
  const targetPart = core.parts.find((p) => p.id === job.partId) ?? getActivePart(core);
  if (job.kind === "first") forgetRemovedBefore(core, targetPart.id);
  const expandCycles = job.kind === "overdub" ? Math.max(1, job.expandCycles ?? 1) : 1;
  if (expandCycles > 1 && targetPart.layers.length > 0) {
    for (const existing of targetPart.layers) {
      existing.rawBuffer = tileNativeBlock(existing.nativeRawBuffer, existing.nativeBars, job.bars);
    }
    targetPart.bars = job.bars;
    targetPart.barHistory = [];
    setActiveBars(job.bars);
    engine.reanchorLoop({
      bpm: job.bpm,
      beatsPerBar: core.settings.beatsPerBar,
      totalBeats: job.totalBeats,
      loopSamples: job.loopSamples,
      cycleStartTime: job.startFrame / sr,
    });
    for (let i = 0; i < targetPart.layers.length; i++) {
      processAndPushLayer(core, targetPart.layers[i], job.totalBeats, i === 0);
    }
  }

  const extractOrigin = job.startFrame + latencyFrames - preFrames;
  const buildRaw = (includeTail: boolean) => {
    const extraTail = includeTail ? tailFrames : Math.round(0.03 * sr);
    const rawLen = preFrames + job.loopSamples + extraTail;
    let captured = engine.extractFrames(extractOrigin, rawLen);
    // Automatically erase any electrical pickup-switch impulse captured during the take or ring-out tail.
    const clicks = engine.getSwitchFramesInRange(extractOrigin, rawLen);
    if (clicks.length > 0) {
      captured = declickSwitchFrames(captured, sr, clicks);
    }
    const wrapped = wrapLoopBuffer(captured, sr, preFrames, job.loopSamples, {
      tailMs: includeTail ? TAIL_WRAP_S * 1000 : 25,
      seamMs: 12,
    });
    // Unity-matched clean take with live monitor inputGainDb — ZERO +11 dB distortion boost!
    return cleanRawLoopTake(wrapped, sr, core.settings.monitorSettings.inputGainDb);
  };

  const alreadyPastTail =
    job.endFrame !== null &&
    engine.currentFrame >= job.endFrame + latencyFrames + tailFrames + 128;

  // Build ONCE with the full natural ring-out tail if it's already in the capture buffer!
  const rawImmediate = buildRaw(alreadyPastTail);
  // The take is built once more when its ring-out is in; an overdub armed meanwhile must not free its audio
  if (!alreadyPastTail) engine.holdCapture(extractOrigin, latencyMs / 1000 + 3);
  engine.endCaptureRetention();

  const snap = core.settings;
  const sound = takeSound(core, job.layerIndex, targetPart);
  const id = job.openingLayerId ?? `layer-${core.layerSerial++}`;
  const isLayerOne = job.kind === "first";
  const ref = isLayerOne ? undefined : referenceTransients(core);
  // Never shift Layer 1 off the player's Beat 1; only auto-pocket overdubs when Auto-Align is explicitly enabled.
  const pocket = snap.autoAlign && !isLayerOne
    ? estimatePocketShift(rawImmediate, sr, job.totalBeats, { referenceTransients: ref })
    : { shiftSamples: 0, shiftMs: 0, matchedCount: 0, medianScatterMs: 0 };

  const layer = newTakeLayer(id, sound, rawImmediate, sr, job.bars, {
    pocketShiftMs: pocket.shiftMs,
    tighten: snap.autoAlign ? snap.defaultTighten : 0,
    tailWrapped: alreadyPastTail,
  });

  targetPart.layers = [...targetPart.layers, layer];
  if (isLayerOne) targetPart.bars = job.bars;
  // Recording at the current expanded bar length commits any prior manual x2 step.
  targetPart.barHistory = [];
  core.layers = targetPart.layers;
  core.engineLayersSynced = true;
  core.dirtyAudioIds.add(id);
  setBlocks((prev) => addLayerToArrangement(prev, id));

  if (isLayerOne && job.reanchorOnFinish) {
    setActiveBars(job.bars);
    // Keeping cycleStartTime = job.startFrame / sr starts playback IMMEDIATELY at the exact live beat position!
    engine.reanchorLoop({
      bpm: job.bpm,
      beatsPerBar: core.settings.beatsPerBar,
      totalBeats: job.totalBeats,
      loopSamples: job.loopSamples,
      cycleStartTime: job.startFrame / sr,
    });
  }

  const deliver = (dryRaw: Float32Array) => deliverTake(core, layer, sound, dryRaw, job.bpm, isLayerOne);

  const tailWaitMs = Math.round((TAIL_WRAP_S + 0.08) * 1000 + latencyMs);
  // Its opening is playing already, or its effects take a moment: nothing to swap in yet
  layer.peaks = computeWaveformPeaks(rawImmediate, 140);
  const openingLeft = job.openingLayerId ? engine.openingLeftS(id) : null;
  if (openingLeft !== null) {
    // Should the effects take longer than the opening lasts, carry on without them until they are ready
    const timerId = window.setTimeout(() => {
      core.tailTimers.delete(timerId);
      if (engine.openingLeftS(id) !== null) processAndPushLayer(core, layer, job.totalBeats, isLayerOne);
    }, Math.max(0, (openingLeft - 0.15) * 1000));
    core.tailTimers.add(timerId);
    // The take is complete already, or its opening will not last until its ring-out has been added
    if (alreadyPastTail || openingLeft * 1000 < tailWaitMs + 250) deliver(rawImmediate);
  } else {
    if (sound.prints) processAndPushLayer(core, layer, job.totalBeats, isLayerOne);
    deliver(rawImmediate);
  }
  syncPublicLayers(core);
  scheduleAutoSave(core);

  // Auto-fade plain click once Layer 1 is rolling so you hear pure guitar.
  if (isLayerOne && core.settings.autoFadeClick && core.settings.groove === "click") {
    setGrooveMuted(true);
  }

  core.drumsPlaying = false;
  setDrumsPlaying(false);
  setPhase("playing");
  const shiftLabel = pocket.shiftMs !== 0 ? ` · pocket ${pocket.shiftMs > 0 ? "+" : ""}${pocket.shiftMs} ms` : "";
  const tightenLabel = layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null && layer.alignedCount > 0
    ? ` · tightened ±${layer.medianErrorBeforeMs}→±${layer.medianErrorAfterMs} ms`
    : "";
  const expandLabel = expandCycles > 1 ? ` (expanded ×${expandCycles} to ${job.bars} bars)` : "";
  setStatusNote(
    isLayerOne
      ? `${targetPart.label} · ${targetPart.name} looping (${job.bars}b)${shiftLabel}${tightenLabel}.`
      : `${layer.name} added to ${targetPart.label}${expandLabel}${shiftLabel}${tightenLabel}.`,
  );

  // Stage 2 (only needed if full 320 ms ring-out tail hadn't arrived yet when cut fired):
  if (!alreadyPastTail) {
    const timerId = window.setTimeout(() => {
      core.tailTimers.delete(timerId);
      const stillThere = core.parts.some((p) => p.layers.includes(layer));
      if (!stillThere) return;
      layer.tailWrapped = true;
      deliver(buildRaw(true));
    }, tailWaitMs);
    core.tailTimers.add(timerId);
  }
}

/** Finalize an unquantized On-Strum Free Layer 1 (no tempo grid) with automatic BPM/seam detection. */
export function finalizeUnquantizedFreeLoop(core: LooperCore, job: RecordingJob): void {
  const { setPendingCut, setBpmState, setActiveBars, setBlocks, setDrumsPlaying, setPhase, setStatusNote } = core.set;
  const engine = core.engine;
  const sr = engine.sampleRate;
  const stopFrame = Math.min(engine.currentFrame, engine.capturedUntil);
  const rawSpan = Math.max(Math.round(sr * 0.5), stopFrame - job.startFrame);
  const preFrames = Math.round(0.12 * sr);
  const extractOrigin = job.startFrame - preFrames;
  const totalLen = rawSpan + preFrames;
  let captured = engine.extractFrames(extractOrigin, totalLen);
  const clicks = engine.getSwitchFramesInRange(extractOrigin, totalLen);
  if (clicks.length > 0) {
    captured = declickSwitchFrames(captured, sr, clicks);
  }
  engine.endCaptureRetention();
  engine.setCountOutBoundary(null);
  setPendingCut(null);

  const aligned = alignFreeLoop(captured, sr, preFrames + rawSpan, {
    beatsPerBar: core.settings.beatsPerBar,
    preferredBpm: core.settings.bpm,
    unityGain: true,
    inputGainDb: core.settings.monitorSettings.inputGainDb,
  });

  const targetPart = core.parts.find((p) => p.id === job.partId) ?? getActivePart(core);
  forgetRemovedBefore(core, targetPart.id);
  const totalB = aligned.estimatedBars * core.settings.beatsPerBar;
  setBpmState(aligned.estimatedBpm);
  setActiveBars(aligned.estimatedBars);
  targetPart.bars = aligned.estimatedBars;

  const sound = takeSound(core, 0, targetPart);
  const id = `layer-${core.layerSerial++}`;
  const layer = newTakeLayer(id, sound, aligned.buffer, sr, aligned.estimatedBars, {
    tighten: core.settings.autoAlign ? Math.min(35, core.settings.defaultTighten) : 0,
    tailWrapped: true,
  });

  targetPart.layers = [layer];
  targetPart.barHistory = [];
  core.layers = targetPart.layers;
  core.engineLayersSynced = true;
  core.dirtyAudioIds.add(id);
  setBlocks((prev) => addLayerToArrangement(prev, id));
  engine.reanchorLoop({
    bpm: aligned.estimatedBpm,
    beatsPerBar: core.settings.beatsPerBar,
    totalBeats: totalB,
    loopSamples: aligned.loopSamples,
    cycleStartTime: engine.currentTime + 0.06,
  });
  // Playing at once, dry if its effects take a moment
  if (sound.prints) processAndPushLayer(core, layer, totalB, true);
  deliverTake(core, layer, sound, aligned.buffer, aligned.estimatedBpm, true);
  syncPublicLayers(core);
  scheduleAutoSave(core);

  core.drumsPlaying = false;
  setDrumsPlaying(false);
  setPhase("playing");
  setStatusNote(`${targetPart.label} · ${aligned.estimatedBars}b at ~${aligned.estimatedBpm} bpm.`);
}
