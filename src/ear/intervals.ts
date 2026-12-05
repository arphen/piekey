import { noteName as spellNote, type Mastery, type Rng, needWeight } from "./theory";

/**
 * Pure didactic interval training model.
 * Starts with the perfect intervals (P4, P5, P8) both ascending and descending,
 * then layers thirds, steps, tritone, sixths, sevenths, and mixed harmonic dyads.
 */

export type IntervalId = "m2" | "M2" | "m3" | "M3" | "P4" | "TT" | "P5" | "m6" | "M6" | "m7" | "M7" | "P8";
export type IntervalFamily = "perfect" | "third" | "step" | "tritone" | "sixth" | "seventh";
export type IntervalDir = "both" | "up" | "down" | "harmonic";
export type PlayedDir = "up" | "down" | "harmonic";

export interface IntervalDef {
  id: IntervalId;
  semitones: number;
  short: string;
  name: string;
  family: IntervalFamily;
  ratio: string;
  feel: string;
  upHook: string;
  downHook: string;
  guitar: string;
}

export const INTERVAL_DEFS: Record<IntervalId, IntervalDef> = {
  m2: {
    id: "m2",
    semitones: 1,
    short: "b2",
    name: "Minor 2nd",
    family: "step",
    ratio: "16:15",
    feel: "Tight semitone pull",
    upHook: "Jaws",
    downHook: "Für Elise",
    guitar: "1 fret",
  },
  M2: {
    id: "M2",
    semitones: 2,
    short: "2nd",
    name: "Major 2nd",
    family: "step",
    ratio: "9:8",
    feel: "Clean whole step",
    upHook: "Happy Birthday",
    downHook: "Mary Had a Little Lamb",
    guitar: "2 frets",
  },
  m3: {
    id: "m3",
    semitones: 3,
    short: "b3",
    name: "Minor 3rd",
    family: "third",
    ratio: "6:5",
    feel: "Dark, bluesy",
    upHook: "Smoke on the Water",
    downHook: "Hey Jude",
    guitar: "3 frets",
  },
  M3: {
    id: "M3",
    semitones: 4,
    short: "3rd",
    name: "Major 3rd",
    family: "third",
    ratio: "5:4",
    feel: "Warm, bright",
    upHook: "When the Saints",
    downHook: "Beethoven's 5th",
    guitar: "4 frets",
  },
  P4: {
    id: "P4",
    semitones: 5,
    short: "4th",
    name: "Perfect 4th",
    family: "perfect",
    ratio: "4:3",
    feel: "Lifting, open question",
    upHook: "Here Comes the Bride",
    downHook: "Born Free",
    guitar: "Same fret, next string",
  },
  TT: {
    id: "TT",
    semitones: 6,
    short: "b5",
    name: "Tritone",
    family: "tritone",
    ratio: "√2",
    feel: "Restless electric bite",
    upHook: "The Simpsons",
    downHook: "YYZ · Black Sabbath",
    guitar: "Next string +1 fret",
  },
  P5: {
    id: "P5",
    semitones: 7,
    short: "5th",
    name: "Perfect 5th",
    family: "perfect",
    ratio: "3:2",
    feel: "Hollow, grounded power",
    upHook: "Star Wars",
    downHook: "Flintstones",
    guitar: "Power chord (+2 frets)",
  },
  m6: {
    id: "m6",
    semitones: 8,
    short: "b6",
    name: "Minor 6th",
    family: "sixth",
    ratio: "8:5",
    feel: "Aching, cinematic leap",
    upHook: "The Entertainer",
    downHook: "Love Story",
    guitar: "1 fret above 5th",
  },
  M6: {
    id: "M6",
    semitones: 9,
    short: "6th",
    name: "Major 6th",
    family: "sixth",
    ratio: "5:3",
    feel: "Soaring, nostalgic",
    upHook: "My Bonnie · NBC",
    downHook: "Nobody Knows",
    guitar: "2 frets above 5th",
  },
  m7: {
    id: "m7",
    semitones: 10,
    short: "b7",
    name: "Minor 7th",
    family: "seventh",
    ratio: "9:5",
    feel: "Bluesy stretch, shy of 8ve",
    upHook: "Star Trek · Somewhere",
    downHook: "Watermelon Man",
    guitar: "2 frets below octave",
  },
  M7: {
    id: "M7",
    semitones: 11,
    short: "7th",
    name: "Major 7th",
    family: "seventh",
    ratio: "15:8",
    feel: "Shimmering edge of 8ve",
    upHook: "Take On Me",
    downHook: "I Love You",
    guitar: "1 fret below octave",
  },
  P8: {
    id: "P8",
    semitones: 12,
    short: "8ve",
    name: "Octave",
    family: "perfect",
    ratio: "2:1",
    feel: "Same pitch, luminous mirror",
    upHook: "Over the Rainbow",
    downHook: "Willow Weep for Me",
    guitar: "Octave shape (+2, skip 1)",
  },
};

