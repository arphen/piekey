import { OPEN_MIDI } from "../core/scales";
import { mod } from "../musicTheory";
import { getStoredItem, setStoredItem } from "../storage";
import { loadCustomExercises, type CustomExercise } from "./customExercises";
import {
  loadFreePlay,
  logFreePlay,
  PATTERN_LABEL,
  type Division,
  type KeyGuess,
  type Pattern,
} from "./freeplay";
import { pretty } from "./harmony";
import { parseScaleId } from "./kin";
import { cagedShapes, type ShapeLetter } from "./scaleShapes";
import { TECHNIQUE_TRACKS, type SpiderPattern } from "./technique";

// Free play recognition, attribution, and automatic episode recording.
//
// As the player drifts between warm-ups, scales, technique drills, chord loops, custom exercises,
// and improvisation, this module identifies what is being played, maps it onto canonical tree/deck
// IDs, and seals each distinct chapter into a synced journal (`guitar-freeplay-log-v1`) without
// ever asking the player to stop, name a drill, or click "save".

export const FREE_LOG_KEY = "guitar-freeplay-log-v1";
export const MAX_FREE_EPISODES = 300;

export type FreeKind = "scale" | "technique" | "chords" | "custom" | "melody";
/** Note counts across four neck zones: open/low (0–3), lower-mid (4–7), upper-mid (8–11), high (12+). */
export type NeckZones = [number, number, number, number];

export interface FreeClassification {
  signature: string; // stable grouping key for episode segmentation
  kind: FreeKind;
  label: string;
  shortLabel: string;
  cardId: string | null; // canonical card/tree id when attributable
  key: string | null; // scale id ("A-naturalMinor")
  pattern: Pattern | null;
  shape: ShapeLetter | null;
  chords?: string[];
  confidence: number; // 0..1
}

export interface FreeEpisode {
  uid: string;
  day: string; // YYYY-MM-DD
  at: number; // epoch ms
  secs: number;
  notes: number;
  kind: FreeKind;
  label: string;
  cardId: string | null;
  key: string | null;
  pattern: Pattern | null;
  shape: ShapeLetter | null;
  windowP: number | null;
  bpm: number;
  division: Division;
  inKey: number | null;
  onGrid: number | null;
  spreadMs: number | null;
  alignmentMs: number | null;
  chords?: string[];
  zones: NeckZones;
}

export interface FreeSessionBook {
  v: 1;
  episodes: FreeEpisode[];
}

export const EMPTY_FREE_BOOK: FreeSessionBook = { v: 1, episodes: [] };

const SPIDER_SHAPES: Record<SpiderPattern, readonly number[]> = {
  "1234": [0, 1, 2, 3],
  "4321": [3, 2, 1, 0],
  "1324": [0, 2, 1, 3],
  "1423": [0, 3, 1, 2],
};

const SPIDER_META = new Map(TECHNIQUE_TRACKS.map((t) => [t.id, t]));

/** Bucket a fret number into one of the four neck zones (0–3, 4–7, 8–11, 12+). */
export function fretZoneIndex(fret: number): 0 | 1 | 2 | 3 {
  if (fret <= 3) return 0;
  if (fret <= 7) return 1;
  if (fret <= 11) return 2;
  return 3;
}

/** Detect chromatic 4-finger spider permutations across adjacent strings. */
export function detectSpider(midis: readonly number[]): { pattern: SpiderPattern; confidence: number } | null {
  if (midis.length < 8) return null;
  const tail = midis.slice(-24);
  let best: { pattern: SpiderPattern; score: number } | null = null;
  for (const [pat, shape] of Object.entries(SPIDER_SHAPES) as [SpiderPattern, readonly number[]][]) {
    // Try all 4 alignments mod 4 so we catch mid-stream playing
    for (let offset = 0; offset < 4; offset++) {
      let groups = 0;
      let matched = 0;
      let stringSteps = 0;
      let prevMin: number | null = null;
      for (let i = offset; i + 4 <= tail.length; i += 4) {
        const g = tail.slice(i, i + 4);
        const lo = Math.min(...g);
        const norm = g.map((m) => m - lo);
        groups++;
        if (norm[0] === shape[0] && norm[1] === shape[1] && norm[2] === shape[2] && norm[3] === shape[3]) {
          matched++;
          if (prevMin !== null) {
            const jump = Math.abs(lo - prevMin);
            if (jump === 4 || jump === 5) stringSteps++;
          }
          prevMin = lo;
        } else {
          prevMin = null;
        }
      }
      if (groups >= 2 && matched >= 2 && matched / groups >= 0.65 && stringSteps >= 1) {
        const score = (matched / groups) * 0.7 + Math.min(1, stringSteps / Math.max(1, matched - 1)) * 0.3;
        if (!best || score > best.score) best = { pattern: pat, score };
      }
    }
  }
  return best ? { pattern: best.pattern, confidence: Math.min(1, best.score) } : null;
}

