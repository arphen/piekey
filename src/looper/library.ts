// Durable local Loop Library for Piekey's multi-part guitar & vocal looper.
//
// Hybrid local-first persistence:
// - Lightweight session index + active session pointer live in `localStorage` so the
//   library list and "pick up where I left off" session name load synchronously with zero lag
//   and never threaten localStorage's ~5 MB quota.
// - Full session state & lossless 16-bit PCM native base blocks (`nativeRawBuffer`) live in
//   IndexedDB (`guitar-looper-v1`) so multi-part, multi-track loops survive browser restarts
//   at full CD-grade fidelity while retaining lossless `nativeBars` for Undo/Restore.
// - In-memory cache fallback ensures graceful operation when IndexedDB is unavailable.

import { commit, createPcmCache, createQueue, ensureStore, float32ToInt16, int16ToFloat32, openDatabase, PCM16_BYTES, read, type Pcm } from "../platform/idb";
import { clearStorageError, reportStorageError } from "../storage";
import type { AutotuneSettings } from "./autotune";
import type { WaveformBucket } from "./dsp";
import type { PartPlayMode } from "./parts";
import type { BarChoice, GrooveStyle, LayerFx, LayerTone } from "./presets";

export const LOOP_LIBRARY_INDEX_KEY = "guitar-looper-library-index-v1";
export const LOOP_ACTIVE_SESSION_KEY = "guitar-looper-active-session-v1";

const STORE_SESSIONS = "sessions";
const STORE_AUDIO = "audio";

export interface LoopSessionSummary {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  starred: boolean;
  bpm: number;
  beatsPerBar: number;
  groove: GrooveStyle;
  partPlayMode: PartPlayMode;
  partCount: number;
  partNames: string[];
  layerCount: number;
  totalBars: number;
  byteSize: number;
}

export interface StoredLoopLayer {
  id: string;
  name: string;
  tone: LayerTone;
  fx: LayerFx;
  autotune: AutotuneSettings;
  volume: number;
  pan: number;
  muted: boolean;
  pocketShiftMs: number;
  autoPocketMs: number;
  tighten: number;
  peaks: WaveformBucket[];
  tailWrapped: boolean;
  nativeBars: number;
  sampleRate: number;
  nativeSampleCount: number;
}

export interface StoredLoopPart {
  id: string;
  label: string;
  name: string;
  bars: number;
  repeats: number;
  groove: boolean;
  barHistory: number[];
  layers: StoredLoopLayer[];
}

export interface StoredLoopSession {
  version: 1;
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  starred: boolean;
  bpm: number;
  beatsPerBar: number;
  barChoice: BarChoice;
  groove: GrooveStyle;
  grooveMuted: boolean;
  grooveGain: number;
  activePartId: string;
  partPlayMode: PartPlayMode;
  parts: StoredLoopPart[];
  byteSize: number;
}

interface StoredLoopAudioRow {
  key: string; // `${sessionId}:${layerId}`
  sessionId: string;
  layerId: string;
  sampleRate: number;
  pcm16: ArrayBuffer;
}

export interface LoadedLoopSession {
  session: StoredLoopSession;
  audioByLayerId: Map<string, Pcm>;
  /** Tracks whose sound is gone from storage. Saving the session again would lose their place in it too. */
  missing: string[];
}

// In-memory cache fallback (also speeds up reload/switching inside the active tab).
const memorySessions = new Map<string, StoredLoopSession>();
const memoryAudio = createPcmCache();
const inOrder = createQueue(); // by session: an autosave asked for before a delete must not bring it back
const deleted = new Set<string>();
const FAILED = "Looper library transaction failed.";

export function loopAudioKey(sessionId: string, layerId: string): string {
  return `${sessionId}:${layerId}`;
}

export function newLoopSessionId(): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `loop-${Date.now().toString(36)}-${rand}`;
}

export function defaultLoopSessionName(bpm: number, now = Date.now()): string {
  const d = new Date(now);
  const mon = d.toLocaleString("en-US", { month: "short" });
  const day = d.getDate();
  return `Jam ${Math.round(bpm)} bpm · ${mon} ${day}`;
}

