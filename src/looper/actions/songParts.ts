// Song parts: choosing, chaining and resizing them. Changes land on Beat 1 while playing.

import { IDLE_BEAT } from "../../song/pulse";
import { clampPartRepeats, defaultPartName, MAX_SONG_PARTS, nextChainTarget, partLetter, requiredPartBars, tileNativeBlock, type PartPlayMode } from "../parts";
import { clampLoopBars, MAX_LOOP_BARS } from "../presets";
import { toPlaybackConfig, type InternalPart } from "../workspace";
import { scheduleAutoSave } from "./autosave";
import type { LooperCore } from "./core";
import { prepareForRecording, startRecordingPoll } from "./recording";
import { getActivePart, hasAnyRecordedLayers, setRemoved, syncPublicLayers } from "./stage";
import { processAndPushLayer } from "./trackSound";

/** Select a Song Part: switches immediately when stopped, or queues a seamless Beat 1 swap when playing! */
export function selectPart(core: LooperCore, partId: string): void {
  const { setQueuedPartIdState, setQueuedRecordNewState, setStatusNote, setActivePartIdState, setChainRepeatIndex, setSoloId, setActiveBars, setPhase } = core.set;
  const target = core.parts.find((p) => p.id === partId);
  if (!target) return;
  const p = core.now.phase;
  if (p === "calibrating" || p === "count-in" || p === "recording" || p === "overdubbing" || p === "armed-overdub") return;

  if (target.id === core.activePartId) {
    if (core.queuedPartId !== null) {
      core.queuedPartId = null;
      core.queuedRecordNew = false;
      setQueuedPartIdState(null);
      setQueuedRecordNewState(false);
    }
    return;
  }

  if (p === "playing") {
    const willRec = target.layers.length === 0;
    if (willRec) {
      const gen = ++core.actionGen;
      void prepareForRecording(core).then((ok) => {
        if (!ok || !core.alive || !core.now.active || core.actionGen !== gen || core.now.phase !== "playing") return;
        if (!core.parts.some((part) => part.id === target.id)) return;
        core.queuedPartId = target.id;
        core.queuedRecordNew = true;
        setQueuedPartIdState(target.id);
        setQueuedRecordNewState(true);
        setStatusNote(`${target.label} · ${target.name} queued to record on Beat 1.`);
      });
    } else {
      core.queuedPartId = target.id;
      core.queuedRecordNew = false;
      setQueuedPartIdState(target.id);
      setQueuedRecordNewState(false);
      setStatusNote(`${target.label} · ${target.name} queued for next Beat 1.`);
    }
    return;
  }

  // Stopped or empty: switch immediately!
  core.activePartId = target.id;
  setActivePartIdState(target.id);
  core.queuedPartId = null;
  core.queuedRecordNew = false;
  setQueuedPartIdState(null);
  setQueuedRecordNewState(false);
  core.chainRepeatIndex = 0;
  setChainRepeatIndex(0);
  setSoloId(null);
  setActiveBars(target.bars);

  const engine = core.engine;
  const first = target.layers[0];
  if (engine) {
    if (first) {
      engine.loadPartLayers(target.layers.map(toPlaybackConfig), {
        bpm: core.settings.bpm,
        beatsPerBar: core.settings.beatsPerBar,
        totalBeats: target.bars * core.settings.beatsPerBar,
        loopSamples: first.rawBuffer.length,
        grooveAllowed: target.groove,
      });
    } else {
      engine.clearLayers();
    }
  }
  syncPublicLayers(core);
  if (!core.drumsPlaying) {
    setPhase(target.layers.length > 0 ? "stopped" : "empty");
  }
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

/** Create a new Song Part (e.g. Part B Chorus) — if playing, queues Beat 1 transition straight into recording it! */
export function startNewPart(core: LooperCore): void {
  const { setQueuedPartIdState, setQueuedRecordNewState, setStatusNote, setActivePartIdState, setSoloId, setActiveBars, setPhase } = core.set;
  const p = core.now.phase;
  if (p === "calibrating" || p === "count-in" || p === "recording" || p === "overdubbing" || p === "armed-overdub") return;
  if (core.parts.length >= MAX_SONG_PARTS) return;

  const idx = core.parts.length;
  const s = core.settings;
  const newPart: InternalPart = {
    id: `part-${core.partSerial++}`,
    label: partLetter(idx),
    name: defaultPartName(idx),
    bars: s.barChoice === "free" ? s.activeBars : clampLoopBars(s.barChoice),
    repeats: 1,
    groove: true,
    barHistory: [],
    layers: [],
  };
  core.parts = [...core.parts, newPart];
  syncPublicLayers(core);

  if (p === "playing") {
    const gen = ++core.actionGen;
    void prepareForRecording(core).then((ok) => {
      if (!ok || !core.alive || !core.now.active || core.actionGen !== gen || core.now.phase !== "playing") return;
      if (!core.parts.some((part) => part.id === newPart.id)) return;
      core.queuedPartId = newPart.id;
      core.queuedRecordNew = true;
      setQueuedPartIdState(newPart.id);
      setQueuedRecordNewState(true);
      setStatusNote(`${newPart.label} · ${newPart.name} starts recording on Beat 1.`);
    });
    return;
  }

  // Stopped / empty: switch immediately into the new empty part ready to record!
  core.activePartId = newPart.id;
  setActivePartIdState(newPart.id);
  core.queuedPartId = null;
  core.queuedRecordNew = false;
  setQueuedPartIdState(null);
  setQueuedRecordNewState(false);
  setSoloId(null);
  setActiveBars(newPart.bars);
  core.engine.clearLayers();
  syncPublicLayers(core);
  if (!core.drumsPlaying) {
    setPhase("empty");
  }
  setStatusNote(`${newPart.label} · ${newPart.name} ready — press Space to record.`);
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

export function updatePart(core: LooperCore, partId: string, patch: { name?: string; repeats?: number; groove?: boolean }): void {
  const part = core.parts.find((p) => p.id === partId);
  if (!part) return;
  if (patch.name !== undefined) part.name = patch.name.slice(0, 18);
  if (patch.repeats !== undefined) part.repeats = clampPartRepeats(patch.repeats);
  if (patch.groove !== undefined) {
    part.groove = patch.groove;
    if (part.id === core.activePartId && core.partPlayMode === "chain") {
      core.engine.setPartGrooveAllowed(part.groove);
    }
  }
  syncPublicLayers(core);
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

export function removePart(core: LooperCore, partId: string): void {
  const { setQueuedPartIdState, setQueuedRecordNewState, setActivePartIdState, setActiveBars, setSoloId, setDrumsPlaying, setBeat, setPhase } = core.set;
  const p = core.now.phase;
  if (p === "calibrating" || p === "count-in" || p === "recording" || p === "armed-overdub" || p === "overdubbing") return;
  if (core.parts.length <= 1) return;
  const idx = core.parts.findIndex((p) => p.id === partId);
  if (idx < 0) return;
  const gone = core.parts[idx];
  if (gone.layers.length > 0) {
    const { bpm: atBpm, beatsPerBar: atMeter } = core.settings;
    setRemoved(core, [...core.removed, { kind: "part", index: idx, part: gone, bpm: atBpm, beatsPerBar: atMeter }]);
  }
  core.parts = core.parts.filter((p) => p.id !== partId);
  if (core.queuedPartId === partId) {
    core.queuedPartId = null;
    core.queuedRecordNew = false;
    setQueuedPartIdState(null);
    setQueuedRecordNewState(false);
  }
  if (core.activePartId === partId) {
    const fallback = core.parts[Math.max(0, idx - 1)] ?? core.parts[0];
    core.activePartId = fallback.id;
    setActivePartIdState(fallback.id);
    setActiveBars(fallback.bars);
    setSoloId(null);
    const engine = core.engine;
    if (engine) {
      engine.stopTransport();
      core.drumsPlaying = false;
      setDrumsPlaying(false);
      setBeat(IDLE_BEAT);
      const first = fallback.layers[0];
      if (first) {
        engine.loadPartLayers(fallback.layers.map(toPlaybackConfig), {
          bpm: core.settings.bpm,
          beatsPerBar: core.settings.beatsPerBar,
          totalBeats: fallback.bars * core.settings.beatsPerBar,
          loopSamples: first.rawBuffer.length,
          grooveAllowed: fallback.groove,
        });
      } else {
        engine.clearLayers();
      }
    }
    setPhase(fallback.layers.length > 0 ? "stopped" : "empty");
  }
  syncPublicLayers(core);
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

export function setPartPlayMode(core: LooperCore, mode: PartPlayMode): void {
  const { setPartPlayModeState, setChainRepeatIndex } = core.set;
  core.partPlayMode = mode;
  setPartPlayModeState(mode);
  core.chainRepeatIndex = 0;
  setChainRepeatIndex(0);
  if (mode === "loop-part") {
    core.engine.setPartGrooveAllowed(true);
  } else {
    const cur = core.parts.find((p) => p.id === core.activePartId);
    if (cur) core.engine.setPartGrooveAllowed(cur.groove);
  }
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

/**
 * Re-tile all tracks in `part` cleanly from their retained lossless `nativeRawBuffer` blocks
 * to `nextBars` (used by both `×2 Bars` expansion and automatic/manual shrinking back to base bars!).
 */
export function rescalePartToBars(core: LooperCore, part: InternalPart, nextBars: number): void {
  const { setActiveBars, setBarChoiceState } = core.set;
  const engine = core.engine;
  if (part.layers.length === 0) return;
  const s = core.settings;
  const clampedBars = clampLoopBars(nextBars);
  const nextTotalBeats = clampedBars * s.beatsPerBar;

  let newLoopSamples = 0;
  for (const layer of part.layers) {
    layer.rawBuffer = tileNativeBlock(layer.nativeRawBuffer, layer.nativeBars, clampedBars);
    newLoopSamples = layer.rawBuffer.length;
  }
  part.bars = clampedBars;

  if (part.id === core.activePartId) {
    setActiveBars(clampedBars);
    if (s.barChoice !== "free") setBarChoiceState(clampedBars);
    if (core.now.phase === "playing" && newLoopSamples > 0) {
      // Keeping the exact Beat 1 cycleStartTime preserves bar/beat phase with zero audio gap or drum jump!
      engine.reanchorLoop({
        bpm: s.bpm,
        beatsPerBar: s.beatsPerBar,
        totalBeats: nextTotalBeats,
        loopSamples: newLoopSamples,
        cycleStartTime: engine.getCycleStartTime() || engine.currentTime + 0.02,
      });
    }
    for (let i = 0; i < part.layers.length; i++) {
      processAndPushLayer(core, part.layers[i], nextTotalBeats, i === 0);
    }
  }
  syncPublicLayers(core);
}

/** Seamlessly double the loop bar length while retaining every track's original native base block! */
export function doubleLoopLength(core: LooperCore): void {
  const { setStatusNote } = core.set;
  const active = getActivePart(core);
  if (active.layers.length === 0) return;
  const nextBars = active.bars * 2;
  if (nextBars > MAX_LOOP_BARS) return;
  active.barHistory = [...active.barHistory, active.bars];
  rescalePartToBars(core, active, nextBars);
  scheduleAutoSave(core);
  setStatusNote(`Extended to ${nextBars} bars (base blocks retained — Undo or Restore to revert).`);
}

/** Restore an expanded loop cleanly back to its previous or base recorded bar duration. */
export function shrinkLoopLength(core: LooperCore): void {
  const { setStatusNote } = core.set;
  const active = getActivePart(core);
  if (active.layers.length === 0) return;
  const minNeeded = requiredPartBars(active.layers, active.bars);
  if (active.bars <= minNeeded) return;
  const popped = active.barHistory.length > 0 ? active.barHistory[active.barHistory.length - 1] : minNeeded;
  active.barHistory = active.barHistory.slice(0, -1);
  const targetBars = Math.max(minNeeded, popped < active.bars ? popped : minNeeded);
  rescalePartToBars(core, active, targetBars);
  scheduleAutoSave(core);
  setStatusNote(`Restored loop to ${targetBars} ${targetBars === 1 ? "bar" : "bars"}.`);
}

// Sample-accurate Beat 1 watcher for live Song Part switches (+ New Part / pad click / Chain A -> B)!
export function followPartChange(core: LooperCore) {
  const { partPlayMode, parts, phase, queuedPartId } = core.now;
  const { setQueuedPartIdState, setQueuedRecordNewState, setActivePartIdState, setChainRepeatIndex, setSoloId, setActiveBars, setPhase, setStatusNote } = core.set;
  const hasRecordedChain = partPlayMode === "chain" && parts.filter((p) => p.hasAudio).length >= 2;
  if (phase !== "playing" || (queuedPartId === null && !hasRecordedChain)) return;

  const timer = window.setInterval(() => {
    const engine = core.engine;
    if (core.now.phase !== "playing" || !engine.isTransportPlaying()) return;
    const { timeS: boundaryTimeS, frame: boundaryFrame } = engine.nextCycleBoundary();
    const leadS = boundaryTimeS - engine.currentTime;
    if (leadS <= 0.012 || leadS > 0.145) return;
    if (Math.abs(boundaryTimeS - core.scheduledSwapTime) < 0.05) return;
    core.scheduledSwapTime = boundaryTimeS;

    const s = core.settings;

    // 1. Explicit queued part transition (user clicked a Part pad or "+ New Part" while playing!)
    if (core.queuedPartId !== null) {
      const targetId = core.queuedPartId;
      const target = core.parts.find((p) => p.id === targetId);
      const shouldRecord = core.queuedRecordNew || (target ? target.layers.length === 0 : false);
      core.queuedPartId = null;
      core.queuedRecordNew = false;
      setQueuedPartIdState(null);
      setQueuedRecordNewState(false);
      if (!target) return;

      core.activePartId = target.id;
      setActivePartIdState(target.id);
      core.chainRepeatIndex = 0;
      setChainRepeatIndex(0);
      setSoloId(null);

      if (shouldRecord) {
        const isDynamic = s.barChoice === "free";
        const nominalBars = s.barChoice === "free" ? 4 : clampLoopBars(s.barChoice);
        const totalB = nominalBars * s.beatsPerBar;
        const sr = engine.sampleRate;
        const loopSamples = Math.round(totalB * (60 / s.bpm) * sr);

        engine.swapToPartAtBoundary({
          layers: [],
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: totalB,
          loopSamples,
          boundaryTimeS,
          grooveAllowed: true,
        });
        engine.beginCaptureRetention(Math.max(0, boundaryFrame - Math.round(0.25 * sr)));
        core.job = {
          kind: "first",
          partId: target.id,
          dynamic: isDynamic,
          unquantizedFree: false,
          startFrame: boundaryFrame,
          endFrame: isDynamic ? null : boundaryFrame + loopSamples,
          loopSamples,
          baseLoopSamples: loopSamples,
          totalBeats: totalB,
          bpm: s.bpm,
          bars: nominalBars,
          layerIndex: 0,
          reanchorOnFinish: isDynamic,
        };
        setActiveBars(nominalBars);
        setPhase("count-in");
        setStatusNote(`Recording ${target.label} · ${target.name} on Beat 1…`);
        syncPublicLayers(core);
        startRecordingPoll(core);
        return;
      }

      const first = target.layers[0];
      if (!first) return;
      engine.swapToPartAtBoundary({
        layers: target.layers.map(toPlaybackConfig),
        bpm: s.bpm,
        beatsPerBar: s.beatsPerBar,
        totalBeats: target.bars * s.beatsPerBar,
        loopSamples: first.rawBuffer.length,
        boundaryTimeS,
        grooveAllowed: core.partPlayMode === "chain" ? target.groove : true,
      });
      setActiveBars(target.bars);
      syncPublicLayers(core);
      setStatusNote(`Switched to ${target.label} · ${target.name}.`);
      return;
    }

    // 2. Automatic Chain mode (A -> B -> C -> A)
    if (core.partPlayMode === "chain") {
      const refs = core.parts.map((p) => ({
        id: p.id,
        bars: p.bars,
        repeats: p.repeats,
        hasAudio: p.layers.length > 0,
      }));
      const next = nextChainTarget(refs, core.activePartId, core.chainRepeatIndex);
      if (!next) return;
      if (next.partId === core.activePartId) {
        core.chainRepeatIndex = next.repeatIndex;
        setChainRepeatIndex(next.repeatIndex);
        return;
      }
      const target = core.parts.find((p) => p.id === next.partId);
      const first = target?.layers[0];
      if (!target || !first) return;

      core.activePartId = target.id;
      setActivePartIdState(target.id);
      core.chainRepeatIndex = next.repeatIndex;
      setChainRepeatIndex(next.repeatIndex);
      setSoloId(null);
      engine.swapToPartAtBoundary({
        layers: target.layers.map(toPlaybackConfig),
        bpm: s.bpm,
        beatsPerBar: s.beatsPerBar,
        totalBeats: target.bars * s.beatsPerBar,
        loopSamples: first.rawBuffer.length,
        boundaryTimeS,
        grooveAllowed: target.groove,
      });
      setActiveBars(target.bars);
      syncPublicLayers(core);
    }
  }, 20);

  return () => window.clearInterval(timer);
}
