// The open loop keeps itself: a moment after every change, or at once.

import { defaultLoopSessionName, loadLoopLibraryIndex, newLoopSessionId, saveActiveLoopSessionId, saveLoopSession, type StoredLoopLayer, type StoredLoopPart, type StoredLoopSession } from "../library";
import type { LooperCore } from "./core";
import { clearPendingSaveTimer, hasAnyRecordedLayers } from "./stage";

/** Persist the active multi-part loop session to localStorage index + IndexedDB audio store. */
export async function persistActiveSession(core: LooperCore, opts?: { forceNewId?: boolean; overrideName?: string }): Promise<boolean> {
  const { setActiveSessionIdState, setSessionNameState, setSessionStarredState, setSessionSaveState, setLibrarySessions } = core.set;
  if (core.hydrating || !hasAnyRecordedLayers(core)) return true;
  const now = Date.now();
  const s = core.settings;
  let id = opts?.forceNewId ? newLoopSessionId() : core.activeSessionId;
  let createdAt = opts?.forceNewId ? now : core.sessionCreatedAt;
  let starred = opts?.forceNewId ? false : core.sessionStarred;
  if (!id) {
    id = newLoopSessionId();
    createdAt = now;
    starred = false;
  }
  const rawName = opts?.overrideName ?? core.sessionName;
  const name = rawName.trim().slice(0, 48) || defaultLoopSessionName(s.bpm, now);

  const prev = {
    id: core.activeSessionId,
    createdAt: core.sessionCreatedAt,
    name: core.sessionName,
    starred: core.sessionStarred,
  };
  core.activeSessionId = id;
  core.sessionCreatedAt = createdAt;
  core.sessionName = name;
  core.sessionStarred = starred;
  if (core.alive) {
    setActiveSessionIdState(id);
    setSessionNameState(name);
    setSessionStarredState(starred);
  }
  saveActiveLoopSessionId(id);

  const audioMap = new Map<string, { sampleRate: number; samples: Float32Array }>();
  const storedParts: StoredLoopPart[] = core.parts.map((p) => ({
    id: p.id,
    label: p.label,
    name: p.name,
    bars: p.bars,
    repeats: p.repeats,
    groove: p.groove,
    barHistory: [...p.barHistory],
    layers: p.layers.map<StoredLoopLayer>((l) => {
      audioMap.set(l.id, { sampleRate: l.sampleRate, samples: l.nativeRawBuffer });
      return {
        id: l.id,
        name: l.name,
        tone: l.tone,
        fx: { ...l.fx },
        autotune: { ...l.autotune },
        volume: l.volume,
        pan: l.pan,
        muted: l.muted,
        pocketShiftMs: l.pocketShiftMs,
        autoPocketMs: l.autoPocketMs,
        tighten: l.tighten,
        peaks: l.peaks,
        tailWrapped: l.tailWrapped,
        nativeBars: l.nativeBars,
        sampleRate: l.sampleRate,
        nativeSampleCount: l.nativeRawBuffer.length,
      };
    }),
  }));

  const snapshot: StoredLoopSession = {
    version: 1,
    id,
    name,
    createdAt,
    updatedAt: now,
    starred,
    bpm: s.bpm,
    beatsPerBar: s.beatsPerBar,
    barChoice: s.barChoice,
    groove: s.groove,
    grooveMuted: s.grooveMuted,
    grooveGain: s.grooveGain,
    activePartId: core.activePartId,
    partPlayMode: core.partPlayMode,
    parts: storedParts,
    byteSize: 0,
  };

  const prevDirty = new Set(core.dirtyAudioIds);
  const dirtySnapshot = opts?.forceNewId ? undefined : prevDirty;
  core.dirtyAudioIds.clear();

  if (core.alive) setSessionSaveState("saving");
  const saving = saveLoopSession(snapshot, audioMap, dirtySnapshot);
  core.saving = saving;
  const ok = await saving;
  if (core.saving === saving) core.saving = null;
  if (!ok) {
    for (const lid of prevDirty) core.dirtyAudioIds.add(lid);
    if (opts?.forceNewId && core.activeSessionId === id) {
      core.activeSessionId = prev.id;
      core.sessionCreatedAt = prev.createdAt;
      core.sessionName = prev.name;
      core.sessionStarred = prev.starred;
      saveActiveLoopSessionId(prev.id);
      if (core.alive) {
        setActiveSessionIdState(prev.id);
        setSessionNameState(prev.name);
        setSessionStarredState(prev.starred);
        setSessionSaveState("error");
      }
    }
  }
  if (core.alive) setLibrarySessions(loadLoopLibraryIndex());
  if (ok) core.unsavedWarned = false;
  if (core.alive && core.activeSessionId === id) {
    setSessionSaveState(ok ? "saved" : "error");
  }
  return ok;
}

export function scheduleAutoSave(core: LooperCore, immediate = false): void {
  const { setSessionSaveState } = core.set;
  if (core.hydrating || !hasAnyRecordedLayers(core)) return;
  core.unsavedWarned = false; // something new to lose: ask again before dropping it
  clearPendingSaveTimer(core);
  setSessionSaveState("saving");
  if (immediate) {
    void persistActiveSession(core);
    return;
  }
  core.saveTimer = window.setTimeout(() => {
    core.saveTimer = null;
    void persistActiveSession(core);
  }, 450);
}
