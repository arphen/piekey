import { mod } from "../musicTheory";

// Searching for notes, by ear or on the neck: the cursor waits on each one and never moves on for
// a wrong note. Wrong notes are counted, not punished, and each note's time to be found is kept,
// so progress shows over weeks as fewer tries and quicker finds. There is no "went back"
// detection and a set is never re-run, so a mistake can never turn the card into memorising a
// sequence (docs/SESSION_CONTENT_PLAN.md §4.8, §4.9).
//
// Hearing: like the melody follower, a pitch counts once it holds for a few frames, and the same
// pitch only counts again after a fresh pick. A wrong note must hold a little longer (slides and
// fret noise pass by). A note just found keeps ringing: its octave and the harmonics above it
// are not wrong tries for the next one unless they are picked afresh.

const STABLE_FRAMES = 2;
const WRONG_FRAMES = 6;
const SILENT_FRAMES = 6;
const PICK_RATIO = 1.8;
const PICK_MIN_RMS = 0.004;
const LEVEL_WINDOW = 8;
const RING_MS = 900; // a found note's overtones may still be heard this long
const OVERTONES = [-12, 12, 19, 24];

export interface SearchState {
  index: number; // the note being searched for; = length when done
  found: (number | null)[]; // ms each note took to be found, from the previous find (or the first attack)
  tries: number[]; // wrong notes played while searching each note
  path: number[]; // every note confirmed, in order: the path taken
  wrong: number | null; // the last wrong note
  hint: number | null; // signed semitones from the last wrong note to the one searched for
  promptAt: number | null;
  startedAt: number | null;
  finishedAt: number | null;
  // listening
  run: number | null;
  runFrames: number;
  silent: number;
  fired: boolean;
  lastEvent: number | null;
  rearmed: boolean;
  levels: number[];
  loud: boolean;
  pendingWrong: boolean;
  ringing: { midi: number; until: number } | null;
  picked: boolean; // a string was struck since the last note counted, found or not
}

export function initSearch(n: number): SearchState {
  return {
    index: 0, found: Array(n).fill(null), tries: Array(n).fill(0), path: [], wrong: null, hint: null,
    promptAt: null, startedAt: null, finishedAt: null,
    run: null, runFrames: 0, silent: 0, fired: false, lastEvent: null, rearmed: false, levels: [], loud: false, pendingWrong: false, ringing: null, picked: false,
  };
}

/**
 * How far, and which way, the note searched for lies from the note played. With any octave
 * accepted, it is measured in the octave nearest the note played (−5…+6), so the hint always
 * points at the closest place to find it. Never a pitch name.
 */
export function distance(played: number, target: number, anyOctave: boolean): number {
  if (!anyOctave) return target - played;
  const d = mod(target - played);
  return d > 6 ? d - 12 : d;
}

export interface SearchOptions {
  accept(played: number, index: number): boolean; // is this the note searched for?
  anyOctave: boolean; // how the distance hint is measured
  stable?(index: number): number; // frames a pitch must hold to count (low strings may need more)
}

export function stepSearch(s: SearchState, targets: readonly number[], frame: { midi: number | null; rms: number; now: number }, opts: SearchOptions): SearchState {
  const p = frame.midi;
  const sameRun = p !== null && p === s.run;
  const floor = s.levels.length ? Math.min(...s.levels) : Infinity;
  const loud = frame.rms > PICK_MIN_RMS && frame.rms > floor * PICK_RATIO;
  const pick = loud && !s.loud;
  const runFrames = p === null ? 0 : sameRun && !pick ? s.runFrames + 1 : 1;
  const silent = p === null ? s.silent + 1 : 0;
  const next: SearchState = {
    ...s, run: p, runFrames, silent, levels: [...s.levels, frame.rms].slice(-LEVEL_WINDOW), loud,
    rearmed: s.rearmed || pick || silent >= SILENT_FRAMES,
    picked: s.picked || pick, // the strike comes a few frames before its pitch is stable enough to judge
    fired: sameRun && !pick ? s.fired : false,
    pendingWrong: sameRun ? s.pendingWrong : false,
  };
  const at = s.index;
  if (p === null || at >= targets.length || runFrames < (opts.stable?.(at) ?? STABLE_FRAMES)) return next;
  if (!next.fired && (p !== s.lastEvent || next.rearmed)) {
    const fresh = { ...next, fired: true, lastEvent: p, rearmed: false, picked: false, levels: [frame.rms] };
    const startedAt = s.startedAt ?? frame.now;
    const promptAt = s.promptAt ?? frame.now;
    if (opts.accept(p, at)) {
      const found = [...s.found];
      found[at] = Math.max(0, frame.now - promptAt);
      const index = at + 1;
      return { ...fresh, index, found, path: [...s.path, p], wrong: null, hint: null, pendingWrong: false, startedAt, promptAt: frame.now, finishedAt: index >= targets.length ? frame.now : null, ringing: { midi: p, until: frame.now + RING_MS } };
    }
    // the found note's octave or overtones, still ringing without a fresh pick, are not a try
    const ring = s.ringing;
    if (ring && !next.picked && frame.now < ring.until && OVERTONES.some((o) => p === ring.midi + o)) return { ...fresh, startedAt, promptAt };
    return { ...fresh, startedAt, promptAt, pendingWrong: true };
  }
  if (next.pendingWrong && runFrames >= WRONG_FRAMES) {
    const tries = [...s.tries];
    tries[at]++;
    return { ...next, tries, wrong: p, hint: distance(p, targets[at], opts.anyOctave), path: [...s.path, p], pendingWrong: false };
  }
  return next;
}

/** What a finished search adds up to. */
export function searchSummary(s: Pick<SearchState, "found" | "tries">): { notes: number; wrong: number; ms: number; clean: boolean } {
  const notes = s.found.filter((ms) => ms !== null).length;
  const wrong = s.tries.reduce((a, b) => a + b, 0);
  const ms = s.found.reduce<number>((a, b) => a + (b ?? 0), 0);
  // found with no more than one wrong try a note, on average: clean. Searching is never a failure.
  return { notes, wrong, ms, clean: notes > 0 && wrong <= notes };
}
