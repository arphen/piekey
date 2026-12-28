// One track: its sound and mix, removing it and bringing it back.

import { IDLE_BEAT } from "../../song/pulse";
import { removeLayerFromArrangement } from "../arrangement";
import { estimatePocketShift } from "../dsp";
import type { LooperLayerPatch } from "../looperApi";
import { MAX_SONG_PARTS, requiredPartBars, restoredPartBars } from "../parts";
import { MAX_LOOP_BARS } from "../presets";
import { toPlaybackConfig } from "../workspace";
import { scheduleAutoSave } from "./autosave";
import type { LooperCore } from "./core";
import { armOverdub, beginFirstLayer, cancelPendingRecord, pedalPress, prepareForRecording } from "./recording";
import { rescalePartToBars, selectPart, shrinkLoopLength } from "./songParts";
import { clearPoll, clearTailTimers, getActivePart, hasAnyRecordedLayers, rememberRemovedTrack, setRemoved, syncPublicLayers } from "./stage";
import { processAndPushLayer, referenceTransients } from "./trackSound";

function clearEmptyPartState(core: LooperCore, active: { barHistory: number[] }, note: string): void {
  const { setDrumsPlaying, setQueuedPartIdState, setQueuedRecordNewState, setPendingCut, setBlocks, setArrangementModeState, setSoloBlockId, setBeat, setPhase, setStatusNote } = core.set;
  active.barHistory = [];
  clearPoll(core);
  clearTailTimers(core);
  if (core.job?.openingLayerId) core.engine.removeLayer(core.job.openingLayerId);
  core.job = null;
  core.engine.endCaptureRetention();
  core.engine.setCountOutBoundary(null);
  core.engine.stopTransport();
  core.drumsPlaying = false;
  setDrumsPlaying(false);
  core.queuedPartId = null;
  core.queuedRecordNew = false;
  setQueuedPartIdState(null);
  setQueuedRecordNewState(false);
  setPendingCut(null);
  setBlocks([]);
  setArrangementModeState(false);
  setSoloBlockId(null);
  setBeat(IDLE_BEAT);
  setPhase("empty");
  syncPublicLayers(core);
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
  setStatusNote(note);
}

export function undoLayer(core: LooperCore): void {
  const { soloId } = core.now;
  const { setSoloId, setBlocks, setStatusNote } = core.set;
  const engine = core.engine;
  const active = getActivePart(core);
  if (active.layers.length === 0) return;

  // If the most recent action was a manual `×2 Bars` expansion (before recording any longer track),
  // Undo reverts the expansion cleanly back to the previous bar length without deleting Track 1!
  const minBefore = requiredPartBars(active.layers, active.bars);
  if (active.barHistory.length > 0 && active.bars > minBefore) {
    shrinkLoopLength(core);
    return;
  }

  const last = active.layers[active.layers.length - 1];
  rememberRemovedTrack(core, active, last);
  active.layers = active.layers.slice(0, -1);
  core.layers = active.layers;
  engine.removeLayer(last.id);
  if (soloId === last.id) setSoloId(null);
  setBlocks((prev) => removeLayerFromArrangement(prev, last.id));

  if (active.layers.length === 0) {
    clearEmptyPartState(core, active, `Cleared last track in ${active.label}.`);
    return;
  }

  // Automatically restore loop bar duration if the undone overdub was what stretched the loop (e.g. 16b -> 4b)!
  const minNeeded = requiredPartBars(active.layers, active.bars);
  if (active.bars > minNeeded && active.barHistory.length === 0) {
    rescalePartToBars(core, active, minNeeded);
    scheduleAutoSave(core);
    setStatusNote(`Removed ${last.name} · restored loop to ${minNeeded} ${minNeeded === 1 ? "bar" : "bars"}.`);
    return;
  }

  syncPublicLayers(core);
  scheduleAutoSave(core);
  setStatusNote(`Removed ${last.name}.`);
}