/** Detect alternating string-skipping / wide-interval mechanics (strict so scales never false-trigger). */
export function detectStringSkipping(midis: readonly number[]): { id: "tech:skip:octave" | "tech:skip:adjacent"; confidence: number } | null {
  if (midis.length < 12) return null;
  const tail = midis.slice(-18);
  const diffs: number[] = [];
  for (let i = 1; i < tail.length; i++) {
    const d = tail[i] - tail[i - 1];
    if (d !== 0) diffs.push(d);
  }
  if (diffs.length < 10) return null;
  let alternations = 0;
  let wide = 0;
  const abs = diffs.map((d) => Math.abs(d)).sort((a, b) => a - b);
  const medianJump = abs[abs.length >> 1];
  for (let i = 0; i < diffs.length; i++) {
    if (Math.abs(diffs[i]) >= 7) wide++;
    if (i > 0 && Math.sign(diffs[i]) !== Math.sign(diffs[i - 1])) alternations++;
  }
  const altShare = alternations / Math.max(1, diffs.length - 1);
  const wideShare = wide / diffs.length;
  if (altShare >= 0.72 && wideShare >= 0.7 && medianJump >= 8) {
    const id = medianJump >= 10 ? "tech:skip:octave" : "tech:skip:adjacent";
    return { id, confidence: Math.min(1, 0.55 * altShare + 0.45 * wideShare) };
  }
  return null;
}

/**
 * Detect genuine recurring chromatic chord-tone enclosures (approach a half-step below + step above
 * into a target, or reverse). Strictly requires non-stepwise motion and repeated surround motifs so
 * harmonic minor's augmented second or ordinary scale turnarounds/slips never false-trigger.
 */
export function detectEnclosures(midis: readonly number[], scalePcs?: readonly number[]): number | null {
  if (midis.length < 12) return null;
  const tail = midis.slice(-24);
  let hits = 0;
  let chromaticApproaches = 0;
  let stepwise = 0;
  let totalSteps = 0;
  for (let i = 1; i < tail.length; i++) {
    const ad = Math.abs(tail[i] - tail[i - 1]);
    if (ad > 0) {
      totalSteps++;
      if (ad <= 2) stepwise++;
    }
  }
  // Mostly stepwise motion is a scale/melody, not an enclosure drill
  if (totalSteps > 0 && stepwise / totalSteps >= 0.6) return null;

  for (let i = 0; i + 2 < tail.length; i++) {
    const a = tail[i];
    const b = tail[i + 1];
    const target = tail[i + 2];
    const d1 = b - a;
    const d2 = target - b;
    // Exact 3-note jazz enclosure into `target`:
    //   1) half-step below, step above, target: a = target - 1, b = target + (1|2) -> d1 = +2|+3, d2 = -1|-2
    //   2) step above, half-step below, target: a = target + (1|2), b = target - 1 -> d1 = -2|-3, d2 = +1
    const belowAbove = target - a === 1 && (b - target === 1 || b - target === 2) && (d1 === 2 || d1 === 3) && (d2 === -1 || d2 === -2);
    const aboveBelow = (a - target === 1 || a - target === 2) && target - b === 1 && (d1 === -2 || d1 === -3) && d2 === 1;
    if (belowAbove || aboveBelow) {
      hits++;
      if (scalePcs && (!scalePcs.includes(mod(a)) || !scalePcs.includes(mod(b))) && scalePcs.includes(mod(target))) {
        chromaticApproaches++;
      }
      i += 2;
    }
  }
  // When a scale is known, require at least 2 chromatic (out-of-scale) approaches into scale tones
  if (scalePcs && chromaticApproaches < 2) return null;
  return hits >= 3 ? Math.min(0.95, 0.5 + hits * 0.14) : null;
}

/** Match the tail of played MIDI notes against the user's saved custom exercises. */
export function matchCustomExercise(midis: readonly number[], exercises: readonly CustomExercise[]): CustomExercise | null {
  if (midis.length < 6 || !exercises.length) return null;
  let best: { ex: CustomExercise; score: number } | null = null;
  for (const ex of exercises) {
    const target = ex.notes.map((n) => n.midi).filter((m): m is number => m !== null);
    if (target.length < 5) continue;
    const len = Math.min(target.length, midis.length, 16);
    if (len < 5) continue;
    const recent = midis.slice(-len);
    // The last notes can be any stretch of it, also running from its end into its start again. A short stretch
    // from the middle could be anything, so that takes a few notes more than the opening does.
    const starts = len >= Math.min(8, target.length) ? target.length : 1;
    for (let from = 0; from < starts; from++) {
      const ref = (i: number) => target[(from + i) % target.length];
      // Compare melodic intervals (transposition-tolerant or exact pitch)
      let exact = 0;
      let intervalMatch = 0;
      for (let i = 0; i < len; i++) {
        if (mod(recent[i]) === mod(ref(i))) exact++;
        if (i > 0 && recent[i] - recent[i - 1] === ref(i) - ref(i - 1)) intervalMatch++;
      }
      const exactShare = exact / len;
      const ivShare = intervalMatch / Math.max(1, len - 1);
      if (exactShare >= 0.8 && ivShare >= 0.78) {
        const score = exactShare * 0.6 + ivShare * 0.4;
        if (!best || score > best.score) best = { ex, score };
      }
    }
  }
  return best?.ex ?? null;
}

