// Durable IndexedDB storage for Studio recordings and per-track PCM audio.
// Lightweight metadata + waveform peaks live in `projects`; raw 16-bit PCM
// lives per track in `audio`, so browsing a large library stays instant while
// keeping recordings non-destructive for future multi-track mixing.

import { clearStorageError, reportStorageError } from "../storage";
import { float32ToInt16, int16ToFloat32, type StudioRecordingMeta } from "./model";

const DB_NAME = "guitar-studio-v1";
const DB_VERSION = 1;
const STORE_PROJECTS = "projects";
const STORE_AUDIO = "audio";

interface StoredTrackAudio {
  id: string;
  projectId: string;
  sampleRate: number;
  pcm16: ArrayBuffer;
}

// In-memory fallback cache so if IndexedDB fails/quota-fills, the player can
// still listen, trim, and download their recording before closing the tab.
const memoryProjects = new Map<string, StudioRecordingMeta>();
const memoryAudio = new Map<string, { sampleRate: number; samples: Float32Array }>();

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) { db?.close(); return; }
      settled = true;
      resolve(db);
    };
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_PROJECTS)) {
          const projects = db.createObjectStore(STORE_PROJECTS, { keyPath: "id" });
          projects.createIndex("updatedAt", "updatedAt");
        }
        if (!db.objectStoreNames.contains(STORE_AUDIO)) {
          const audio = db.createObjectStore(STORE_AUDIO, { keyPath: "id" });
          audio.createIndex("projectId", "projectId");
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
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error("Studio storage transaction failed."));
  });
}