export function updateLayer(core: LooperCore, id: string, patch: LooperLayerPatch): void {
  const idx = core.layers.findIndex((l) => l.id === id);
  if (idx < 0) return;
  const layer = core.layers[idx];
  let needsDsp = false;
  let needsMix = false;

  if (patch.name !== undefined) {
    layer.name = patch.name.slice(0, 24);
  }
  if (patch.volume !== undefined) {
    layer.volume = Math.max(0, Math.min(1.25, patch.volume));
    needsMix = true;
  }
  if (patch.pan !== undefined) {
    layer.pan = Math.max(-1, Math.min(1, patch.pan));
    needsMix = true;
  }
  if (patch.tone !== undefined) {
    layer.tone = patch.tone;
    needsMix = true;
  }
  if (patch.fx !== undefined) {
    layer.fx = {
      drive: patch.fx.drive !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.drive))) : layer.fx.drive,
      driveType: patch.fx.driveType ?? layer.fx.driveType,
      chorus: patch.fx.chorus !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.chorus))) : layer.fx.chorus,
      doubler: patch.fx.doubler !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.doubler))) : layer.fx.doubler,
      chorusRate: patch.fx.chorusRate !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.chorusRate))) : layer.fx.chorusRate,
      delayFeedback: patch.fx.delayFeedback !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.delayFeedback))) : layer.fx.delayFeedback,
      delay: patch.fx.delay !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.delay))) : layer.fx.delay,
      delayDiv: patch.fx.delayDiv ?? layer.fx.delayDiv,
      pingPong: patch.fx.pingPong !== undefined ? patch.fx.pingPong : layer.fx.pingPong,
      reverb: patch.fx.reverb !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.reverb))) : layer.fx.reverb,
      reverbType: patch.fx.reverbType ?? layer.fx.reverbType,
      comp: patch.fx.comp !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.comp))) : layer.fx.comp,
      air: patch.fx.air !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.air))) : layer.fx.air,
      deEss: patch.fx.deEss !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.deEss))) : layer.fx.deEss,
      lofi: patch.fx.lofi !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.lofi))) : layer.fx.lofi,
    };
    needsMix = true;
  }
  if (patch.autotune !== undefined) {
    layer.autotune = {
      amount:
        patch.autotune.amount !== undefined
          ? Math.max(0, Math.min(100, Math.round(patch.autotune.amount)))
          : layer.autotune.amount,
      key:
        patch.autotune.key !== undefined
          ? ((Math.round(patch.autotune.key) % 12) + 12) % 12
          : layer.autotune.key,
      scale: patch.autotune.scale ?? layer.autotune.scale,
    };
    needsDsp = true;
  }
  if (patch.muted !== undefined) {
    layer.muted = patch.muted;
    needsMix = true;
  }
  if (patch.pocketShiftMs !== undefined) {
    layer.pocketShiftMs = Math.max(-250, Math.min(250, Math.round(patch.pocketShiftMs)));
    needsDsp = true;
  }
  if (patch.tighten !== undefined) {
    layer.tighten = Math.max(0, Math.min(100, Math.round(patch.tighten)));
    needsDsp = true;
  }

  if (needsDsp) {
    const totalB = core.settings.activeBars * core.settings.beatsPerBar;
    processAndPushLayer(core, layer, totalB, idx === 0);
  } else if (needsMix) {
    core.engine.updateLayerMix(id, {
      volume: layer.volume,
      pan: layer.pan,
      tone: layer.tone,
      fx: layer.fx,
      muted: layer.muted,
    });
  }
  syncPublicLayers(core);
  scheduleAutoSave(core);
}

export function autoAlignLayer(core: LooperCore, id: string): void {
  const { setStatusNote } = core.set;
  const engine = core.engine;
  const idx = core.layers.findIndex((l) => l.id === id);
  if (idx < 0) return;
  const layer = core.layers[idx];
  const totalB = core.settings.activeBars * core.settings.beatsPerBar;
  const ref = idx === 0 ? undefined : referenceTransients(core, id);
  const pocket = estimatePocketShift(layer.rawBuffer, engine.sampleRate, totalB, { referenceTransients: ref });
  layer.autoPocketMs = pocket.shiftMs;
  layer.pocketShiftMs = pocket.shiftMs;
  // Keep Auto-Pocket 100% bit-exact lossless (circular shift only) — never silently force WSOLA tightening!
  processAndPushLayer(core, layer, totalB, idx === 0);
  syncPublicLayers(core);
  scheduleAutoSave(core);
  setStatusNote(
    layer.tighten > 0
      ? `${layer.name} aligned (pocket ${pocket.shiftMs >= 0 ? "+" : ""}${pocket.shiftMs} ms, tighten ${layer.tighten}%).`
      : `${layer.name} pocket aligned (${pocket.shiftMs >= 0 ? "+" : ""}${pocket.shiftMs} ms · lossless raw audio).`,
  );
}