/** Match the active fret window to the nearest CAGED shape for a scale. */
export function inferCagedShape(scale: KeyGuess["scale"], windowP: number | null): ShapeLetter | null {
  if (windowP === null) return null;
  const shapes = cagedShapes(scale);
  let best: { letter: ShapeLetter; dist: number } | null = null;
  for (const s of shapes) {
    if (s.p === null) continue;
    const d = Math.min(Math.abs(s.p - windowP), Math.abs(s.p + 12 - windowP), Math.abs(s.p - 12 - windowP));
    if (d <= 2 && (!best || d < best.dist)) best = { letter: s.id as ShapeLetter, dist: d };
  }
  return best?.letter ?? null;
}

/** Build the canonical tree/shared-skill card ID for a scale + pattern (+ optional rhythm). */
export function canonicalScaleCardId(scaleId: string, pattern: Pattern, division: Division): string | null {
  if (pattern === "melody") return null;
  if (pattern === "run" && division === 3) return `scale:${scaleId}:run:triplets`;
  if (pattern === "run" && division === 4) return `scale:${scaleId}:run:sixteenths`;
  return `scale:${scaleId}:${pattern}`;
}

export interface ClassifyInput {
  midis: readonly number[];
  key: KeyGuess | null;
  pattern: Pattern | null;
  inKey: number | null;
  division: Division;
  windowP: number | null;
  fretSpan?: number; // maxFret - minFret in recent window
  chordLoop: readonly string[] | null;
  recentChordMs?: number; // ms since last confirmed chord loop update
  customExercises?: readonly CustomExercise[];
}

/** Identify what the player is practicing right now and attribute it to a canonical exercise/node. */
export function classifyFreePlay(input: ClassifyInput): FreeClassification | null {
  const { midis, key, pattern, inKey, division, windowP, chordLoop, recentChordMs = Infinity, customExercises } = input;

  // 1. Active chord progression loop (strumming chords recently)
  if (chordLoop && chordLoop.length >= 2 && recentChordMs < 8000) {
    const clean = chordLoop.map(pretty);
    const sig = `chords:${chordLoop.join("-")}`;
    return {
      signature: sig,
      kind: "chords",
      label: clean.join(" · "),
      shortLabel: clean.slice(0, 3).join(" · "),
      cardId: null,
      key: key?.scale.id ?? null,
      pattern: null,
      shape: null,
      chords: [...chordLoop],
      confidence: 0.9,
    };
  }

  // 2. Chromatic spider foundations (detected before key because spiders are chromatic)
  const spider = detectSpider(midis);
  if (spider) {
    const id = `tech:spider:${spider.pattern}`;
    const meta = SPIDER_META.get(id);
    return {
      signature: id,
      kind: "technique",
      label: meta?.title ?? `Spider · ${spider.pattern.split("").join("-")}`,
      shortLabel: meta?.short ?? `Spider ${spider.pattern}`,
      cardId: id,
      key: null,
      pattern: null,
      shape: null,
      confidence: spider.confidence,
    };
  }

  // 3. Saved custom exercises
  if (customExercises?.length) {
    const custom = matchCustomExercise(midis, customExercises);
    if (custom) {
      return {
        signature: custom.id,
        kind: "custom",
        label: custom.title,
        shortLabel: custom.title,
        cardId: custom.id,
        key: key?.scale.id ?? null,
        pattern: null,
        shape: (custom.shape as ShapeLetter | undefined) ?? null,
        confidence: 0.88,
      };
    }
  }

  // 4. String skipping mechanics (only when not clearly running a scale pattern)
  const skip = detectStringSkipping(midis);
  if (skip && (!pattern || pattern === "melody")) {
    const meta = SPIDER_META.get(skip.id);
    return {
      signature: skip.id,
      kind: "technique",
      label: meta?.title ?? "String skipping",
      shortLabel: meta?.short ?? "String skipping",
      cardId: skip.id,
      key: key?.scale.id ?? null,
      pattern: null,
      shape: null,
      confidence: skip.confidence,
    };
  }

  // 5. Scale & melodic pattern drills (run, thirds, triads, 7ths) — diagonal climbs across neck
  // positions stay attributed to the scale rather than hijacking into "Position shifting".
  if (key && pattern && pattern !== "melody") {
    const shape = inferCagedShape(key.scale, windowP);
    const cardId = canonicalScaleCardId(key.scale.id, pattern, division);
    const baseLabel = `${key.scale.name} · ${PATTERN_LABEL[pattern]}`;
    const label = shape ? `${baseLabel} · ${shape} shape` : baseLabel;
    return {
      signature: `scale:${key.scale.id}:${pattern}`,
      kind: "scale",
      label,
      shortLabel: `${key.scale.name} · ${PATTERN_LABEL[pattern]}`,
      cardId,
      key: key.scale.id,
      pattern,
      shape,
      confidence: Math.min(1, Math.max(0.5, key.fit)),
    };
  }

  // 6. Genuine chromatic chord-tone enclosures (never triggered on diatonic/harmonic minor scales)
  const enc = key && (inKey ?? 1) < 0.78 ? detectEnclosures(midis, key.scale.pcs) : null;
  if (enc && key) {
    const meta = SPIDER_META.get("tech:enclose:core");
    return {
      signature: `tech:enclose:${key.scale.id}`,
      kind: "technique",
      label: `${key.scale.name} · enclosures`,
      shortLabel: meta?.short ?? "Enclosures",
      cardId: "tech:enclose:core",
      key: key.scale.id,
      pattern: "melody",
      shape: inferCagedShape(key.scale, windowP),
      confidence: enc,
    };
  }

  // 7. Free melodic / improvisational playing in a recognized key
  if (key) {
    const shape = inferCagedShape(key.scale, windowP);
    return {
      signature: `melody:${key.scale.id}`,
      kind: "melody",
      label: shape ? `${key.scale.name} · ${shape} shape` : `${key.scale.name} · free flow`,
      shortLabel: key.scale.name,
      cardId: null,
      key: key.scale.id,
      pattern: "melody",
      shape,
      confidence: Math.min(1, Math.max(0.45, key.fit)),
    };
  }

  return null;
}

