// Helpers and constants shared by the practice room's parts: note naming against the card's
// context, fretboard notes for a card, the visible segment of a long run, and small hooks.
import { useEffect, useRef, useState } from "react";
import type { FretNote } from "../../core/contract";
import { OPEN_MIDI } from "../../core/scales";
import { clearlyHeard, type StringEstimate } from "../../listen/stringDetect";
import { mod } from "../../musicTheory";
import { type Card, type Context } from "../../song/deck";
import { makeScale, spellForContext } from "../../song/harmony";
import { shapeLine, shapeOptions, type ShapeBook, type ShapeOption } from "../../song/scaleShapes";

export const FRET_COUNT = 12;

const PAGE = 8; // notes of a long run shown on the fretboard at once

// A♯: free · C♯: settings · G♯: mix · F: length · E♭: self · F♯: tune · C: instruments. Every pitch class
// off the open strings is in use; the metronome is one switch inside the instruments room.
export const READY_KEYS = [46, 49, 56, 53, 51, 54, 48];

export type RoomTool = "tuner" | "metronome" | "looper" | "studio" | "sing";

export type ScoreLabelMode = "degrees" | "intervals" | "names" | "off";

export const SCORE_LABEL_MODES: readonly ScoreLabelMode[] = ["degrees", "intervals", "names", "off"];

export const SCORE_LABEL_TITLE: Record<ScoreLabelMode, string> = {
  degrees: "Degrees",
  intervals: "Intervals",
  names: "Names",
  off: "No labels",
};

const SCORE_LABELS_KEY = "guitar-score-labels";

export function readScoreLabels(): ScoreLabelMode {
  try {
    const raw = localStorage.getItem(SCORE_LABELS_KEY);
    if (raw && (SCORE_LABEL_MODES as readonly string[]).includes(raw)) return raw as ScoreLabelMode;
  } catch {
    // storage unavailable
  }
  return "degrees";
}

export function saveScoreLabels(mode: ScoreLabelMode): void {
  try {
    localStorage.setItem(SCORE_LABELS_KEY, mode);
  } catch {
    // storage unavailable
  }
}

export const NECK_MS = 7000; // the neck stays this long after it was called for

export const IV_LABEL: Record<number, string> = { 0: "R", 1: "♭9", 2: "9", 3: "♭3", 4: "3", 5: "4", 6: "♭5", 7: "5", 8: "♯5", 9: "6", 10: "♭7", 11: "7" };

const SCALE_DEGREE = ["1", "♭2", "2", "♭3", "3", "4", "♭5", "5", "♭6", "6", "♭7", "7"];

const TENSION: Record<number, string> = { 1: "♭9", 2: "9", 3: "♯9", 5: "11", 6: "♯11", 8: "♭13", 9: "13" };

// ---------- shadow notes: what was played instead ----------

/** `midi` brought into the octave around `want`: the mistake is the interval, not the octave. */
function foldNear(midi: number, want: number): number {
  let m = midi;
  while (m - want > 6) m -= 12;
  while (want - m > 6) m += 12;
  return m;
}

/**
 * Where on the neck a wrong note was most likely played. A pitch can sit on several strings; when
 * string detection (`acoustic`) heard it clearly that settles it, weaker evidence steers placement,
 * and otherwise the hand position window breaks ties.
 */
export function ghostSpot(
  midi: number,
  to: { string: number; fret: number },
  p: number,
  acoustic?: StringEstimate | null,
): { string: number; fret: number } | null {
  const want = OPEN_MIDI[to.string] + to.fret;
  const m = foldNear(midi, want);
  if (m === want) return null;
  const useAcoustic = acoustic && acoustic.midi === m && acoustic.confidence >= 0.35 ? acoustic : null;
  const acousticWeight = useAcoustic ? useAcoustic.confidence * (useAcoustic.calibrated ? 2.6 : 1.7) : 0;
  const heard = useAcoustic && clearlyHeard(useAcoustic) && useAcoustic.fret <= FRET_COUNT ? useAcoustic.string : null;
  let best: { string: number; fret: number } | null = null;
  let cost = Infinity;
  for (let s = 0; s < 6; s++) {
    const fret = m - OPEN_MIDI[s];
    if (fret < 0 || fret > FRET_COUNT || (heard !== null && s !== heard)) continue;
    const away = fret >= p && fret <= p + 3 ? 0 : fret >= p - 1 && fret <= p + 4 ? 1.6 : 4 + Math.min(Math.abs(fret - p), Math.abs(fret - p - 3));
    let c = away + 0.45 * Math.abs(fret - to.fret) + 0.35 * Math.abs(s - to.string);
    if (useAcoustic) {
      const cand = useAcoustic.candidates.find((candItem) => candItem.string === s && candItem.fret === fret);
      c += -Math.log(Math.max(0.015, cand?.prob ?? 0.015)) * acousticWeight;
    }
    if (c < cost) {
      cost = c;
      best = { string: s, fret };
    }
  }
  return best;
}

/** What sounded, spelled the way the harmony (or key signature) under it spells its notes. */
export const playedName = (ctx: Context | null | undefined, midi: number, keySignature?: string) => spellForContext(ctx, midi, keySignature);

/** A note's job: its scale degree in a scale drill, else chord tone (R 3 5 7) or tension (9 11 13) over the chord. */
export function degreeOf(family: Card["family"], ctx: Context | null, pc: number): string {
  if (!ctx) return "";
  if (family === "scales" || !ctx.chord) return SCALE_DEGREE[mod(pc - ctx.scale.root)];
  const c = ctx.chord;
  const iv = mod(pc - c.root);
  if (c.tones.includes(iv)) return iv === 9 && c.kind === "dim" ? "°7" : IV_LABEL[iv];
  return TENSION[iv] ?? IV_LABEL[iv];
}