export function toggleSolo(core: LooperCore, id: string): void {
  const { setSoloId } = core.set;
  setSoloId((prev) => {
    const next = prev === id ? null : id;
    core.engine.setSolo(next);
    return next;
  });
}

export function removeLayer(core: LooperCore, id: string): void {
  const { soloId } = core.now;
  const { setSoloId, setBlocks, setStatusNote } = core.set;
  const active = getActivePart(core);
  const removed = active.layers.find((l) => l.id === id);
  if (!removed) return;
  rememberRemovedTrack(core, active, removed);
  active.layers = active.layers.filter((l) => l.id !== id);
  core.layers = active.layers;
  core.engine.removeLayer(id);
  if (soloId === id) {
    setSoloId(null);
    core.engine.setSolo(null);
  }
  setBlocks((prev) => removeLayerFromArrangement(prev, id));
  if (active.layers.length === 0) {
    clearEmptyPartState(core, active, `All tracks removed from ${active.label}.`);
    return;
  }
  // Deleting the long overdub that expanded the loop automatically restores the shorter base loop!
  const minNeeded = requiredPartBars(active.layers, active.bars);
  if (active.bars > minNeeded && active.barHistory.length === 0) {
    rescalePartToBars(core, active, minNeeded);
    scheduleAutoSave(core);
    setStatusNote(`Track removed · restored loop to ${minNeeded} ${minNeeded === 1 ? "bar" : "bars"}.`);
    return;
  }
  syncPublicLayers(core);
  scheduleAutoSave(core);
}

/** Clear all tracks on the active part only (leaving every other Song Part intact and undoable via R). */
export function clearActivePart(core: LooperCore): void {
  const { soloId } = core.now;
  const { setSoloId, setBlocks } = core.set;
  const active = getActivePart(core);
  if (active.layers.length === 0) return;
  for (const layer of active.layers) {
    rememberRemovedTrack(core, active, layer);
    core.engine.removeLayer(layer.id);
    if (soloId === layer.id) {
      setSoloId(null);
      core.engine.setSolo(null);
    }
    setBlocks((prev) => removeLayerFromArrangement(prev, layer.id));
  }
  active.layers = [];
  core.layers = [];
  clearEmptyPartState(core, active, `Cleared ${active.label} · ${active.name} — ready to record.`);
}

/**
 * One-tap retake on the active part only (never touches other parts like Verse/Chorus):
 * - Mid-take: cancels the flubbed take and immediately starts recording again.
 * - After a take: removes the last track on the active part (kept in Redo/R) and starts recording it again.
 */
export function retake(core: LooperCore): void {
  const p = core.now.phase;
  if (p === "calibrating") return;
  if (p === "empty") {
    pedalPress(core);
    return;
  }
  if (p === "armed-strum" || p === "count-in" || p === "recording") {
    cancelPendingRecord(core, true);
    if (core.settings.startMode === "on-strum" && !core.drumsPlaying) {
      const gen = ++core.actionGen;
      void prepareForRecording(core).then((ok) => {
        if (!ok || !core.alive || !core.now.active || core.actionGen !== gen) return;
        core.set.setPhase("armed-strum");
        core.set.setStatusNote("Retake armed — play your first chord or note whenever you're ready.");
      });
    } else {
      void beginFirstLayer(core, undefined, false);
    }
    return;
  }
  if (p === "armed-overdub" || p === "overdubbing") {
    cancelPendingRecord(core);
    core.now.phase = "playing";
    void armOverdub(core, false);
    return;
  }
  const active = getActivePart(core);
  if (active.layers.length === 0) {
    pedalPress(core);
    return;
  }
  const wasPlaying = p === "playing";
  undoLayer(core);
  if (active.layers.length === 0) {
    if (core.settings.startMode === "on-strum" && !core.drumsPlaying) {
      const gen = ++core.actionGen;
      void prepareForRecording(core).then((ok) => {
        if (!ok || !core.alive || !core.now.active || core.actionGen !== gen) return;
        core.set.setPhase("armed-strum");
        core.set.setStatusNote(`Retaking ${active.label} · ${active.name} — strum to begin.`);
      });
    } else {
      void beginFirstLayer(core, undefined, false);
    }
    return;
  }
  if (!wasPlaying) {
    core.now.phase = "stopped";
    pedalPress(core);
  }
  core.now.phase = "playing";
  void armOverdub(core, false);
}