// ---------- calm display stabilizer (inertia against mistakes & brief blips) ----------

export interface DisplayStabilizer {
  step(args: {
    now: number;
    rawKey: KeyGuess | null;
    rawPattern: Pattern | null;
    rawClass: FreeClassification | null;
    midi: number;
  }): { key: KeyGuess | null; pattern: Pattern | null; classification: FreeClassification | null };
}

const DISPLAY_SWITCH_NOTES = 8; // require 8 consecutive agreeing notes before changing the displayed key/exercise
const DISPLAY_COOLDOWN_MS = 2600; // never strobe the headline faster than this during active play
const FRESH_PAUSE_MS = 6500; // after a real rest, allow a quicker fresh lock

/**
 * Keeps the room's displayed Key and Exercise calm and grounded when the player slips or pauses.
 * A stray wrong note or turnaround never causes frantic label flashing.
 */
export function createDisplayStabilizer(): DisplayStabilizer {
  let key: KeyGuess | null = null;
  let pattern: Pattern | null = null;
  let classification: FreeClassification | null = null;
  let lastNoteAt = -Infinity;
  let lastKeyChangeAt = -Infinity;
  let lastClassChangeAt = -Infinity;

  let candKeyId: string | null = null;
  let candKeyCount = 0;
  let candSig: string | null = null;
  let candSigCount = 0;

  return {
    step({ now, rawKey, rawPattern, rawClass, midi }) {
      const afterPause = now - lastNoteAt > FRESH_PAUSE_MS;
      lastNoteAt = now;

      // 1. Stabilize Key
      if (rawKey) {
        if (!key) {
          key = rawKey;
          lastKeyChangeAt = now;
        } else if (rawKey.scale.id === key.scale.id) {
          key = rawKey;
          candKeyId = null;
          candKeyCount = 0;
        } else {
          // If the current note is inside the locked key, don't let noise pull us away
          const noteFitsCurrent = key.scale.pcs.includes(mod(midi));
          const sameTonicVariant = rawKey.tonic === key.tonic && rawKey.mode === key.mode;
          const need = afterPause ? 4 : sameTonicVariant ? 5 : DISPLAY_SWITCH_NOTES;
          const clearlyBetter = afterPause || sameTonicVariant || rawKey.fit >= key.fit + 0.05;
          if (clearlyBetter && (!noteFitsCurrent || sameTonicVariant || afterPause)) {
            if (candKeyId === rawKey.scale.id) candKeyCount++;
            else {
              candKeyId = rawKey.scale.id;
              candKeyCount = 1;
            }
            if (candKeyCount >= need && (afterPause || now - lastKeyChangeAt >= DISPLAY_COOLDOWN_MS)) {
              key = rawKey;
              lastKeyChangeAt = now;
              candKeyId = null;
              candKeyCount = 0;
            }
          }
        }
      }

      // 2. Stabilize Classification & Pattern
      if (rawClass) {
        if (!classification) {
          classification = rawClass;
          pattern = rawPattern;
          lastClassChangeAt = now;
        } else if (rawClass.signature === classification.signature) {
          // Quietly refine shape/cardId in-place without flashing
          classification = rawClass;
          if (rawPattern) pattern = rawPattern;
          candSig = null;
          candSigCount = 0;
        } else {
          // Upgrading generic melody -> concrete scale in the SAME key happens smoothly (4 notes);
          // switching away from an active scale (e.g. due to a mistake) takes 8 consistent notes!
          const upgradingSameKey =
            classification.kind === "melody" && rawClass.kind === "scale" && rawClass.key === classification.key;
          const need = afterPause ? 4 : upgradingSameKey ? 4 : DISPLAY_SWITCH_NOTES;
          if (candSig === rawClass.signature) candSigCount++;
          else {
            candSig = rawClass.signature;
            candSigCount = 1;
          }
          if (candSigCount >= need && (afterPause || upgradingSameKey || now - lastClassChangeAt >= DISPLAY_COOLDOWN_MS)) {
            classification = rawClass;
            pattern = rawPattern ?? rawClass.pattern;
            lastClassChangeAt = now;
            candSig = null;
            candSigCount = 0;
          }
        }
      }

      return { key, pattern, classification };
    },
  };
}