/** Linearly resample a mono PCM buffer when audio hardware sample rate changed between sessions (e.g. 44.1 ↔ 48 kHz). */
export function resampleLoopBuffer(samples: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (samples.length === 0 || !Number.isFinite(fromRate) || !Number.isFinite(toRate) || fromRate <= 0 || toRate <= 0) {
    return samples;
  }
  if (Math.round(fromRate) === Math.round(toRate)) return samples;
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.round(samples.length / ratio));
  const out = new Float32Array(outLen);
  const lastIdx = samples.length - 1;
  for (let i = 0; i < outLen; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const a = samples[Math.min(idx, lastIdx)];
    const b = samples[Math.min(idx + 1, lastIdx)];
    out[i] = a + (b - a) * frac;
  }
  return out;
}

export function formatLoopBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 KB";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatLoopAge(timestamp: number, now = Date.now()): string {
  const diffS = Math.max(0, Math.floor((now - timestamp) / 1000));
  if (diffS < 45) return "Just now";
  const diffM = Math.floor(diffS / 60);
  if (diffM < 60) return `${diffM}m ago`;
  const diffH = Math.floor(diffM / 60);
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.floor(diffH / 24);
  if (diffD < 7) return `${diffD}d ago`;
  const d = new Date(timestamp);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function summarizeLoopSession(session: StoredLoopSession): LoopSessionSummary {
  const recordedParts = session.parts.filter((p) => p.layers.length > 0);
  const partsForStats = recordedParts.length > 0 ? recordedParts : session.parts;
  const layerCount = session.parts.reduce((sum, p) => sum + p.layers.length, 0);
  const totalBars = partsForStats.reduce((sum, p) => sum + Math.max(1, p.bars) * Math.max(1, p.repeats), 0);
  return {
    id: session.id,
    name: session.name,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    starred: session.starred,
    bpm: session.bpm,
    beatsPerBar: session.beatsPerBar,
    groove: session.groove,
    partPlayMode: session.partPlayMode,
    partCount: recordedParts.length || session.parts.length,
    partNames: partsForStats.map((p) => `${p.label} ${p.name}`),
    layerCount,
    totalBars,
    byteSize: session.byteSize,
  };
}