export const INTERVAL_ORDER: IntervalId[] = [
  "m2", "M2", "m3", "M3", "P4", "TT", "P5", "m6", "M6", "m7", "M7", "P8",
];

export interface IntervalStage {
  label: string;
  add: IntervalId[];
  /** true on the final mastery stage, which mixes harmonic dyads into "both" mode */
  mixedHarmonic?: boolean;
  note: string;
}

/**
 * Didactic 7-stage sequence:
 * 1. Perfect intervals (P4, P5, P8) up & down — establish the acoustic pillars first.
 * 2. Major & minor thirds — the colour of chords.
 * 3. Half & whole steps — melodic glue.
 * 4. Tritone — bisects P4 and P5.
 * 5. Sixths — inverted thirds.
 * 6. Sevenths — inverted seconds, heard against the octave.
 * 7. Full octave with harmonic dyads mixed in.
 */
export const INTERVAL_STAGES: IntervalStage[] = [
  { label: "Perfects", add: ["P4", "P5", "P8"], note: "The hollow acoustic pillars, up and down." },
  { label: "Thirds", add: ["m3", "M3"], note: "Minor vs major colour." },
  { label: "Steps", add: ["m2", "M2"], note: "Half-step pull vs whole-step walk." },
  { label: "Tritone", add: ["TT"], note: "Splits P4 and P5 right down the middle." },
  { label: "Sixths", add: ["m6", "M6"], note: "Wide leaps — inverted thirds." },
  { label: "Sevenths", add: ["m7", "M7"], note: "Just shy of the octave." },
  { label: "Harmonic", add: [], mixedHarmonic: true, note: "All twelve, melodic and stacked together." },
];

export function intervalVocab(stage: number): IntervalId[] {
  const clamped = Math.max(0, Math.min(INTERVAL_STAGES.length - 1, stage));
  const set = new Set(INTERVAL_STAGES.slice(0, clamped + 1).flatMap((s) => s.add));
  return INTERVAL_ORDER.filter((id) => set.has(id));
}

export function intervalMasteryKey(id: IntervalId, dir: PlayedDir): string {
  return `${id}:${dir}`;
}

/** Combined interval accuracy across directions, for display on tiles. */
export function intervalMasterySummary(id: IntervalId, mastery: Record<string, Mastery>): Mastery | null {
  const dirs: PlayedDir[] = ["up", "down", "harmonic"];
  let totalAttempts = 0;
  let weighted = 0;
  for (const d of dirs) {
    const m = mastery[intervalMasteryKey(id, d)];
    if (m && m.attempts > 0) {
      totalAttempts += m.attempts;
      weighted += m.score * m.attempts;
    }
  }
  // Legacy / bare key fallback
  const bare = mastery[id];
  if (bare && bare.attempts > 0) {
    totalAttempts += bare.attempts;
    weighted += bare.score * bare.attempts;
  }
  if (!totalAttempts) return null;
  return { score: weighted / totalAttempts, attempts: totalAttempts };
}

export const INTERVAL_STAGE_WINDOW = 10;

export function readyToAdvanceIntervals(
  recent: number[],
  vocab: IntervalId[],
  mastery: Record<string, Mastery>,
): boolean {
  if (recent.length < INTERVAL_STAGE_WINDOW) return false;
  const avg = recent.slice(-INTERVAL_STAGE_WINDOW).reduce((a, b) => a + b, 0) / INTERVAL_STAGE_WINDOW;
  if (avg < 0.85) return false;
  return vocab.every((id) => {
    const m = intervalMasterySummary(id, mastery);
    return (m?.attempts ?? 0) >= 3 && (m?.score ?? 0) >= 0.65;
  });
}

/** Comfortable, clear singing & laptop-speaker range (C3..E5). */
const RANGE_LO = 48; // C3
const RANGE_HI = 76; // E5

export interface GeneratedInterval {
  interval: IntervalId;
  dir: PlayedDir;
  rootMidi: number;
  targetMidi: number;
}

export interface GenIntervalOptions {
  stage: number;
  dirMode: IntervalDir;
  mastery: Record<string, Mastery>;
  prevRootMidi?: number;
  rng: Rng;
}

function pickWeighted<T>(items: T[], weights: number[], rng: Rng): T {
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < items.length; i++) {
    r -= weights[i];
    if (r <= 0) return items[i];
  }
  return items[items.length - 1];
}