// ---------- episode segmentation & accumulation ----------

const SWITCH_HOLD_NOTES = 6; // require N notes of a new classification before switching episodes
const MIN_SEAL_SECS = 8;
const MIN_SEAL_NOTES = 12;
const IDLE_SEAL_MS = 16000;

interface ActiveAccumulator {
  uid: string;
  day: string;
  at: number;
  classification: FreeClassification;
  secs: number;
  notes: number;
  bestBpm: number;
  bestDivision: Division;
  ownBpms: number[];
  inKeySum: number;
  inKeyN: number;
  onGridSum: number;
  onGridN: number;
  spreads: number[];
  alignments: number[];
  windows: number[];
  zones: NeckZones;
  lastNoteAt: number;
}

const median = (xs: readonly number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1];
};

function newEpisodeUid(at: number): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return `fp-${at.toString(36)}-${rand}`;
}

function finalizeEpisode(acc: ActiveAccumulator): FreeEpisode {
  const ownBpm = median(acc.ownBpms);
  const bpm = acc.bestBpm > 0 ? acc.bestBpm : ownBpm ? Math.round(ownBpm) : 0;
  const win = median(acc.windows);
  const spread = median(acc.spreads);
  const align = acc.alignments.length
    ? Math.round(acc.alignments.reduce((a, b) => a + b, 0) / acc.alignments.length)
    : null;
  return {
    uid: acc.uid,
    day: acc.day,
    at: acc.at,
    secs: Math.max(1, Math.round(acc.secs)),
    notes: acc.notes,
    kind: acc.classification.kind,
    label: acc.classification.label,
    cardId: acc.classification.cardId,
    key: acc.classification.key,
    pattern: acc.classification.pattern,
    shape: acc.classification.shape,
    windowP: win !== null ? Math.round(win) : null,
    bpm,
    division: acc.bestDivision,
    inKey: acc.inKeyN ? Number((acc.inKeySum / acc.inKeyN).toFixed(3)) : null,
    onGrid: acc.onGridN ? Number((acc.onGridSum / acc.onGridN).toFixed(3)) : null,
    spreadMs: spread !== null ? Math.round(spread) : null,
    alignmentMs: align,
    ...(acc.classification.chords ? { chords: [...acc.classification.chords] } : {}),
    zones: [...acc.zones] as NeckZones,
  };
}

export interface EpisodeTrackerApi {
  onNote(args: {
    now: number;
    day: string;
    classification: FreeClassification | null;
    fret: number | null;
    windowP: number | null;
    inKey?: boolean;
    ownBpm?: number | null;
  }): FreeEpisode | null;
  onTick(dtSec: number, now: number, playing: boolean): FreeEpisode | null;
  onReading(args: {
    bpm: number;
    division: Division;
    onGrid: number | null;
    spreadMs: number | null;
    alignmentMs: number | null;
    inKey: number;
    locked: boolean;
  }): void;
  current(): FreeEpisode | null;
  committed(): readonly FreeEpisode[];
  flush(): FreeEpisode | null;
}

/**
 * Tracks flowing free-play episodes: automatically seals a chapter when the player changes
 * exercises or rests, and exposes the live chapter alongside all chapters banked this visit.
 */