export function sortLoopSummaries(list: readonly LoopSessionSummary[]): LoopSessionSummary[] {
  return [...list].sort((a, b) => {
    if (a.starred !== b.starred) return a.starred ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
}

// ---------- Synchronous localStorage index & active-session pointer ----------

export function loadLoopLibraryIndex(): LoopSessionSummary[] {
  try {
    const raw = localStorage.getItem(LOOP_LIBRARY_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: LoopSessionSummary[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const r = item as Partial<LoopSessionSummary>;
      if (typeof r.id !== "string" || !r.id) continue;
      out.push({
        id: r.id,
        name: typeof r.name === "string" && r.name.trim() ? r.name : "Untitled Loop",
        createdAt: typeof r.createdAt === "number" ? r.createdAt : Date.now(),
        updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : Date.now(),
        starred: Boolean(r.starred),
        bpm: typeof r.bpm === "number" && Number.isFinite(r.bpm) ? r.bpm : 92,
        beatsPerBar: typeof r.beatsPerBar === "number" && Number.isFinite(r.beatsPerBar) ? r.beatsPerBar : 4,
        groove: r.groove === "off" || r.groove === "click" || r.groove === "drums" || r.groove === "swing" ? r.groove : "drums",
        partPlayMode: r.partPlayMode === "chain" ? "chain" : "loop-part",
        partCount: typeof r.partCount === "number" ? r.partCount : 1,
        partNames: Array.isArray(r.partNames) ? r.partNames.filter((x): x is string => typeof x === "string") : [],
        layerCount: typeof r.layerCount === "number" ? r.layerCount : 0,
        totalBars: typeof r.totalBars === "number" ? r.totalBars : 4,
        byteSize: typeof r.byteSize === "number" ? r.byteSize : 0,
      });
    }
    return sortLoopSummaries(out);
  } catch {
    return [];
  }
}

export function saveLoopLibraryIndex(summaries: readonly LoopSessionSummary[]): void {
  try {
    localStorage.setItem(LOOP_LIBRARY_INDEX_KEY, JSON.stringify(sortLoopSummaries(summaries)));
  } catch {
    // localStorage quota or private browsing; IndexedDB remains authoritative.
  }
}

export function loadActiveLoopSessionId(): string | null {
  try {
    const raw = localStorage.getItem(LOOP_ACTIVE_SESSION_KEY);
    return raw && raw.trim() ? raw.trim() : null;
  } catch {
    return null;
  }
}

export function saveActiveLoopSessionId(id: string | null): void {
  try {
    if (!id) localStorage.removeItem(LOOP_ACTIVE_SESSION_KEY);
    else localStorage.setItem(LOOP_ACTIVE_SESSION_KEY, id);
  } catch {
    // preference only
  }
}

// ---------- IndexedDB durable storage ----------

const openDb = () => openDatabase("guitar-looper-v1", 1, (db) => {
  ensureStore(db, STORE_SESSIONS, "id", { name: "updatedAt", on: "updatedAt" });
  ensureStore(db, STORE_AUDIO, "key", { name: "sessionId", on: "sessionId" });
});
const audioKeys = (db: IDBDatabase, sessionId: string) =>
  read<string[]>(db.transaction(STORE_AUDIO).objectStore(STORE_AUDIO).index("sessionId").getAllKeys(sessionId), "Could not read saved loops.");

function upsertIndexSummary(summary: LoopSessionSummary): LoopSessionSummary[] {
  const cur = loadLoopLibraryIndex().filter((s) => s.id !== summary.id);
  const next = sortLoopSummaries([summary, ...cur]);
  saveLoopLibraryIndex(next);
  return next;
}

function removeIndexSummary(id: string): LoopSessionSummary[] {
  const next = sortLoopSummaries(loadLoopLibraryIndex().filter((s) => s.id !== id));
  saveLoopLibraryIndex(next);
  return next;
}

/** List all saved loop sessions (reconciling localStorage index with IndexedDB and memory cache). */
export async function listLoopSessions(): Promise<LoopSessionSummary[]> {
  const byId = new Map<string, LoopSessionSummary>();
  for (const s of loadLoopLibraryIndex()) byId.set(s.id, s);

  const db = await openDb();
  if (db) {
    try {
      const rows = (await read<StoredLoopSession[]>(db.transaction(STORE_SESSIONS).objectStore(STORE_SESSIONS).getAll(), "Could not read saved loops."))
        .filter((row) => !deleted.has(row.id));
      // Reconcile against IndexedDB when IndexedDB is live so deleted sessions don't linger as ghosts.
      const idbIds = new Set<string>();
      for (const row of rows) {
        idbIds.add(row.id);
        const cached = memorySessions.get(row.id);
        if (!cached || row.updatedAt >= cached.updatedAt) {
          memorySessions.set(row.id, row);
          byId.set(row.id, summarizeLoopSession(row));
        }
      }
      for (const id of [...byId.keys()]) {
        if (!idbIds.has(id) && !memorySessions.has(id)) {
          byId.delete(id);
        }
      }
      clearStorageError("looper-read");
    } catch (error) {
      reportStorageError("looper-read", error, "Saved loops could not be read from browser storage.");
    } finally {
      db.close();
    }
  }

  for (const session of memorySessions.values()) {
    byId.set(session.id, summarizeLoopSession(session));
  }

  const sorted = sortLoopSummaries([...byId.values()]);
  saveLoopLibraryIndex(sorted);
  return sorted;
}

/**
 * Save a full loop session + any dirty/new native base-block PCM buffers.
 * Automatically prunes orphaned layer audio keys that were removed from this session.
 */
export function saveLoopSession(
  session: StoredLoopSession,
  audioEntries: ReadonlyMap<string, Pcm>,
  dirtyLayerIds?: ReadonlySet<string>,
): Promise<boolean> {
  if (deleted.has(session.id)) return Promise.resolve(false);
  const layers = session.parts.flatMap((part) => part.layers);
  const liveLayerIds = new Set(layers.map((layer) => layer.id));
  const id = session.id;
  const withSize: StoredLoopSession = { ...session, byteSize: layers.reduce((sum, layer) => sum + layer.nativeSampleCount * PCM16_BYTES, 0) };

  // Always update memory cache + fast localStorage index immediately.
  memorySessions.set(id, withSize);
  for (const [layerId, entry] of audioEntries) {
    const key = loopAudioKey(id, layerId);
    // The very sound that is held already keeps its mark of being stored
    if (liveLayerIds.has(layerId) && memoryAudio.get(key)?.samples !== entry.samples) memoryAudio.set(key, entry, false);
  }
  for (const key of memoryAudio.keys()) if (key.startsWith(`${id}:`) && !liveLayerIds.has(key.slice(id.length + 1))) memoryAudio.delete(key);
  upsertIndexSummary(summarizeLoopSession(withSize));

  return inOrder(id, async () => {
    if (deleted.has(id)) return false;
    const db = await openDb();
    // Graceful fallback when IndexedDB is unavailable (e.g. jsdom tests or restricted private tabs).
    if (!db) return typeof indexedDB === "undefined";
    try {
      // Existing audio of this session, so deleted tracks don't leak disk space
      const existing = new Set(await audioKeys(db, id).catch((): string[] => []));
      const writes = [...audioEntries].filter(([layerId]) =>
        liveLayerIds.has(layerId) && (!dirtyLayerIds || dirtyLayerIds.has(layerId) || !existing.has(loopAudioKey(id, layerId))));
      await commit(db, [STORE_SESSIONS, STORE_AUDIO], FAILED, (tx) => {
        const audio = tx.objectStore(STORE_AUDIO);
        tx.objectStore(STORE_SESSIONS).put(withSize);
        for (const key of existing) if (!liveLayerIds.has(key.slice(id.length + 1))) audio.delete(key);
        for (const [layerId, entry] of writes) {
          const row: StoredLoopAudioRow = { key: loopAudioKey(id, layerId), sessionId: id, layerId, sampleRate: entry.sampleRate, pcm16: float32ToInt16(entry.samples).buffer as ArrayBuffer };
          audio.put(row);
        }
      });
      for (const [layerId, entry] of audioEntries) memoryAudio.markStored(loopAudioKey(id, layerId), entry);
      clearStorageError("looper-save");
      return true;
    } catch (error) {
      reportStorageError(
        "looper-save",
        error,
        "Could not save loop audio to browser storage (space may be full). Export WAV before closing.",
      );
      return false;
    } finally {
      db.close();
    }
  });
}

/**
 * Load a saved loop session and all of its lossless native base-block PCM buffers. Null when there is no such
 * session. Throws when it could not be read: opened without its tracks, the next save would delete them.
 */
export async function loadLoopSession(sessionId: string): Promise<LoadedLoopSession | null> {
  if (deleted.has(sessionId)) return null;
  let session = memorySessions.get(sessionId) ?? null;
  const audioByLayerId = new Map<string, Pcm>();
  const layerIds = () => session!.parts.flatMap((part) => part.layers.map((layer) => layer.id));
  const fromMemory = () => {
    for (const layerId of layerIds()) {
      const cached = memoryAudio.get(loopAudioKey(sessionId, layerId));
      if (cached) audioByLayerId.set(layerId, cached);
    }
  };
  if (session) fromMemory();

  if (!session || audioByLayerId.size < layerIds().length) {
    const db = await openDb();
    try {
      if (!db && typeof indexedDB !== "undefined") throw new Error("The loop library could not be opened.");
      if (db && !session) {
        session = await read<StoredLoopSession | undefined>(db.transaction(STORE_SESSIONS).objectStore(STORE_SESSIONS).get(sessionId), "Could not load saved loop.") ?? null;
        if (session) {
          memorySessions.set(sessionId, session);
          fromMemory();
        }
      }
      if (db && session) {
        const rows = await read<StoredLoopAudioRow[]>(db.transaction(STORE_AUDIO).objectStore(STORE_AUDIO).index("sessionId").getAll(sessionId), "Could not load loop audio.");
        const live = new Set(layerIds());
        for (const row of rows) {
          if (audioByLayerId.has(row.layerId) || !live.has(row.layerId)) continue;
          const decoded = { sampleRate: row.sampleRate, samples: int16ToFloat32(new Int16Array(row.pcm16)) };
          memoryAudio.set(row.key, decoded, true);
          audioByLayerId.set(row.layerId, decoded);
        }
      }
      clearStorageError("looper-read");
    } catch (error) {
      reportStorageError("looper-read", error, "Saved loop audio could not be read from browser storage. The loop is left as it is.");
      throw error;
    } finally {
      db?.close();
    }
  }

  return session && { session, audioByLayerId, missing: layerIds().filter((layerId) => !audioByLayerId.has(layerId)) };
}

/** Update lightweight session metadata (rename or star/pin) without reading or rewriting any PCM audio! */
export async function updateLoopSessionMeta(
  sessionId: string,
  patch: { name?: string; starred?: boolean },
): Promise<LoopSessionSummary | null> {
  const edit = <T extends { name: string; starred: boolean; updatedAt: number }>(from: T): T => ({
    ...from,
    ...(patch.name !== undefined ? { name: patch.name.trim().slice(0, 48) || "Untitled Loop", updatedAt: Date.now() } : {}),
    ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
  });
  return inOrder(sessionId, async () => {
    if (deleted.has(sessionId)) return null;
    const db = await openDb();
    try {
      const session = memorySessions.get(sessionId)
        ?? (db ? await read<StoredLoopSession | undefined>(db.transaction(STORE_SESSIONS).objectStore(STORE_SESSIONS).get(sessionId), "Could not load loop metadata.").catch(() => undefined) : undefined);
      if (!session) {
        // Known from the index alone
        const listed = loadLoopLibraryIndex().find((s) => s.id === sessionId);
        if (!listed) return null;
        const summary = edit(listed);
        upsertIndexSummary(summary);
        return summary;
      }
      const updated = edit(session);
      memorySessions.set(updated.id, updated);
      const summary = summarizeLoopSession(updated);
      upsertIndexSummary(summary);
      // Non-fatal when it fails: memory & index already updated.
      if (db) await commit(db, STORE_SESSIONS, FAILED, (tx) => tx.objectStore(STORE_SESSIONS).put(updated)).catch(() => undefined);
      return summary;
    } finally {
      db?.close();
    }
  });
}

/** Clone a saved loop session (including all parts, layers, FX & PCM audio) under a new ID. */
export async function duplicateLoopSession(sessionId: string): Promise<LoopSessionSummary | null> {
  const loaded = await loadLoopSession(sessionId).catch(() => null);
  if (!loaded) return null;
  const now = Date.now();
  const cloneId = newLoopSessionId();
  const baseName = loaded.session.name.replace(/\s*\(copy(?:\s+\d+)?\)$/i, "").trim();
  const cloned: StoredLoopSession = {
    ...loaded.session,
    id: cloneId,
    name: `${baseName || "Loop"} (copy)`.slice(0, 48),
    createdAt: now,
    updatedAt: now,
    starred: false,
  };
  await saveLoopSession(cloned, loaded.audioByLayerId);
  return summarizeLoopSession(cloned);
}

/** Permanently delete a saved loop session and all of its stored PCM audio buffers. */
export function deleteLoopSession(sessionId: string): Promise<void> {
  deleted.add(sessionId);
  memorySessions.delete(sessionId);
  for (const key of memoryAudio.keys()) if (key.startsWith(`${sessionId}:`)) memoryAudio.delete(key);
  removeIndexSummary(sessionId);
  if (loadActiveLoopSessionId() === sessionId) saveActiveLoopSessionId(null);

  return inOrder(sessionId, async () => {
    const db = await openDb();
    if (!db) return;
    try {
      const keys = await audioKeys(db, sessionId);
      await commit(db, [STORE_SESSIONS, STORE_AUDIO], FAILED, (tx) => {
        tx.objectStore(STORE_SESSIONS).delete(sessionId);
        for (const key of keys) tx.objectStore(STORE_AUDIO).delete(key);
      });
    } catch (error) {
      deleted.delete(sessionId); // still there, so it is listed again rather than lost sight of
      reportStorageError("looper-save", error, "Could not delete the saved loop from browser storage.");
    } finally {
      db.close();
    }
  });
}

/** Test-only helper to clear the in-memory looper library cache between runs. */
export function resetLooperLibraryCacheForTests(): void {
  memorySessions.clear();
  memoryAudio.clear();
  deleted.clear();
}