export async function listStudioProjects(): Promise<StudioRecordingMeta[]> {
  const byId = new Map<string, StudioRecordingMeta>();
  const db = await openDb();
  if (db) {
    try {
      const rows = await new Promise<StudioRecordingMeta[]>((resolve, reject) => {
        const req = db.transaction(STORE_PROJECTS).objectStore(STORE_PROJECTS).getAll();
        req.onsuccess = () => resolve((req.result as StudioRecordingMeta[]) ?? []);
        req.onerror = () => reject(req.error ?? new Error("Could not read studio recordings."));
      });
      for (const r of rows) byId.set(r.id, r);
      clearStorageError("studio-read");
    } catch (error) {
      reportStorageError("studio-read", error, "Saved studio recordings could not be read from browser storage.");
    } finally {
      db.close();
    }
  }
  for (const [id, meta] of memoryProjects) byId.set(id, meta);
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveStudioProject(meta: StudioRecordingMeta): Promise<boolean> {
  memoryProjects.set(meta.id, meta);
  const db = await openDb();
  if (!db) {
    reportStorageError("studio", new Error("IndexedDB unavailable"), "Studio recording is kept in this open tab only. Download it before closing.");
    return false;
  }
  try {
    const tx = db.transaction(STORE_PROJECTS, "readwrite");
    const done = txDone(tx);
    void done.catch(() => undefined);
    tx.objectStore(STORE_PROJECTS).put(meta);
    await done;
    clearStorageError("studio");
    return true;
  } catch (error) {
    reportStorageError("studio", error, "A studio recording could not be saved to browser storage. Download it before closing this tab.");
    return false;
  } finally {
    db.close();
  }
}

export async function saveStudioTrackAudio(
  projectId: string,
  trackId: string,
  sampleRate: number,
  samples: Float32Array,
): Promise<boolean> {
  memoryAudio.set(trackId, { sampleRate, samples });
  const db = await openDb();
  if (!db) {
    reportStorageError("studio", new Error("IndexedDB unavailable"), "Studio audio is kept in memory only. Download it before closing.");
    return false;
  }
  try {
    const pcm16 = float32ToInt16(samples);
    const record: StoredTrackAudio = {
      id: trackId,
      projectId,
      sampleRate,
      pcm16: pcm16.buffer.slice(pcm16.byteOffset, pcm16.byteOffset + pcm16.byteLength) as ArrayBuffer,
    };
    const tx = db.transaction(STORE_AUDIO, "readwrite");
    const done = txDone(tx);
    void done.catch(() => undefined);
    tx.objectStore(STORE_AUDIO).put(record);
    await done;
    clearStorageError("studio");
    return true;
  } catch (error) {
    reportStorageError("studio", error, "Audio could not be written to browser storage (space may be full). Download the recording before closing.");
    return false;
  } finally {
    db.close();
  }
}

export async function loadStudioTrackAudio(trackId: string): Promise<{ sampleRate: number; samples: Float32Array } | null> {
  const cached = memoryAudio.get(trackId);
  if (cached) return cached;
  const db = await openDb();
  if (!db) return null;
  try {
    const row = await new Promise<StoredTrackAudio | undefined>((resolve, reject) => {
      const req = db.transaction(STORE_AUDIO).objectStore(STORE_AUDIO).get(trackId);
      req.onsuccess = () => resolve(req.result as StoredTrackAudio | undefined);
      req.onerror = () => reject(req.error ?? new Error("Could not read track audio."));
    });
    if (!row) return null;
    const samples = int16ToFloat32(new Int16Array(row.pcm16));
    const entry = { sampleRate: row.sampleRate, samples };
    memoryAudio.set(trackId, entry);
    return entry;
  } catch (error) {
    reportStorageError("studio-read", error, "Track audio could not be read from browser storage.");
    return null;
  } finally {
    db.close();
  }
}

export async function loadStudioProjectAudio(
  meta: StudioRecordingMeta,
): Promise<Map<string, { sampleRate: number; samples: Float32Array }>> {
  const out = new Map<string, { sampleRate: number; samples: Float32Array }>();
  const missing: string[] = [];
  for (const track of meta.tracks) {
    const cached = memoryAudio.get(track.id);
    if (cached) out.set(track.id, cached);
    else missing.push(track.id);
  }
  if (missing.length === 0) return out;
  const db = await openDb();
  if (!db) return out;
  try {
    const rows = await new Promise<StoredTrackAudio[]>((resolve, reject) => {
      const req = db.transaction(STORE_AUDIO).objectStore(STORE_AUDIO).index("projectId").getAll(meta.id);
      req.onsuccess = () => resolve((req.result as StoredTrackAudio[]) ?? []);
      req.onerror = () => reject(req.error ?? new Error("Could not read project audio."));
    });
    for (const row of rows) {
      const entry = { sampleRate: row.sampleRate, samples: int16ToFloat32(new Int16Array(row.pcm16)) };
      memoryAudio.set(row.id, entry);
      out.set(row.id, entry);
    }
  } catch (error) {
    reportStorageError("studio-read", error, "Project audio could not be loaded from browser storage.");
  } finally {
    db.close();
  }
  return out;
}

export async function deleteStudioTrackAudio(trackId: string): Promise<void> {
  memoryAudio.delete(trackId);
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction(STORE_AUDIO, "readwrite");
    const done = txDone(tx);
    void done.catch(() => undefined);
    tx.objectStore(STORE_AUDIO).delete(trackId);
    await done;
  } catch {
    // Non-fatal cleanup error.
  } finally {
    db.close();
  }
}

export async function deleteStudioProject(meta: StudioRecordingMeta): Promise<void> {
  memoryProjects.delete(meta.id);
  for (const t of meta.tracks) memoryAudio.delete(t.id);
  const db = await openDb();
  if (!db) return;
  try {
    const tx = db.transaction([STORE_PROJECTS, STORE_AUDIO], "readwrite");
    const done = txDone(tx);
    void done.catch(() => undefined);
    tx.objectStore(STORE_PROJECTS).delete(meta.id);
    const audioStore = tx.objectStore(STORE_AUDIO);
    for (const t of meta.tracks) audioStore.delete(t.id);
    await done;
  } catch (error) {
    reportStorageError("studio", error, "Could not delete the recording from browser storage.");
  } finally {
    db.close();
  }
}

/** Test-only helper to clear the in-memory studio cache between runs. */
export function resetStudioMemoryCacheForTests(): void {
  memoryProjects.clear();
  memoryAudio.clear();
}