export function createEpisodeTracker(onSeal?: (episode: FreeEpisode) => void): EpisodeTrackerApi {
  let active: ActiveAccumulator | null = null;
  let pendingSig: string | null = null;
  let pendingCount = 0;
  const sealed: FreeEpisode[] = [];

  const sealActive = (): FreeEpisode | null => {
    if (!active) return null;
    const acc = active;
    active = null;
    if (acc.secs < MIN_SEAL_SECS && acc.notes < MIN_SEAL_NOTES) return null;
    const ep = finalizeEpisode(acc);
    sealed.push(ep);
    onSeal?.(ep);
    return ep;
  };

  const startActive = (cls: FreeClassification, day: string, now: number): ActiveAccumulator => ({
    uid: newEpisodeUid(Date.now()),
    day,
    at: Date.now(),
    classification: cls,
    secs: 0,
    notes: 0,
    bestBpm: 0,
    bestDivision: 2,
    ownBpms: [],
    inKeySum: 0,
    inKeyN: 0,
    onGridSum: 0,
    onGridN: 0,
    spreads: [],
    alignments: [],
    windows: [],
    zones: [0, 0, 0, 0],
    lastNoteAt: now,
  });

  return {
    onNote({ now, day, classification, fret, windowP, inKey, ownBpm }) {
      let newlySealed: FreeEpisode | null = null;
      if (active && now - active.lastNoteAt > IDLE_SEAL_MS) {
        newlySealed = sealActive();
      }
      if (classification) {
        if (!active) {
          active = startActive(classification, day, now);
          pendingSig = null;
          pendingCount = 0;
        } else if (classification.signature === active.classification.signature) {
          // Refine label/shape/cardId if confidence grew
          if (classification.confidence >= active.classification.confidence || (classification.shape && !active.classification.shape)) {
            active.classification = classification;
          }
          pendingSig = null;
          pendingCount = 0;
        } else {
          // Switching from generic melody to a concrete scale/technique happens faster (3 notes)
          const need = active.classification.kind === "melody" && classification.kind !== "melody" ? 3 : SWITCH_HOLD_NOTES;
          if (pendingSig === classification.signature) pendingCount++;
          else {
            pendingSig = classification.signature;
            pendingCount = 1;
          }
          if (pendingCount >= need) {
            if (active.classification.kind === "melody" && active.secs < 15 && classification.key === active.classification.key) {
              // Upgrade early melody detection in-place rather than splitting noise
              active.classification = classification;
            } else {
              newlySealed = sealActive() ?? newlySealed;
              active = startActive(classification, day, now);
              // Credit the transition notes that confirmed the switch to the new chapter
              active.notes = Math.max(0, pendingCount - 1);
            }
            pendingSig = null;
            pendingCount = 0;
          }
        }
      }
      if (active) {
        active.notes++;
        active.lastNoteAt = now;
        if (fret !== null && fret >= 0) active.zones[fretZoneIndex(fret)]++;
        if (windowP !== null) active.windows.push(windowP);
        if (inKey !== undefined) {
          active.inKeySum += inKey ? 1 : 0;
          active.inKeyN++;
        }
        if (ownBpm && ownBpm >= 36 && ownBpm <= 220) {
          active.ownBpms.push(ownBpm);
          if (active.ownBpms.length > 48) active.ownBpms.shift();
        }
      }
      return newlySealed;
    },

    onTick(dtSec, now, playing) {
      if (!active) return null;
      if (playing) active.secs += dtSec;
      if (!playing && now - active.lastNoteAt > IDLE_SEAL_MS) return sealActive();
      return null;
    },

    onReading({ bpm, division, onGrid, spreadMs, alignmentMs, inKey, locked }) {
      if (!active) return;
      if (onGrid !== null) {
        active.onGridSum += onGrid;
        active.onGridN++;
      }
      if (spreadMs !== null && Number.isFinite(spreadMs)) active.spreads.push(spreadMs);
      if (alignmentMs !== null && Number.isFinite(alignmentMs)) active.alignments.push(alignmentMs);
      if (Number.isFinite(inKey)) {
        active.inKeySum += inKey;
        active.inKeyN++;
      }
      if (locked && bpm * division > active.bestBpm * active.bestDivision) {
        active.bestBpm = bpm;
        active.bestDivision = division;
        // Also upgrade rhythm branch cardId if running triplets/16ths cleanly
        if (active.classification.kind === "scale" && active.classification.key && active.classification.pattern === "run") {
          const id = canonicalScaleCardId(active.classification.key, "run", division);
          if (id) active.classification = { ...active.classification, cardId: id };
        }
      }
    },

    current() {
      return active ? finalizeEpisode(active) : null;
    },

    committed() {
      return sealed;
    },

    flush() {
      return sealActive();
    },
  };
}

// ---------- persistence & sync validation ----------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const VALID_KINDS = new Set<string>(["scale", "technique", "chords", "custom", "melody"]);
const VALID_PATTERNS = new Set<string>(["run", "thirds", "triads", "sevenths", "melody"]);
const VALID_SHAPES = new Set<string>(["C", "A", "G", "E", "D"]);