/** The notes of the shape being played, coloured by their job in the chord sounding now. */
export function boardNotes(ctx: Context | null, p: number, family: Card["family"], shape: Set<string>): FretNote[] {
  if (!ctx) return [];
  const { chord, scale, next } = ctx;
  const natural = scale.kind === "harmonicMinor" || scale.kind === "melodicMinor" ? makeScale(scale.root, "naturalMinor") : null;
  const guides = chord ? [chord.third, chord.seventh ?? null].filter((x): x is number => x !== null).map((iv) => mod(chord.root + iv)) : [];
  const nextGuides =
    next && chord && next.symbol !== chord.symbol ? [next.third, next.seventh ?? next.fifth].filter((x): x is number => x !== null).map((iv) => mod(next.root + iv)) : [];
  const out: FretNote[] = [];
  for (let s = 0; s < 6; s++)
    for (let fret = 0; fret <= FRET_COUNT; fret++) {
      const midi = OPEN_MIDI[s] + fret;
      const pc = mod(midi);
      const inChord = chord?.pcs.includes(pc) ?? false;
      if (!shape.has(`${s}-${fret}`)) continue;
      const role: FretNote["role"] =
        chord && pc === chord.root ? "root" : guides.includes(pc) ? "guideTone" : inChord ? "chordTone" : natural && !natural.pcs.includes(pc) ? "changed" : "scale";
      out.push({
        string: s,
        fret,
        pc,
        midi,
        name: spellForContext(ctx, pc),
        degree: degreeOf(family, ctx, pc),
        role,
        inWindow: fret >= p - 1 && fret <= p + 4,
        isNextTarget: nextGuides.includes(pc),
      });
    }
  return out;
}

/** The run of notes over the chord sounding now; long runs a page at a time. */
export function segmentOf(card: Card, active: number): { from: number; to: number } {
  const a = Math.max(card.first, Math.min(card.last, active));
  const sym = (i: number) => card.context[i]?.chord?.symbol ?? "";
  let from = a;
  let to = a;
  while (from > card.first && sym(from - 1) === sym(a)) from--;
  while (to < card.last && sym(to + 1) === sym(a)) to++;
  if (to - from + 1 > PAGE) {
    from += Math.floor((a - from) / PAGE) * PAGE;
    to = Math.min(to, from + PAGE - 1);
  }
  return { from, to };
}

/** The steps over the chord sounding now, as fretboard spots: the shape under the hand. */
export function shapeOf(card: Card, active: number): { key: string; spots: Set<string> } {
  const a = Math.max(card.first, Math.min(card.last, active));
  const sym = (i: number) => card.context[i]?.chord?.symbol ?? "";
  let from = a;
  let to = a;
  while (from > card.first && sym(from - 1) === sym(a)) from--;
  while (to < card.last && sym(to + 1) === sym(a)) to++;
  const spots = new Set<string>();
  for (let i = from; i <= to; i++) {
    const st = card.steps[i];
    if (st) spots.add(`${st.string}-${st.fret}`);
  }
  return { key: `${card.id}:${from}:${to}`, spots };
}

/** The pitch classes a card plays, chords included: tone keys are picked from outside them. */
export function pitchClassesOf(card: Card): number[] {
  return card.tl.targets.slice(card.first, card.last + 1).flatMap((t) => (t.chord ? [...t.chord.voicing, ...t.chord.required] : t.any ?? [t.midi])).map((m) => mod(m));
}

/** True for a while after `tick` changed. */
export function useLately(tick: number, ms: number): boolean {
  const [on, setOn] = useState(false);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    setOn(true);
    const id = window.setTimeout(() => setOn(false), ms);
    return () => window.clearTimeout(id);
  }, [tick, ms]);
  return on;
}

/**
 * Melody cards too long for a page (the whole tune, a run-through, a long section) are read as
 * they are played: repeats unrolled, flowing under a still line. Memory work and parts taken out
 * keep the page, where hiding and naming notes by bar make sense.
 */
const FLOW_BARS = 8;

const NOTE_NAMES = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"];

const noteWithOctave = (midi: number) => `${NOTE_NAMES[mod(midi)]}${Math.floor(midi / 12) - 1}`;

/** "C3 → A4 → C3", with the low turn when it goes under where it started. */
export function passName(pass: readonly number[]): string {
  const top = Math.max(...pass);
  const low = Math.min(...pass);
  return [pass[0], top, ...(low < pass[0] ? [low] : []), pass[pass.length - 1]].map(noteWithOctave).join(" → ");
}

/** The shapes a scale exercise can be played in (none for other exercises): the default and every shape that holds a line. */
export function playableShapes(card: Card, book: ShapeBook): ShapeOption[] {
  const scale = card.family === "scales" && card.base ? card.context[card.first]?.scale : null;
  if (!scale) return [];
  const drill = card.kind as "run" | "thirds" | "triads" | "sevenths";
  return shapeOptions(scale, book).filter((o) => o.id === "" || shapeLine(drill, scale, o).length > 0);
}

export function flows(card: Card): boolean {
  return card.view === "score" && card.family === "melody" && !card.memory && !card.spot && (Boolean(card.run) || card.step?.kind === "tune" || card.to - card.from + 1 > FLOW_BARS);
}
