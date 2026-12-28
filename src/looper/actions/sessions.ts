// Saved loops: opening, naming, copying and deleting them, and leaving the one that is open.

import { IDLE_BEAT } from "../../song/pulse";
import { clampToolBpm } from "../../tools/timing";
import { computeWaveformPeaks, tightenLoopGroove, type TightenMarker } from "../dsp";
import { defaultLoopSessionName, deleteLoopSession, duplicateLoopSession, listLoopSessions, loadActiveLoopSessionId, loadLoopLibraryIndex, loadLoopSession, resampleLoopBuffer, saveActiveLoopSessionId, sortLoopSummaries, updateLoopSessionMeta, type LoadedLoopSession } from "../library";
import { detectLoopTransients } from "../onsets";
import { clampPartRepeats, defaultPartName, partLetter, tileNativeBlock } from "../parts";
import { clampLoopBars } from "../presets";
import { nextSerialFromIds, toPlaybackConfig, type InternalLayer, type InternalPart } from "../workspace";
import { persistActiveSession, scheduleAutoSave } from "./autosave";
import type { LooperCore } from "./core";
import { clearPendingSaveTimer, clearPoll, clearTailTimers, hasAnyRecordedLayers, setRemoved, syncPublicLayers } from "./stage";
import { tuneLayer } from "./trackSound";

export function tellMissing(core: LooperCore, loaded: LoadedLoopSession): void {
  const { setError } = core.set;
  if (loaded.missing.length) setError(`The sound of ${loaded.missing.length === 1 ? "one track" : `${loaded.missing.length} tracks`} in this loop is no longer in this browser's storage.`);
}

