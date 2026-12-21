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

import { clearStorageError, reportStorageError } from "../storage";
import type { AutotuneSettings } from "./autotune";
import type { WaveformBucket } from "./dsp";
import type { PartPlayMode } from "./parts";
import type { BarChoice, GrooveStyle, LayerFx, LayerTone } from "./presets";

export const LOOP_LIBRARY_INDEX_KEY = "guitar-looper-library-index-v1";
export const LOOP_ACTIVE_SESSION_KEY = "guitar-looper-active-session-v1";

const DB_NAME = "guitar-looper-v1";
const DB_VERSION = 1;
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
  audioByLayerId: Map<string, { sampleRate: number; samples: Float32Array }>;
}

// In-memory cache fallback (also speeds up reload/switching inside the active tab).
const memorySessions = new Map<string, StoredLoopSession>();
const memoryAudio = new Map<string, { sampleRate: number; samples: Float32Array }>();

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

export function encodeLoopPcm16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    out[i] = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }
  return out;
}

export function decodeLoopPcm16(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    out[i] = pcm[i] / 32768;
  }
  return out;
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

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) {
        db?.close();
        return;
      }
      settled = true;
      resolve(db);
    };
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
          const sessions = db.createObjectStore(STORE_SESSIONS, { keyPath: "id" });
          sessions.createIndex("updatedAt", "updatedAt");
        }
        if (!db.objectStoreNames.contains(STORE_AUDIO)) {
          const audio = db.createObjectStore(STORE_AUDIO, { keyPath: "key" });
          audio.createIndex("sessionId", "sessionId");
        }
      };
      req.onsuccess = () => {
        req.result.onversionchange = () => req.result.close();
        finish(req.result);
      };
      req.onerror = req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("Looper library transaction failed."));
  });
}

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
      const rows = await new Promise<StoredLoopSession[]>((resolve, reject) => {
        const req = db.transaction(STORE_SESSIONS).objectStore(STORE_SESSIONS).getAll();
        req.onsuccess = () => resolve((req.result as StoredLoopSession[]) ?? []);
        req.onerror = () => reject(req.error ?? new Error("Could not read saved loops."));
      });
      // Reconcile against IndexedDB when IndexedDB is live so deleted sessions don't linger as ghosts.
      const idbIds = new Set<string>();
      for (const row of rows) {
        idbIds.add(row.id);
        memorySessions.set(row.id, row);
        byId.set(row.id, summarizeLoopSession(row));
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
export async function saveLoopSession(
  session: StoredLoopSession,
  audioEntries: ReadonlyMap<string, { sampleRate: number; samples: Float32Array }>,
  dirtyLayerIds?: ReadonlySet<string>,
): Promise<boolean> {
  const liveLayerIds = new Set<string>();
  let totalBytes = 0;
  for (const part of session.parts) {
    for (const layer of part.layers) {
      liveLayerIds.add(layer.id);
      totalBytes += layer.nativeSampleCount * 2; // 16-bit PCM
    }
  }
  const withSize: StoredLoopSession = { ...session, byteSize: totalBytes };

  // Always update memory cache + fast localStorage index immediately.
  memorySessions.set(withSize.id, withSize);
  for (const [layerId, entry] of audioEntries) {
    if (liveLayerIds.has(layerId)) {
      memoryAudio.set(loopAudioKey(withSize.id, layerId), entry);
    }
  }
  for (const key of [...memoryAudio.keys()]) {
    if (key.startsWith(`${withSize.id}:`)) {
      const lid = key.slice(withSize.id.length + 1);
      if (!liveLayerIds.has(lid)) memoryAudio.delete(key);
    }
  }
  upsertIndexSummary(summarizeLoopSession(withSize));

  const db = await openDb();
  if (!db) {
    // Graceful fallback when IndexedDB is unavailable (e.g. jsdom tests or restricted private tabs).
    return typeof indexedDB === "undefined";
  }

  try {
    // Check existing audio keys for this session so deleted tracks don't leak disk space.
    const existingKeys = await new Promise<string[]>((resolve) => {
      try {
        const req = db
          .transaction(STORE_AUDIO)
          .objectStore(STORE_AUDIO)
          .index("sessionId")
          .getAllKeys(withSize.id);
        req.onsuccess = () => resolve((req.result as string[]) ?? []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });

    const tx = db.transaction([STORE_SESSIONS, STORE_AUDIO], "readwrite");
    const done = txDone(tx);
    void done.catch(() => undefined);

    tx.objectStore(STORE_SESSIONS).put(withSize);
    const audioStore = tx.objectStore(STORE_AUDIO);

    // Delete orphaned layer audio rows
    for (const existingKey of existingKeys) {
      const lid = existingKey.slice(withSize.id.length + 1);
      if (!liveLayerIds.has(lid)) {
        audioStore.delete(existingKey);
      }
    }

    // Write only new/dirty audio buffers (or any buffer missing from IDB!)
    const existingSet = new Set(existingKeys);
    for (const [layerId, entry] of audioEntries) {
      if (!liveLayerIds.has(layerId)) continue;
      const key = loopAudioKey(withSize.id, layerId);
      const needsWrite = !dirtyLayerIds || dirtyLayerIds.has(layerId) || !existingSet.has(key);
      if (!needsWrite) continue;
      const pcm = encodeLoopPcm16(entry.samples);
      const row: StoredLoopAudioRow = {
        key,
        sessionId: withSize.id,
        layerId,
        sampleRate: entry.sampleRate,
        pcm16: pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength) as ArrayBuffer,
      };
      audioStore.put(row);
    }

    await done;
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
}

/** Load a saved loop session and all of its lossless native base-block PCM buffers. */
export async function loadLoopSession(sessionId: string): Promise<LoadedLoopSession | null> {
  let session: StoredLoopSession | null = memorySessions.get(sessionId) ?? null;
  const audioByLayerId = new Map<string, { sampleRate: number; samples: Float32Array }>();

  const db = await openDb();
  if (db) {
    try {
      if (!session) {
        const row = await new Promise<StoredLoopSession | undefined>((resolve, reject) => {
          const req = db.transaction(STORE_SESSIONS).objectStore(STORE_SESSIONS).get(sessionId);
          req.onsuccess = () => resolve(req.result as StoredLoopSession | undefined);
          req.onerror = () => reject(req.error ?? new Error("Could not load saved loop."));
        });
        if (row) {
          session = row;
          memorySessions.set(row.id, row);
        }
      }
      if (session) {
        // Hydrate any layer buffers missing from memory cache.
        const neededIds: string[] = [];
        for (const p of session.parts) {
          for (const l of p.layers) {
            const cached = memoryAudio.get(loopAudioKey(session.id, l.id));
            if (cached) audioByLayerId.set(l.id, cached);
            else neededIds.push(l.id);
          }
        }
        if (neededIds.length > 0) {
          const rows = await new Promise<StoredLoopAudioRow[]>((resolve, reject) => {
            const req = db
              .transaction(STORE_AUDIO)
              .objectStore(STORE_AUDIO)
              .index("sessionId")
              .getAll(session!.id);
            req.onsuccess = () => resolve((req.result as StoredLoopAudioRow[]) ?? []);
            req.onerror = () => reject(req.error ?? new Error("Could not load loop audio."));
          });
          for (const row of rows) {
            const decoded = {
              sampleRate: row.sampleRate,
              samples: decodeLoopPcm16(new Int16Array(row.pcm16)),
            };
            memoryAudio.set(row.key, decoded);
            audioByLayerId.set(row.layerId, decoded);
          }
        }
      }
      clearStorageError("looper-read");
    } catch (error) {
      reportStorageError("looper-read", error, "Saved loop audio could not be read from browser storage.");
    } finally {
      db.close();
    }
  }

  if (!session) return null;

  // Populate any remaining audio from memory cache (e.g. when IndexedDB is unavailable in tests).
  for (const p of session.parts) {
    for (const l of p.layers) {
      if (!audioByLayerId.has(l.id)) {
        const cached = memoryAudio.get(loopAudioKey(session.id, l.id));
        if (cached) audioByLayerId.set(l.id, cached);
      }
    }
  }

  return { session, audioByLayerId };
}

/** Update lightweight session metadata (rename or star/pin) without reading or rewriting any PCM audio! */
export async function updateLoopSessionMeta(
  sessionId: string,
  patch: { name?: string; starred?: boolean },
): Promise<LoopSessionSummary | null> {
  let session: StoredLoopSession | null = memorySessions.get(sessionId) ?? null;
  const db = await openDb();
  if (!session && db) {
    try {
      const row = await new Promise<StoredLoopSession | undefined>((resolve, reject) => {
        const req = db.transaction(STORE_SESSIONS).objectStore(STORE_SESSIONS).get(sessionId);
        req.onsuccess = () => resolve(req.result as StoredLoopSession | undefined);
        req.onerror = () => reject(req.error ?? new Error("Could not load loop metadata."));
      });
      if (row) session = row;
    } catch {
      // Fallback to localStorage index summary below.
    }
  }

  const existingSummary = loadLoopLibraryIndex().find((s) => s.id === sessionId);
  if (!session && !existingSummary) {
    db?.close();
    return null;
  }

  const now = Date.now();
  if (session) {
    const updated: StoredLoopSession = {
      ...session,
      name: patch.name !== undefined ? patch.name.trim().slice(0, 48) || "Untitled Loop" : session.name,
      starred: patch.starred !== undefined ? patch.starred : session.starred,
      updatedAt: patch.name !== undefined ? now : session.updatedAt,
    };
    memorySessions.set(updated.id, updated);
    const summary = summarizeLoopSession(updated);
    upsertIndexSummary(summary);
    if (db) {
      try {
        const tx = db.transaction(STORE_SESSIONS, "readwrite");
        const done = txDone(tx);
        void done.catch(() => undefined);
        tx.objectStore(STORE_SESSIONS).put(updated);
        await done;
      } catch {
        // Non-fatal metadata update error; memory & index already updated.
      } finally {
        db.close();
      }
    }
    return summary;
  }

  db?.close();
  const updatedSummary: LoopSessionSummary = {
    ...existingSummary!,
    name: patch.name !== undefined ? patch.name.trim().slice(0, 48) || "Untitled Loop" : existingSummary!.name,
    starred: patch.starred !== undefined ? patch.starred : existingSummary!.starred,
    updatedAt: patch.name !== undefined ? now : existingSummary!.updatedAt,
  };
  upsertIndexSummary(updatedSummary);
  return updatedSummary;
}

/** Clone a saved loop session (including all parts, layers, FX & PCM audio) under a new ID. */
export async function duplicateLoopSession(sessionId: string): Promise<LoopSessionSummary | null> {
  const loaded = await loadLoopSession(sessionId);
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
export async function deleteLoopSession(sessionId: string): Promise<void> {
  memorySessions.delete(sessionId);
  for (const key of [...memoryAudio.keys()]) {
    if (key.startsWith(`${sessionId}:`)) memoryAudio.delete(key);
  }
  removeIndexSummary(sessionId);
  if (loadActiveLoopSessionId() === sessionId) {
    saveActiveLoopSessionId(null);
  }

  const db = await openDb();
  if (!db) return;
  try {
    const keys = await new Promise<string[]>((resolve) => {
      try {
        const req = db.transaction(STORE_AUDIO).objectStore(STORE_AUDIO).index("sessionId").getAllKeys(sessionId);
        req.onsuccess = () => resolve((req.result as string[]) ?? []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
    const tx = db.transaction([STORE_SESSIONS, STORE_AUDIO], "readwrite");
    const done = txDone(tx);
    void done.catch(() => undefined);
    tx.objectStore(STORE_SESSIONS).delete(sessionId);
    const audioStore = tx.objectStore(STORE_AUDIO);
    for (const k of keys) audioStore.delete(k);
    await done;
  } catch (error) {
    reportStorageError("looper-save", error, "Could not delete the saved loop from browser storage.");
  } finally {
    db.close();
  }
}

/** Test-only helper to clear the in-memory looper library cache between runs. */
export function resetLooperLibraryCacheForTests(): void {
  memorySessions.clear();
  memoryAudio.clear();
}