export function validFreeEpisode(v: unknown): v is FreeEpisode {
  if (!isRecord(v)) return false;
  if (typeof v.uid !== "string" || !v.uid || v.uid.length > 64) return false;
  if (typeof v.day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.day)) return false;
  if (!finite(v.at) || v.at < 0 || !finite(v.secs) || v.secs < 0 || !finite(v.notes) || v.notes < 0) return false;
  if (typeof v.kind !== "string" || !VALID_KINDS.has(v.kind)) return false;
  if (typeof v.label !== "string" || !v.label || v.label.length > 160) return false;
  if (v.cardId !== null && (typeof v.cardId !== "string" || v.cardId.length > 160)) return false;
  if (v.key !== null && (typeof v.key !== "string" || v.key.length > 64)) return false;
  if (v.pattern !== null && (typeof v.pattern !== "string" || !VALID_PATTERNS.has(v.pattern))) return false;
  if (v.shape !== null && (typeof v.shape !== "string" || !VALID_SHAPES.has(v.shape))) return false;
  if (v.windowP !== null && (!finite(v.windowP) || v.windowP < 0 || v.windowP > 24)) return false;
  if (!finite(v.bpm) || v.bpm < 0 || v.bpm > 300) return false;
  if (v.division !== 1 && v.division !== 2 && v.division !== 3 && v.division !== 4) return false;
  if (v.inKey !== null && (!finite(v.inKey) || v.inKey < 0 || v.inKey > 1)) return false;
  if (v.onGrid !== null && (!finite(v.onGrid) || v.onGrid < 0 || v.onGrid > 1)) return false;
  if (v.spreadMs !== null && (!finite(v.spreadMs) || v.spreadMs < 0 || v.spreadMs > 2000)) return false;
  if (v.alignmentMs !== null && (!finite(v.alignmentMs) || Math.abs(v.alignmentMs) > 2000)) return false;
  if (v.chords !== undefined && (!Array.isArray(v.chords) || v.chords.length > 16 || !v.chords.every((c) => typeof c === "string" && c.length <= 24))) return false;
  if (!Array.isArray(v.zones) || v.zones.length !== 4 || !v.zones.every((n) => finite(n) && n >= 0)) return false;
  return true;
}

export function validFreeSessionBook(v: unknown): v is FreeSessionBook {
  return isRecord(v) && v.v === 1 && Array.isArray(v.episodes) && v.episodes.length <= MAX_FREE_EPISODES && v.episodes.every(validFreeEpisode);
}

export function loadFreeSessionBook(): FreeSessionBook {
  try {
    const raw = JSON.parse(getStoredItem(FREE_LOG_KEY) ?? "null") as unknown;
    return validFreeSessionBook(raw) ? raw : EMPTY_FREE_BOOK;
  } catch {
    return EMPTY_FREE_BOOK;
  }
}

export function saveFreeSessionBook(book: FreeSessionBook): FreeSessionBook {
  const trimmed: FreeSessionBook = {
    v: 1,
    episodes: book.episodes.slice(-MAX_FREE_EPISODES),
  };
  try {
    setStoredItem(FREE_LOG_KEY, JSON.stringify(trimmed));
  } catch {
    // kept in memory for this visit
  }
  return trimmed;
}

/** Persist a sealed Free Play episode and mirror scale/melody practice to legacy `guitar-freeplay`. */
export function recordFreeEpisode(episode: FreeEpisode): FreeSessionBook {
  const book = loadFreeSessionBook();
  const next = book.episodes.filter((e) => e.uid !== episode.uid);
  next.push(episode);
  next.sort((a, b) => a.at - b.at);
  const saved = saveFreeSessionBook({ v: 1, episodes: next });

  // Mirror scale/melody episodes into `guitar-freeplay` so existing tree/summary readers see them immediately.
  if (episode.key && episode.pattern) {
    logFreePlay({
      day: episode.day,
      key: episode.key,
      pattern: episode.pattern,
      bpm: episode.bpm,
      division: episode.division,
      secs: episode.secs,
    });
  }
  return saved;
}

/** Merge two episode lists by stable uid, keeping chronological order and bounded size. */
export function mergeFreeSessionBooks(a: FreeSessionBook, b: FreeSessionBook): FreeSessionBook {
  const byId = new Map<string, FreeEpisode>();
  for (const ep of [...a.episodes, ...b.episodes]) {
    const prev = byId.get(ep.uid);
    if (!prev || ep.secs >= prev.secs) byId.set(ep.uid, ep);
  }
  const merged = [...byId.values()].sort((x, y) => x.at - y.at).slice(-MAX_FREE_EPISODES);
  return { v: 1, episodes: merged };
}

/** Convenience: all custom exercises currently saved, safely read for live recognition. */
export function readCustomExercisesSafe(): readonly CustomExercise[] {
  try {
    return loadCustomExercises();
  } catch {
    return [];
  }
}