/** Hydrate a saved LoopSession from IndexedDB into the live looper workspace (always lands cleanly in stopped/empty state). */
export function applyLoadedSession(core: LooperCore, loaded: LoadedLoopSession, isAutoResume: boolean): void {
  const { setDrumsPlaying, setPendingCut, setBeat, setActivePartIdState, setQueuedPartIdState, setQueuedRecordNewState, setPartPlayModeState, setChainRepeatIndex, setBpmState, setBeatsPerBarState, setBarChoiceState, setActiveBars, setGrooveState, setGrooveMuted, setGrooveGainState, setSoloId, setBlocks, setArrangementModeState, setSoloBlockId, setActiveSessionIdState, setSessionNameState, setSessionStarredState, setSessionSaveState, setPhase, setStatusNote } = core.set;
  const engine = core.engine;
  core.hydrating = true;
  clearPendingSaveTimer(core);
  clearPoll(core);
  clearTailTimers(core);
  core.job = null;
  engine.stopTransport();
  engine.endCaptureRetention();
  engine.setCountOutBoundary(null);
  core.drumsPlaying = false;
  setDrumsPlaying(false);
  setPendingCut(null);
  setBeat(IDLE_BEAT);

  const { session, audioByLayerId } = loaded;
  const targetSr = engine.sampleRate;
  const clampedBpm = clampToolBpm(session.bpm);
  const clampedMeter = Math.max(2, Math.min(7, Math.round(session.beatsPerBar)));

  const restoredParts: InternalPart[] = [];
  const allLayerIds: string[] = [];
  const allPartIds: string[] = [];

  for (let pi = 0; pi < session.parts.length; pi++) {
    const sp = session.parts[pi];
    allPartIds.push(sp.id);
    const clampedBars = clampLoopBars(sp.bars);
    const partTotalBeats = clampedBars * clampedMeter;
    const restoredLayers: InternalLayer[] = [];

    for (let li = 0; li < sp.layers.length; li++) {
      const sl = sp.layers[li];
      const audio = audioByLayerId.get(sl.id);
      if (!audio || audio.samples.length === 0) continue;
      allLayerIds.push(sl.id);

      const nativeRaw = resampleLoopBuffer(audio.samples, audio.sampleRate, targetSr);
      const nativeBars = clampLoopBars(sl.nativeBars || clampedBars);
      const rawBuffer = tileNativeBlock(nativeRaw, nativeBars, clampedBars);

      let processedBuffer: Float32Array = rawBuffer;
      let markers: TightenMarker[] = [];
      let alignedCount = 0;
      let medianErrorBeforeMs: number | null = null;
      let medianErrorAfterMs: number | null = null;
      let transientSamples: number[] = [];

      if (sl.tighten > 0 || sl.pocketShiftMs !== 0) {
        const ref = li === 0 ? undefined : restoredLayers[0]?.transientSamples.length >= 2 ? restoredLayers[0].transientSamples : undefined;
        const res = tightenLoopGroove(rawBuffer, targetSr, partTotalBeats, {
          pocketShiftMs: sl.pocketShiftMs,
          tighten: sl.tighten / 100,
          subdivision: 2,
          referenceTransients: ref,
        });
        processedBuffer = res.buffer;
        markers = res.markers;
        alignedCount = res.alignedCount;
        medianErrorBeforeMs = res.medianErrorBeforeMs;
        medianErrorAfterMs = res.medianErrorAfterMs;
        transientSamples = detectLoopTransients(processedBuffer, targetSr, { loops: true }).map((t) => t.sample);
      }

      restoredLayers.push({
        id: sl.id,
        name: sl.name,
        tone: sl.tone,
        fx: { ...sl.fx },
        autotune: { ...sl.autotune },
        volume: sl.volume,
        pan: sl.pan,
        muted: sl.muted,
        pocketShiftMs: sl.pocketShiftMs,
        autoPocketMs: sl.autoPocketMs,
        tighten: sl.tighten,
        peaks: sl.peaks.length > 0 ? sl.peaks : computeWaveformPeaks(processedBuffer, 140),
        markers,
        alignedCount,
        medianErrorBeforeMs,
        medianErrorAfterMs,
        tailWrapped: sl.tailWrapped,
        nativeBars,
        sampleRate: targetSr,
        nativeRawBuffer: nativeRaw,
        rawBuffer,
        processedBuffer,
        transientSamples,
      });
    }

    restoredParts.push({
      id: sp.id,
      label: partLetter(pi),
      name: sp.name || defaultPartName(pi),
      bars: clampedBars,
      repeats: clampPartRepeats(sp.repeats),
      groove: sp.groove,
      barHistory: Array.isArray(sp.barHistory) ? [...sp.barHistory] : [],
      layers: restoredLayers,
    });
  }

  if (restoredParts.length === 0) {
    restoredParts.push({
      id: "part-1",
      label: "A",
      name: "Verse",
      bars: 4,
      repeats: 1,
      groove: true,
      barHistory: [],
      layers: [],
    });
  }

  core.partSerial = nextSerialFromIds(allPartIds, "part-", restoredParts.length + 1);
  core.layerSerial = nextSerialFromIds(allLayerIds, "layer-", allLayerIds.length + 1);

  core.parts = restoredParts;
  const activePart = restoredParts.find((p) => p.id === session.activePartId) ?? restoredParts[0];
  core.activePartId = activePart.id;
  setActivePartIdState(activePart.id);
  core.queuedPartId = null;
  core.queuedRecordNew = false;
  setQueuedPartIdState(null);
  setQueuedRecordNewState(false);
  core.partPlayMode = session.partPlayMode;
  setPartPlayModeState(session.partPlayMode);
  core.chainRepeatIndex = 0;
  setChainRepeatIndex(0);
  core.scheduledSwapTime = -1;

  setBpmState(clampedBpm);
  setBeatsPerBarState(clampedMeter);
  setBarChoiceState(session.barChoice);
  setActiveBars(activePart.bars);
  setGrooveState(session.groove);
  setGrooveMuted(session.grooveMuted);
  setGrooveGainState(session.grooveGain);
  setSoloId(null);
  setBlocks([]);
  setArrangementModeState(false);
  setSoloBlockId(null);

  core.activeSessionId = session.id;
  core.sessionCreatedAt = session.createdAt;
  core.sessionName = session.name;
  core.sessionStarred = session.starred;
  core.dirtyAudioIds.clear();
  setRemoved(core, []);
  setActiveSessionIdState(session.id);
  setSessionNameState(session.name);
  setSessionStarredState(session.starred);
  setSessionSaveState("saved");
  saveActiveLoopSessionId(session.id);

  const first = activePart.layers[0];
  if (first) {
    engine.loadPartLayers(activePart.layers.map(toPlaybackConfig), {
      bpm: clampedBpm,
      beatsPerBar: clampedMeter,
      totalBeats: activePart.bars * clampedMeter,
      loopSamples: first.rawBuffer.length,
      grooveAllowed: session.partPlayMode === "chain" ? activePart.groove : true,
    });
    // Mark false so pressing Play/Export after a cold page load always re-syncs once AudioContext is initialized!
    core.engineLayersSynced = false;
  } else {
    engine.clearLayers();
    core.engineLayersSynced = true;
  }

  for (const p of restoredParts) {
    for (const l of p.layers) {
      if (l.autotune.amount > 0) tuneLayer(core, l, l.processedBuffer, targetSr);
    }
  }
  syncPublicLayers(core);
  setPhase(activePart.layers.length > 0 ? "stopped" : "empty");
  const recParts = restoredParts.filter((p) => p.layers.length > 0).length;
  const totalTracks = restoredParts.reduce((sum, p) => sum + p.layers.length, 0);
  setStatusNote(
    `${isAutoResume ? "Resumed" : "Loaded"} "${session.name}" (${clampedBpm} BPM · ${recParts} ${recParts === 1 ? "part" : "parts"} · ${totalTracks} ${totalTracks === 1 ? "track" : "tracks"}).`,
  );
  core.hydrating = false;
}

