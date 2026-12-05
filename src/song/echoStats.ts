import { getStoredItem, setStoredItem } from "../storage";
import type { EarTier } from "./ear";

// Echo by ear, measured with intent: how often the call's first note is found first time (where
// the call starts within the key), and every interval by direction and size, so practice can aim
// at what is weak. Wrong notes and time to find each note are counted, never punished. The level
// adapts call by call: easy calls make the next one harder, struggling makes it easier. Portable
// practice state (sync/model.ts, sync/merge.ts, tunes/backup.ts).

export const ECHO_KEY = "guitar-echo-v1";

export interface EchoStats {
  v: 1;
  level: number; // 1..ECHO_LEVELS.length
  calls: number;
  notes: number; // notes found
  wrong: number; // wrong notes played while searching
  ms: number; // time spent finding notes
  first: [number, number]; // calls, first notes found first time
  intervals: Record<string, [number, number]>; // "+3", "-5": heard, found first time
}

/** The levels a call adapts through. It starts at one that is actually challenging, not two notes. */
export interface EchoLevel extends EarTier {
  span: number; // semitones of range above and below the middle of the position
  chord: boolean; // the key's chord sounds underneath
  outside: boolean; // one note may step outside the key (a chromatic approach)
}

export const ECHO_LEVELS: EchoLevel[] = [
  { n: 1, notes: 3, leap: 1, page: false, title: "Echo · three notes", span: 7, chord: true, outside: false },
  { n: 2, notes: 3, leap: 2, page: false, title: "Echo · three notes, wider", span: 9, chord: true, outside: false },
  { n: 3, notes: 4, leap: 2, page: false, title: "Echo · four notes", span: 9, chord: true, outside: false },
  { n: 4, notes: 4, leap: 3, page: false, title: "Echo · four notes, leaps", span: 12, chord: true, outside: false },
  { n: 5, notes: 5, leap: 3, page: false, title: "Echo · five notes", span: 12, chord: true, outside: false },
  { n: 6, notes: 5, leap: 4, page: false, title: "Echo · five notes, no chord", span: 14, chord: false, outside: false },
  { n: 7, notes: 6, leap: 4, page: false, title: "Echo · six notes", span: 14, chord: false, outside: true },
  { n: 8, notes: 6, leap: 5, page: false, title: "Echo · six notes, wide", span: 17, chord: false, outside: true },
];
export const START_LEVEL = 3;

const EMPTY: EchoStats = { v: 1, level: START_LEVEL, calls: 0, notes: 0, wrong: 0, ms: 0, first: [0, 0], intervals: {} };
const count = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
const pair = (x: unknown) => Array.isArray(x) && x.length === 2 && x.every(count) && (x[1] as number) <= (x[0] as number);

export function validEcho(value: unknown): value is EchoStats {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Partial<EchoStats>;
  return v.v === 1 && count(v.level) && v.level! >= 1 && v.level! <= ECHO_LEVELS.length && [v.calls, v.notes, v.wrong].every(count)
    && typeof v.ms === "number" && Number.isFinite(v.ms) && v.ms >= 0 && pair(v.first)
    && !!v.intervals && typeof v.intervals === "object" && !Array.isArray(v.intervals) && Object.keys(v.intervals).length <= 64
    && Object.entries(v.intervals).every(([k, p]) => /^[+-]?\d{1,2}$/.test(k) && pair(p));
}

export function loadEcho(): EchoStats {
  try {
    const value: unknown = JSON.parse(getStoredItem(ECHO_KEY) ?? "null");
    if (validEcho(value)) return value;
  } catch {
    // none yet
  }
  return { ...EMPTY, first: [0, 0], intervals: {} };
}

export function saveEcho(stats: EchoStats): void {
  try {
    setStoredItem(ECHO_KEY, JSON.stringify(stats));
  } catch {
    // storage reports its own failure
  }
}

export const intervalKey = (semitones: number) => {
  const d = Math.max(-12, Math.min(12, Math.round(semitones)));
  return d > 0 ? `+${d}` : String(d);
};

/**
 * One call found: its notes, the wrong tries while searching each, and the time each took. The
 * level moves up after a call found without a wrong note and quickly, down after a struggle.
 */
export function recordCall(stats: EchoStats, call: { targets: readonly number[]; tries: readonly number[]; found: readonly (number | null)[] }): EchoStats {
  const notes = call.found.filter((ms) => ms !== null).length;
  if (!notes) return stats;
  const wrong = call.tries.reduce((a, b) => a + b, 0);
  const ms = call.found.reduce<number>((a, b) => a + (b ?? 0), 0);
  const intervals = { ...stats.intervals };
  for (let k = 1; k < call.targets.length && call.found[k] !== null; k++) {
    const key = intervalKey(call.targets[k] - call.targets[k - 1]);
    const [n, hit] = intervals[key] ?? [0, 0];
    intervals[key] = [n + 1, hit + (call.tries[k] === 0 ? 1 : 0)];
  }
  const perNote = ms / notes / 1000;
  const level = wrong === 0 && perNote < 4 ? stats.level + 1 : wrong > notes * 1.5 || perNote > 10 ? stats.level - 1 : stats.level;
  return {
    v: 1,
    level: Math.max(1, Math.min(ECHO_LEVELS.length, level)),
    calls: stats.calls + 1,
    notes: stats.notes + notes,
    wrong: stats.wrong + wrong,
    ms: Math.round(stats.ms + ms),
    first: [stats.first[0] + 1, stats.first[1] + (call.tries[0] === 0 ? 1 : 0)],
    intervals,
  };
}

/** The interval that most needs work (heard often enough, found first time under half the time), if any. */
export function weakInterval(stats: EchoStats): number | null {
  const weak = Object.entries(stats.intervals)
    .filter(([key, [n, hit]]) => key !== "0" && n >= 4 && hit / n < 0.5)
    .sort((a, b) => a[1][1] / a[1][0] - b[1][1] / b[1][0]);
  return weak.length ? Number(weak[0][0]) : null;
}