export function generateInterval(o: GenIntervalOptions): GeneratedInterval {
  const vocab = intervalVocab(o.stage);
  const stageDef = INTERVAL_STAGES[Math.max(0, Math.min(INTERVAL_STAGES.length - 1, o.stage))];
  const dirs: PlayedDir[] =
    o.dirMode === "up"
      ? ["up"]
      : o.dirMode === "down"
        ? ["down"]
        : o.dirMode === "harmonic"
          ? ["harmonic"]
          : stageDef.mixedHarmonic
            ? ["up", "down", "harmonic"]
            : ["up", "down"];

  // Build candidate (interval, dir) pairs and bias toward weak / fresh ones
  const pairs: { interval: IntervalId; dir: PlayedDir }[] = [];
  const weights: number[] = [];
  for (const id of vocab) {
    for (const dir of dirs) {
      pairs.push({ interval: id, dir });
      const dirWeight = dir === "harmonic" && dirs.length === 3 ? 0.7 : 1;
      weights.push(needWeight(o.mastery[intervalMasteryKey(id, dir)]) * dirWeight);
    }
  }
  const picked = pickWeighted(pairs, weights, o.rng);
  const st = INTERVAL_DEFS[picked.interval].semitones;

  // Keep both pitches squarely inside [RANGE_LO, RANGE_HI]
  const lo = picked.dir === "down" ? RANGE_LO + st : RANGE_LO;
  const hi = picked.dir === "down" ? RANGE_HI : RANGE_HI - st;
  const span = Math.max(1, hi - lo + 1);
  let rootMidi = lo + Math.floor(o.rng() * span);
  // Avoid repeating the exact same anchor pitch back-to-back
  if (o.prevRootMidi !== undefined && span > 2 && rootMidi === o.prevRootMidi) {
    rootMidi = lo + ((rootMidi - lo + 1 + Math.floor(o.rng() * (span - 1))) % span);
  }
  const targetMidi = picked.dir === "down" ? rootMidi - st : rootMidi + st;
  return { interval: picked.interval, dir: picked.dir, rootMidi, targetMidi };
}

export function midiLabel(midi: number, keyPc = 0): string {
  const oct = Math.floor(midi / 12) - 1;
  return `${spellNote(midi % 12, keyPc)}${oct}`;
}

export function dirSymbol(dir: PlayedDir): string {
  return dir === "up" ? "↗" : dir === "down" ? "↘" : "‖";
}

export function hookFor(id: IntervalId, dir: PlayedDir): string {
  const d = INTERVAL_DEFS[id];
  return dir === "down" ? d.downHook : d.upHook;
}

/** Crisp, concrete listening cue for an interval mix-up. */
export function intervalContrastTip(actual: IntervalId, guess: IntervalId, dir: PlayedDir): string {
  const a = INTERVAL_DEFS[actual];
  const g = INTERVAL_DEFS[guess];
  const diff = a.semitones - g.semitones;
  if ((actual === "P4" && guess === "P5") || (actual === "P5" && guess === "P4")) {
    return dir === "down"
      ? "P5↓ resolves home like V→I; P4↓ hangs suspended."
      : "P4↑ lifts like a question; P5↑ sits wide and grounded.";
  }
  if ((actual === "m3" && guess === "M3") || (actual === "M3" && guess === "m3")) {
    return "M3 is bright and settled; m3 leans darker by a half step.";
  }
  if ((actual === "m2" && guess === "M2") || (actual === "M2" && guess === "m2")) {
    return "m2 rubs right against the root; M2 steps cleanly away.";
  }
  if (actual === "TT" || guess === "TT") {
    return "TT bites right between P4 and P5 — restless, never settled.";
  }
  if (Math.abs(diff) === 1) {
    return `${a.id} is 1 semitone ${diff > 0 ? "wider" : "narrower"} than ${g.id} — ${a.feel.toLowerCase()}.`;
  }
  return `${a.id} (${a.semitones} st) vs ${g.id} (${g.semitones} st) — ${hookFor(actual, dir)}.`;
}

/** Parse a confusion key like "P4:down>P5:down" (or legacy "P4>P5"). */
export function parseIntervalConfusion(key: string): { actual: IntervalId; guess: IntervalId; dir: PlayedDir } | null {
  const [lhs, rhs] = key.split(">");
  if (!lhs || !rhs) return null;
  const [aId, aDir] = lhs.split(":");
  const [gId] = rhs.split(":");
  if (!(aId in INTERVAL_DEFS) || !(gId in INTERVAL_DEFS)) return null;
  const dir: PlayedDir = aDir === "down" || aDir === "harmonic" ? aDir : "up";
  return { actual: aId as IntervalId, guess: gId as IntervalId, dir };
}