/** Reset workspace to a clean empty Part A without deleting any saved loops from the Library. */
export function resetWorkspace(core: LooperCore, note: string): void {
  const { setActivePartIdState, setQueuedPartIdState, setQueuedRecordNewState, setPartPlayModeState, setChainRepeatIndex, setDrumsPlaying, setSoloId, setPendingCut, setBlocks, setArrangementModeState, setSoloBlockId, setBeat, setActiveSessionIdState, setSessionNameState, setSessionStarredState, setSessionSaveState, setPhase, setStatusNote } = core.set;
  core.sessionLoadGen++;
  clearPendingSaveTimer(core);
  clearPoll(core);
  clearTailTimers(core);
  core.job = null;
  core.partSerial = 2;
  core.parts = [
    { id: "part-1", label: "A", name: "Verse", bars: 4, repeats: 1, groove: true, barHistory: [], layers: [] },
  ];
  core.activePartId = "part-1";
  setActivePartIdState("part-1");
  core.queuedPartId = null;
  core.queuedRecordNew = false;
  setQueuedPartIdState(null);
  setQueuedRecordNewState(false);
  core.partPlayMode = "loop-part";
  setPartPlayModeState("loop-part");
  core.chainRepeatIndex = 0;
  setChainRepeatIndex(0);
  core.layers = [];
  core.engineLayersSynced = true;
  core.engine.stopTransport();
  core.engine.clearLayers();
  core.drumsPlaying = false;
  setDrumsPlaying(false);
  setSoloId(null);
  setPendingCut(null);
  setBlocks([]);
  setArrangementModeState(false);
  setSoloBlockId(null);
  setBeat(IDLE_BEAT);
  core.activeSessionId = null;
  core.sessionName = "";
  core.sessionStarred = false;
  core.dirtyAudioIds.clear();
  setRemoved(core, []);
  setActiveSessionIdState(null);
  setSessionNameState("");
  setSessionStarredState(false);
  setSessionSaveState("idle");
  saveActiveLoopSessionId(null);
  syncPublicLayers(core);
  setPhase("empty");
  setStatusNote(note);
}

/**
 * Run `next` (which empties the workspace) once the newest takes and edits are safely stored. If they
 * cannot be, the workspace is kept and says so; asked again, it goes ahead.
 */
