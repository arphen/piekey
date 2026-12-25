// What every store in the browser's database needs: opening it without ever hanging, waiting for a commit, and
// for sound, a cache that does not grow until the page is thrown out of memory.

/** Opens a database, or resolves to null where there is none, it is blocked, or it fails. */
export function openDatabase(name: string, version: number, upgrade: (db: IDBDatabase) => void): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) { db?.close(); return; }
      settled = true;
      resolve(db);
    };
    if (typeof indexedDB === "undefined") return finish(null);
    try {
      const request = indexedDB.open(name, version);
      request.onupgradeneeded = () => upgrade(request.result);
      request.onsuccess = () => {
        request.result.onversionchange = () => request.result.close();
        finish(request.result);
      };
      request.onerror = request.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

/** Create a store with an index, if the database does not have it yet. */
export function ensureStore(db: IDBDatabase, name: string, keyPath: string, index: { name: string; on: string }): void {
  if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath }).createIndex(index.name, index.on);
}

export function read<T>(request: IDBRequest, failed: string): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T);
    request.onerror = () => reject(request.error ?? new Error(failed));
  });
}

/** Resolves once the changes `work` made are committed. */
export async function commit(db: IDBDatabase, stores: string | string[], failed: string, work: (tx: IDBTransaction) => void): Promise<void> {
  const tx = db.transaction(stores, "readwrite");
  const done = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error(failed));
  });
  done.catch(() => undefined); // `work` can throw before the await below
  work(tx);
  await done;
}

/** Runs jobs on the same key one after another, in the order they were asked for. */
export function createQueue(): <T>(key: string, job: () => Promise<T>) => Promise<T> {
  const last = new Map<string, Promise<unknown>>();
  return (key, job) => {
    const run = (last.get(key) ?? Promise.resolve()).then(job, job);
    const settled = run.catch(() => undefined).then(() => { if (last.get(key) === settled) last.delete(key); });
    last.set(key, settled);
    return run;
  };
}

export interface Pcm { sampleRate: number; samples: Float32Array }

/**
 * Decoded sound kept at hand. What is stored safely can be read again, so beyond the budget the longest unused
 * of it is let go; what could not be stored exists only here and stays.
 */
export function createPcmCache(budgetBytes = 96 * 1024 * 1024) {
  const held = new Map<string, { pcm: Pcm; stored: boolean }>(); // in order of use
  const trim = () => {
    let bytes = 0;
    for (const { pcm } of held.values()) bytes += pcm.samples.byteLength;
    for (const [key, entry] of held) {
      if (bytes <= budgetBytes) return;
      if (!entry.stored) continue;
      held.delete(key);
      bytes -= entry.pcm.samples.byteLength;
    }
  };
  return {
    get(key: string): Pcm | undefined {
      const entry = held.get(key);
      if (!entry) return undefined;
      held.delete(key);
      held.set(key, entry);
      return entry.pcm;
    },
    set(key: string, pcm: Pcm, stored: boolean): void {
      held.delete(key);
      held.set(key, { pcm, stored });
      trim();
    },
    /** `pcm` has reached the database. (Something newer may have taken its place meanwhile.) */
    markStored(key: string, pcm: Pcm): void {
      const entry = held.get(key);
      if (entry?.pcm.samples !== pcm.samples) return;
      entry.stored = true;
      trim();
    },
    delete: (key: string) => held.delete(key),
    keys: () => [...held.keys()],
    clear: () => held.clear(),
  };
}

export const PCM16_BYTES = 2;

/** Float (-1..1) to signed 16-bit, for storage. */
export function float32ToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    out[i] = Math.round(clamped * (clamped < 0 ? 0x8000 : 0x7fff));
  }
  return out;
}

export function int16ToFloat32(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / (pcm[i] < 0 ? 0x8000 : 0x7fff);
  return out;
}
