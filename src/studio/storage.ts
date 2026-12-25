// Durable IndexedDB storage for Studio recordings and per-track PCM audio.
// Lightweight metadata + waveform peaks live in `projects`; raw 16-bit PCM
// lives per track in `audio`, so browsing a large library stays instant while
// keeping recordings non-destructive for future multi-track mixing.

import { commit, createPcmCache, createQueue, ensureStore, float32ToInt16, int16ToFloat32, openDatabase, read, type Pcm } from "../platform/idb";
import { clearStorageError, reportStorageError } from "../storage";
import type { StudioRecordingMeta } from "./model";

const PROJECTS = "projects";
const AUDIO = "audio";
const FAILED = "Studio storage transaction failed.";

interface StoredTrackAudio {
  id: string;
  projectId: string;
  sampleRate: number;
  pcm16: ArrayBuffer;
}

// If IndexedDB fails or fills up, the player can still listen, trim, and download their
// recording before closing the tab.
const memoryProjects = new Map<string, StudioRecordingMeta>();
const audio = createPcmCache();
const inOrder = createQueue(); // by project: a save asked for before a delete must not finish after it
const deleted = new Set<string>();

const openDb = () => openDatabase("guitar-studio-v1", 1, (db) => {
  ensureStore(db, PROJECTS, "id", { name: "updatedAt", on: "updatedAt" });
  ensureStore(db, AUDIO, "id", { name: "projectId", on: "projectId" });
});

export async function listStudioProjects(): Promise<StudioRecordingMeta[]> {
  const byId = new Map<string, StudioRecordingMeta>();
  const db = await openDb();
  if (db) {
    try {
      const rows = await read<StudioRecordingMeta[]>(db.transaction(PROJECTS).objectStore(PROJECTS).getAll(), "Could not read studio recordings.");
      for (const r of rows) if (!deleted.has(r.id)) byId.set(r.id, r);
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

export function saveStudioProject(meta: StudioRecordingMeta): Promise<boolean> {
  if (deleted.has(meta.id)) return Promise.resolve(false);
  memoryProjects.set(meta.id, meta);
  return inOrder(meta.id, async () => {
    if (deleted.has(meta.id)) return false;
    const db = await openDb();
    if (!db) {
      reportStorageError("studio", new Error("IndexedDB unavailable"), "Studio recording is kept in this open tab only. Download it before closing.");
      return false;
    }
    try {
      await commit(db, PROJECTS, FAILED, (tx) => tx.objectStore(PROJECTS).put(meta));
      clearStorageError("studio");
      return true;
    } catch (error) {
      reportStorageError("studio", error, "A studio recording could not be saved to browser storage. Download it before closing this tab.");
      return false;
    } finally {
      db.close();
    }
  });
}

export function saveStudioTrackAudio(projectId: string, trackId: string, sampleRate: number, samples: Float32Array): Promise<boolean> {
  if (deleted.has(projectId)) return Promise.resolve(false);
  const pcm: Pcm = { sampleRate, samples };
  audio.set(trackId, pcm, false);
  return inOrder(projectId, async () => {
    if (deleted.has(projectId) || deleted.has(trackId)) return false;
    const db = await openDb();
    if (!db) {
      reportStorageError("studio", new Error("IndexedDB unavailable"), "Studio audio is kept in memory only. Download it before closing.");
      return false;
    }
    try {
      const row: StoredTrackAudio = { id: trackId, projectId, sampleRate, pcm16: float32ToInt16(samples).buffer as ArrayBuffer };
      await commit(db, AUDIO, FAILED, (tx) => tx.objectStore(AUDIO).put(row));
      audio.markStored(trackId, pcm);
      clearStorageError("studio");
      return true;
    } catch (error) {
      reportStorageError("studio", error, "Audio could not be written to browser storage (space may be full). Download the recording before closing.");
      return false;
    } finally {
      db.close();
    }
  });
}

export async function loadStudioProjectAudio(meta: StudioRecordingMeta): Promise<Map<string, Pcm>> {
  const out = new Map<string, Pcm>();
  for (const track of meta.tracks) {
    const cached = audio.get(track.id);
    if (cached) out.set(track.id, cached);
  }
  if (out.size === meta.tracks.length) return out;
  const db = await openDb();
  if (!db) return out;
  try {
    const rows = await read<StoredTrackAudio[]>(db.transaction(AUDIO).objectStore(AUDIO).index("projectId").getAll(meta.id), "Could not read project audio.");
    const wanted = new Set(meta.tracks.map((track) => track.id));
    for (const row of rows) {
      if (out.has(row.id) || !wanted.has(row.id)) continue;
      const entry = { sampleRate: row.sampleRate, samples: int16ToFloat32(new Int16Array(row.pcm16)) };
      audio.set(row.id, entry, true);
      out.set(row.id, entry);
    }
  } catch (error) {
    reportStorageError("studio-read", error, "Project audio could not be loaded from browser storage.");
  } finally {
    db.close();
  }
  return out;
}

export function deleteStudioTrackAudio(projectId: string, trackId: string): Promise<void> {
  deleted.add(trackId);
  audio.delete(trackId);
  return inOrder(projectId, async () => {
    const db = await openDb();
    if (!db) return;
    try {
      await commit(db, AUDIO, FAILED, (tx) => tx.objectStore(AUDIO).delete(trackId));
    } catch {
      // Non-fatal cleanup error.
    } finally {
      db.close();
    }
  });
}

export function deleteStudioProject(meta: StudioRecordingMeta): Promise<void> {
  deleted.add(meta.id);
  memoryProjects.delete(meta.id);
  for (const t of meta.tracks) audio.delete(t.id);
  return inOrder(meta.id, async () => {
    const db = await openDb();
    if (!db) return;
    try {
      await commit(db, [PROJECTS, AUDIO], FAILED, (tx) => {
        tx.objectStore(PROJECTS).delete(meta.id);
        for (const t of meta.tracks) tx.objectStore(AUDIO).delete(t.id);
      });
    } catch (error) {
      deleted.delete(meta.id); // still there, so it is shown again rather than lost sight of
      reportStorageError("studio", error, "Could not delete the recording from browser storage.");
    } finally {
      db.close();
    }
  });
}

/** Test-only helper to clear the in-memory studio cache between runs. */
export function resetStudioMemoryCacheForTests(): void {
  memoryProjects.clear();
  audio.clear();
  deleted.clear();
}