export function leaveWorkspace(core: LooperCore, next: () => void): void {
  const { setError } = core.set;
  const unsaved = hasAnyRecordedLayers(core) && (core.saveTimer !== null || core.dirtyAudioIds.size > 0);
  const turn = ++core.leaveTurn; // whichever way out was asked for last is the one taken
  if (core.unsavedWarned || (!unsaved && !core.saving)) {
    core.unsavedWarned = false;
    next();
    return;
  }
  clearPendingSaveTimer(core);
  void (unsaved ? persistActiveSession(core) : core.saving ?? Promise.resolve(true)).then((ok) => {
    if (turn !== core.leaveTurn) return;
    const p = core.now.phase;
    if (p === "count-in" || p === "recording" || p === "armed-overdub" || p === "overdubbing") return; // playing on already
    if (ok) return next();
    core.unsavedWarned = true;
    setError("This loop could not be saved, so it was kept. Export it, or do that again to drop it.");
  });
}

export function clearAll(core: LooperCore): void {
  const { setError } = core.set;
  leaveWorkspace(core, () => {
    setError("");
    resetWorkspace(core, core.activeSessionId !== null ? "Cleared workspace (saved loops kept in Library)." : "Cleared all parts.");
  });
}

// ---------- Loop Library management actions ----------
export function renameCurrentSession(core: LooperCore, name: string): void {
  const { setSessionNameState, setLibrarySessions } = core.set;
  const clipped = name.slice(0, 48);
  core.sessionName = clipped;
  setSessionNameState(clipped);
  if (hasAnyRecordedLayers(core)) {
    scheduleAutoSave(core);
  } else if (core.activeSessionId) {
    const sid = core.activeSessionId;
    void updateLoopSessionMeta(sid, { name: clipped }).then(() => {
      setLibrarySessions(loadLoopLibraryIndex());
    });
  }
}

export function saveCurrentSessionNow(core: LooperCore): void {
  if (!hasAnyRecordedLayers(core)) return;
  scheduleAutoSave(core, true);
}

export function saveSessionCopy(core: LooperCore): void {
  const { setStatusNote } = core.set;
  if (!hasAnyRecordedLayers(core)) return;
  const base = (core.sessionName || defaultLoopSessionName(core.settings.bpm))
    .replace(/\s*\(copy(?:\s+\d+)?\)$/i, "")
    .trim();
  const copyName = `${base || "Loop"} (copy)`.slice(0, 48);
  clearPendingSaveTimer(core);
  void persistActiveSession(core, { forceNewId: true, overrideName: copyName }).then((ok) => {
    if (!core.alive) return;
    setStatusNote(ok ? `Saved copy "${copyName}" to Library.` : "Could not save copy — check browser storage space.");
  });
}

export function newSession(core: LooperCore): void {
  const { setError } = core.set;
  leaveWorkspace(core, () => {
    setError("");
    resetWorkspace(core, "New loop ready — press Space to record.");
  });
}

export function loadSavedSession(core: LooperCore, sessionId: string): void {
  const { setError, setLibrarySessions } = core.set;
  if (
    core.now.phase === "calibrating" ||
    core.now.phase === "count-in" ||
    core.now.phase === "recording" ||
    core.now.phase === "armed-overdub" ||
    core.now.phase === "overdubbing"
  ) {
    return;
  }
  core.actionGen++;
  const gen = ++core.sessionLoadGen; // from the click on: a loop asked for earlier must not arrive over this one
  leaveWorkspace(core, () => void (async () => {
    if (core.sessionLoadGen !== gen) return;
    let loaded: LoadedLoopSession | null;
    try {
      loaded = await loadLoopSession(sessionId);
    } catch {
      if (core.sessionLoadGen === gen) setError("This loop could not be read just now. It is still saved: try again.");
      return;
    }
    if (core.sessionLoadGen !== gen) return;
    if (!loaded) {
      setError("Saved loop audio could not be found in browser storage.");
      setLibrarySessions(await listLoopSessions());
      return;
    }
    setError("");
    applyLoadedSession(core, loaded, false);
    tellMissing(core, loaded);
    setLibrarySessions(loadLoopLibraryIndex());
  })());
}

