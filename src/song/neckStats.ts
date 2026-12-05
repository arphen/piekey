import { getStoredItem, setStoredItem } from "../storage";

// Notes on a string, measured: for every fret of every string, how often it was found, how long
// that took and how many wrong notes came first. Slow frets come back more often. Portable
// practice state (sync/model.ts, sync/merge.ts, tunes/backup.ts).

export const NECK_KEY = "guitar-neck-v1";

export interface NeckStats {
  v: 1;
  frets: Record<string, [number, number, number]>; // "string:fret" → finds, total ms, wrong tries
}

const count = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;

export function validNeck(value: unknown): value is NeckStats {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Partial<NeckStats>;
  return v.v === 1 && !!v.frets && typeof v.frets === "object" && !Array.isArray(v.frets) && Object.keys(v.frets).length <= 256
    && Object.entries(v.frets).every(([k, t]) => /^[0-5]:\d{1,2}$/.test(k) && Array.isArray(t) && t.length === 3 && t.every(count));
}

export function loadNeck(): NeckStats {
  try {
    const value: unknown = JSON.parse(getStoredItem(NECK_KEY) ?? "null");
    if (validNeck(value)) return value;
  } catch {
    // none yet
  }
  return { v: 1, frets: {} };
}

export function saveNeck(stats: NeckStats): void {
  try {
    setStoredItem(NECK_KEY, JSON.stringify(stats));
  } catch {
    // storage reports its own failure
  }
}

export const fretKey = (string: number, fret: number) => `${string}:${fret}`;

/** A set of notes found on a string: each one's fret, the time it took and the wrong tries before it. */
export function recordSet(stats: NeckStats, finds: readonly { string: number; fret: number; ms: number | null; wrong: number }[]): NeckStats {
  const frets = { ...stats.frets };
  for (const f of finds) {
    if (f.ms === null) continue;
    const key = fretKey(f.string, f.fret);
    const [n, ms, wrong] = frets[key] ?? [0, 0, 0];
    frets[key] = [n + 1, ms + Math.round(f.ms), wrong + f.wrong];
  }
  return { v: 1, frets };
}

/** A string's frets from slowest to quickest to find (mean ms, wrong tries counting as two seconds each). */
export function slowFrets(stats: NeckStats, string: number): number[] {
  return Object.entries(stats.frets)
    .flatMap(([key, [n, ms, wrong]]) => {
      const [s, f] = key.split(":").map(Number);
      return s === string && n > 0 ? [{ fret: f, cost: (ms + wrong * 2000) / n }] : [];
    })
    .sort((a, b) => b.cost - a.cost)
    .map((x) => x.fret);
}