/** Aggregate attributed fill (0..0.85) per tree node ("M0/run", "m9/thirds", "tech:spider:1234", etc.) from Free Play history. */
export function freeTreeAttribution(episodes: readonly FreeEpisode[] = loadFreeSessionBook().episodes): {
  skillFill: Map<string, number>;
  skillTempo: Map<string, number>;
  foundationFill: Map<string, number>;
  foundationTempo: Map<string, number>;
} {
  const skillSecs = new Map<string, { secs: number; days: Set<string>; cleanBpm: number; maxGrid: number }>();
  const foundSecs = new Map<string, { secs: number; days: Set<string>; cleanBpm: number; maxGrid: number }>();

  const bump = (map: Map<string, { secs: number; days: Set<string>; cleanBpm: number; maxGrid: number }>, key: string, ep: FreeEpisode) => {
    const cur = map.get(key) ?? { secs: 0, days: new Set<string>(), cleanBpm: 0, maxGrid: 0 };
    cur.secs += ep.secs;
    cur.days.add(ep.day);
    if (ep.bpm > cur.cleanBpm) cur.cleanBpm = ep.bpm;
    if ((ep.onGrid ?? 0) > cur.maxGrid) cur.maxGrid = ep.onGrid ?? 0;
    map.set(key, cur);
  };

  for (const ep of episodes) {
    if (ep.cardId?.startsWith("tech:")) {
      bump(foundSecs, ep.cardId, ep);
      continue;
    }
    if (ep.key) {
      const drill = ep.pattern && ep.pattern !== "melody" ? ep.pattern : "run";
      const parsed = parseScaleId(`scale:${ep.key}:${drill}`);
      if (parsed) {
        const hub = `${parsed.kind === "major" ? "M" : "m"}${parsed.root}`;
        bump(skillSecs, `${hub}/${parsed.drill}`, ep);
        if (parsed.drill === "run" && ep.division === 3 && (ep.onGrid ?? 0) >= 0.7) {
          bump(skillSecs, `${hub}/run:triplets`, ep);
        }
        if (parsed.drill === "run" && ep.division === 4 && (ep.onGrid ?? 0) >= 0.7) {
          bump(skillSecs, `${hub}/run:sixteenths`, ep);
        }
      }
    }
  }

  // Also include legacy guitar-freeplay entries that predate episode logs
  try {
    for (const legacy of loadFreePlay()) {
      const parsed = parseScaleId(`scale:${legacy.key}:${legacy.pattern === "melody" ? "run" : legacy.pattern}`);
      if (!parsed) continue;
      const hub = `${parsed.kind === "major" ? "M" : "m"}${parsed.root}`;
      const k = `${hub}/${parsed.drill}`;
      if (!skillSecs.has(k)) {
        skillSecs.set(k, { secs: legacy.secs, days: new Set([legacy.day]), cleanBpm: legacy.bpm, maxGrid: legacy.bpm > 0 ? 0.8 : 0 });
      }
    }
  } catch {
    // ignore
  }

  const toFill = (entry: { secs: number; days: Set<string>; cleanBpm: number; maxGrid: number }): number => {
    // Graduated fill from 0.14 (touched) up to 0.85 (multiple days, steady time, strong pocket)
    const timeScore = Math.min(1, entry.secs / 420); // ~7 min total
    const dayBonus = Math.min(0.25, (entry.days.size - 1) * 0.08);
    const gridBonus = entry.maxGrid >= 0.78 ? 0.12 : 0;
    return Math.min(0.85, Math.max(0.14, 0.14 + timeScore * 0.45 + dayBonus + gridBonus));
  };

  const skillFill = new Map<string, number>();
  const skillTempo = new Map<string, number>();
  for (const [k, v] of skillSecs) {
    skillFill.set(k, toFill(v));
    if (v.cleanBpm > 0) skillTempo.set(k, v.cleanBpm);
  }
  const foundationFill = new Map<string, number>();
  const foundationTempo = new Map<string, number>();
  for (const [k, v] of foundSecs) {
    foundationFill.set(k, toFill(v));
    if (v.cleanBpm > 0) foundationTempo.set(k, v.cleanBpm);
  }
  return { skillFill, skillTempo, foundationFill, foundationTempo };
}

/** Helper to check if a MIDI note sits comfortably inside a 4-fret guitar window [p, p+3] (+1 stretch). */
export function bestFretForMidi(midi: number, windowP: number): { string: number; fret: number } | null {
  let best: { string: number; fret: number; cost: number } | null = null;
  for (let s = 0; s < 6; s++) {
    const fret = midi - OPEN_MIDI[s];
    if (fret < 0 || fret > 22) continue;
    const inCore = fret >= windowP && fret <= windowP + 3;
    const dist = inCore ? 0 : fret < windowP ? windowP - fret : fret - (windowP + 3);
    const cost = inCore ? 0 : fret === 0 && windowP <= 2 ? 0.4 : dist + 1.2;
    if (!best || cost < best.cost) best = { string: s, fret, cost };
  }
  return best ? { string: best.string, fret: best.fret } : null;
}

// Re-export PATTERN_LABEL for consumers
export { PATTERN_LABEL };