export function renameSavedSession(core: LooperCore, sessionId: string, name: string): void {
  const { setSessionNameState, setLibrarySessions } = core.set;
  const clean = name.trim().slice(0, 48) || "Untitled Loop";
  if (core.activeSessionId === sessionId) {
    core.sessionName = clean;
    setSessionNameState(clean);
  }
  setLibrarySessions((prev) =>
    sortLoopSummaries(prev.map((s) => (s.id === sessionId ? { ...s, name: clean, updatedAt: Date.now() } : s))),
  );
  void updateLoopSessionMeta(sessionId, { name: clean }).then(() => {
    setLibrarySessions(loadLoopLibraryIndex());
  });
}

export function toggleStarSavedSession(core: LooperCore, sessionId: string): void {
  const { setSessionStarredState, setLibrarySessions } = core.set;
  const current = loadLoopLibraryIndex().find((s) => s.id === sessionId);
  const nextStarred = !(current?.starred ?? (core.activeSessionId === sessionId ? core.sessionStarred : false));
  if (core.activeSessionId === sessionId) {
    core.sessionStarred = nextStarred;
    setSessionStarredState(nextStarred);
  }
  setLibrarySessions((prev) =>
    sortLoopSummaries(prev.map((s) => (s.id === sessionId ? { ...s, starred: nextStarred } : s))),
  );
  void updateLoopSessionMeta(sessionId, { starred: nextStarred }).then(() => {
    setLibrarySessions(loadLoopLibraryIndex());
  });
}

export function duplicateSavedSession(core: LooperCore, sessionId: string): void {
  const { setLibrarySessions, setStatusNote } = core.set;
  void duplicateLoopSession(sessionId).then((copy) => {
    setLibrarySessions(loadLoopLibraryIndex());
    if (copy) setStatusNote(`Duplicated "${copy.name}".`);
  });
}

export function deleteSavedSession(core: LooperCore, sessionId: string): void {
  const { setActiveSessionIdState, setSessionStarredState, setSessionSaveState, setLibrarySessions, setStatusNote } = core.set;
  if (core.activeSessionId === sessionId) {
    clearPendingSaveTimer(core);
    core.activeSessionId = null;
    core.sessionStarred = false;
    setActiveSessionIdState(null);
    setSessionStarredState(false);
    setSessionSaveState("idle");
  }
  setLibrarySessions((prev) => prev.filter((s) => s.id !== sessionId));
  void deleteLoopSession(sessionId).then(() => {
    setLibrarySessions(loadLoopLibraryIndex());
    setStatusNote("Deleted saved loop from Library.");
  });
}

export function resumeLastSession(core: LooperCore) {
  const { active } = core.now;
  const { setLibrarySessions } = core.set;
  if (!active) return;
  let cancelled = false;
  let resumePending = false;
  void listLoopSessions().then((list) => {
    if (!cancelled) setLibrarySessions(list);
  });
  if (!core.autoResumeAttempted) {
    core.autoResumeAttempted = true;
    const lastId = loadActiveLoopSessionId();
    if (lastId && core.now.phase === "empty" && !hasAnyRecordedLayers(core)) {
      const gen = ++core.sessionLoadGen;
      resumePending = true;
      void loadLoopSession(lastId).then((loaded) => {
        resumePending = false;
        if (cancelled || core.sessionLoadGen !== gen) return;
        if (core.now.phase !== "empty" || hasAnyRecordedLayers(core)) return;
        if (!loaded) {
          saveActiveLoopSessionId(null);
          return;
        }
        applyLoadedSession(core, loaded, true);
        tellMissing(core, loaded);
      }).catch(() => { resumePending = false; }); // reported where it failed; the loop stays the one to open next time
    }
  }
  return () => {
    cancelled = true;
    // Interrupted mid-load (StrictMode mounts twice in development): let the next run resume instead.
    if (resumePending) core.autoResumeAttempted = false;
  };
}