/** Bring back the track or part removed last (by Undo or by its delete button), sound and mix included. */
export function restoreRemoved(core: LooperCore): void {
  const { setBpmState, setBeatsPerBarState, setError, setBlocks, setArrangementModeState, setDrumsPlaying, setBeat, setActiveBars, setBarChoiceState, setPhase, setStatusNote } = core.set;
  const engine = core.engine;
  const item = core.removed[core.removed.length - 1];
  if (!item) return;
  const p = core.now.phase;
  if (p !== "empty" && p !== "stopped" && p !== "playing") return;

  // Everything that can stand in the way is checked before anything changes
  const reclaimTempo = () => {
    if (hasAnyRecordedLayers(core)) return;
    // The tempo unlocks once nothing is recorded; the audio still has the tempo it was played at.
    setBpmState(item.bpm);
    setBeatsPerBarState(item.beatsPerBar);
  };

  if (item.kind === "part") {
    if (core.parts.length >= MAX_SONG_PARTS) {
      setError(`The song is full. Remove a part to restore ${item.part.name}.`);
      return;
    }
    reclaimTempo();
    const next = [...core.parts];
    next.splice(Math.min(item.index, next.length), 0, item.part);
    core.parts = next;
    for (const l of item.part.layers) core.dirtyAudioIds.add(l.id);
    setRemoved(core, core.removed.slice(0, -1));
    syncPublicLayers(core);
    scheduleAutoSave(core);
    setError("");
    return;
  }

  const part = core.parts.find((x) => x.id === item.partId);
  if (!part) {
    setRemoved(core, core.removed.slice(0, -1));
    return;
  }
  if (part.id !== core.activePartId && p === "playing") {
    setError(`Switch to ${part.label} · ${part.name} to restore ${item.layer.name}.`);
    return;
  }

  const wasEmpty = part.layers.length === 0;
  const nextLayers = [...part.layers];
  nextLayers.splice(Math.min(item.index, nextLayers.length), 0, item.layer);
  const bars = restoredPartBars(nextLayers, wasEmpty ? item.bars : part.bars, MAX_LOOP_BARS);
  if (bars === null) {
    setError(`${item.layer.name} no longer fits this loop's length.`);
    return;
  }
  if (part.id !== core.activePartId) selectPart(core, part.id);
  reclaimTempo();
  setError("");
  setRemoved(core, core.removed.slice(0, -1));
  core.dirtyAudioIds.add(item.layer.id);
  // Back into the song blocks it played in; removing the last track took the whole arrangement with it
  if (core.settings.blocks.length === 0) {
    setBlocks(item.blocks);
    setArrangementModeState(item.arranged);
  } else {
    const playedIn = new Set(item.blocks.filter((b) => b.activeLayerIds.includes(item.layer.id)).map((b) => b.id));
    setBlocks((prev) =>
      prev.map((b) =>
        playedIn.has(b.id) && !b.activeLayerIds.includes(item.layer.id)
          ? { ...b, activeLayerIds: [...b.activeLayerIds, item.layer.id] }
          : b,
      ),
    );
  }
  part.layers = nextLayers;
  core.layers = nextLayers;

  if (wasEmpty) {
    engine.stopTransport();
    core.drumsPlaying = false;
    setDrumsPlaying(false);
    setBeat(IDLE_BEAT);
    part.bars = bars;
    part.barHistory = [...item.barHistory];
    setActiveBars(bars);
    if (core.settings.barChoice !== "free") setBarChoiceState(bars);
    engine.loadPartLayers(nextLayers.map(toPlaybackConfig), {
      bpm: item.bpm,
      beatsPerBar: item.beatsPerBar,
      totalBeats: bars * item.beatsPerBar,
      loopSamples: item.layer.rawBuffer.length,
      grooveAllowed: core.partPlayMode === "chain" ? part.groove : true,
    });
    setPhase("stopped");
  } else if (bars !== part.bars || item.layer.rawBuffer.length !== part.layers.find((l) => l.id !== item.layer.id)?.rawBuffer.length) {
    rescalePartToBars(core, part, bars);
  } else {
    engine.upsertLayer(toPlaybackConfig(item.layer));
  }
  syncPublicLayers(core);
  scheduleAutoSave(core);
  setStatusNote(`Restored ${item.layer.name}.`);
}
