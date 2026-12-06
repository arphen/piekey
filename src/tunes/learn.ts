import { mod } from "../musicTheory";
import { scaleFromKeySignature, type Scale } from "../song/harmony";
import { flowOf } from "./flow";
import type { LeadSheet } from "./musicxml";
import type { Timeline } from "./order";

// A plan for learning a tune a little at a time, the way it sticks:
//   hear: the whole tune once (available on demand, not forced as Card 1)
//   new chunk (2 bars; a unit too thin to be worth a card merges with its neighbour): listen →
//     slow in time with the band → the player's own pace only when it is needed
//   join: the new chunk with the one before, so the seams hold
//   section: the whole section in time, then from memory (notes hidden, chords showing)
//   a chunk that repeats earlier music is a quick review; the whole tune closes the plan.
// The sections are the file's rehearsal marks; a file without any has its parts found in the
// music (flow.ts: A, B, A′…), so a tune is still learned part by part before it is played whole.

export type StepKind = "hear" | "new" | "review" | "join" | "section" | "memory" | "tune";

export interface Step {
  kind: StepKind;
  from: number; // slots in playing order, inclusive
  to: number;
  section: string;
  title: string;
  detail: string;
  listen: boolean; // play it once first, for the ear
  read: boolean; // a read-it-slowly phase before playing in time
  pass: number; // share of notes in time to pass, 0..1
}

const CHUNK = 2; // bars in a new unit: four is too much to start with, one too little
const MAX_CHUNK = 4; // a thin unit merged with its neighbour may grow to this
export const MIN_UNIT_NOTES = 5; // a unit with fewer notes than this is not worth a card of its own
const MIN_SECTION_NOTES = 6; // nor a section with fewer than this
const PASS: Record<StepKind, number> = { hear: 0, new: 0.9, review: 0.9, join: 0.85, section: 0.85, memory: 0.8, tune: 0.85 };

export function buildPlan(sheet: LeadSheet, tl: Timeline): Step[] {
  const label = (bar: number) => sheet.barNumbers[bar] ?? String(bar + 1);
  const span = (from: number, to: number) => {
    const a = label(tl.slots[from].bar);
    const b = label(tl.slots[to].bar);
    return a === b ? `bar ${a}` : `bars ${a}–${b}`;
  };
  const marked = sheet.bars.some((b) => b.section);
  const markOf = (bar: number) => {
    for (let b = bar; b >= 0; b--) if (sheet.bars[b].section) return sheet.bars[b].section!;
    return sheet.bars.find((b) => b.section)?.section ?? "The tune";
  };
  // the part each slot is in, and where parts begin: the marks, or the parts found in the music
  const found = marked || !tl.slots.length ? [] : flowOf(sheet, tl, 0, tl.slots.length - 1, 0, -1).sections;
  const partOf = (slot: number) => found.findIndex((s) => slot >= s.from && slot <= s.to);
  const sectionOf = (slot: number): string => {
    if (marked) return markOf(tl.slots[slot].bar);
    const part = found[partOf(slot)];
    if (!part || found.length < 2) return "The tune";
    return part.pass > 1 ? `${part.label} section (${part.pass})` : `${part.label} section`;
  };
  const startsPart = (slot: number) => (marked ? Boolean(sheet.bars[tl.slots[slot].bar].section) : found.length > 1 && found.some((s) => s.from === slot));

  // chunks: consecutive slots of bars not met before, in 2-bar units, cut at section marks
  const chunks: { from: number; to: number }[] = [];
  const seen = new Set<number>();
  let cur: number[] = [];
  const flush = () => {
    if (cur.length) chunks.push({ from: cur[0], to: cur[cur.length - 1] });
    cur = [];
  };
  tl.slots.forEach((slot, si) => {
    if (seen.has(slot.bar)) return flush();
    const last = cur[cur.length - 1];
    if (cur.length) {
      if (cur.length >= CHUNK || startsPart(si) || last !== si - 1) flush();
    }
    cur.push(si);
    seen.add(slot.bar);
  });
  flush();
  // a lone bar joins its neighbour when they're played back to back (a pickup bar, an odd bar out)
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (c.to !== c.from) continue;
    const next = chunks[i + 1];
    const prev = chunks[i - 1];
    const intoSection = next && startsPart(next.from);
    const pickup = marked ? !sheet.bars.slice(0, tl.slots[c.from].bar + 1).some((b) => b.section) : c.from === 0;
    if (next && next.from === c.to + 1 && next.to - next.from + 1 < MAX_CHUNK && (!intoSection || pickup)) {
      next.from = c.from;
      chunks.splice(i--, 1);
    } else if (prev && prev.to === c.from - 1 && !startsPart(c.from) && prev.to - prev.from + 1 < MAX_CHUNK) {
      prev.to = c.to;
      chunks.splice(i--, 1);
    }
  }
  // a unit with too few notes to be worth a card (a held note and a rest, or a 1-bar 2nd ending)
  // merges with a neighbour in the same part, played back to back; the merged unit stays compact
  const notesIn = (c: { from: number; to: number }) => tl.targets.filter((x) => x.slot >= c.from && x.slot <= c.to).length;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    if (notesIn(c) >= MIN_UNIT_NOTES) continue;
    const size = (x: { from: number; to: number }) => x.to - x.from + 1;
    const limit = size(c) === 1 ? MAX_CHUNK + 1 : MAX_CHUNK;
    const next = chunks[i + 1];
    const prev = chunks[i - 1];
    if (next && next.from === c.to + 1 && !startsPart(next.from) && size(c) + size(next) <= limit) {
      next.from = c.from;
      chunks.splice(i--, 1);
    } else if (prev && prev.to === c.from - 1 && !startsPart(c.from) && size(prev) + size(c) <= limit) {
      prev.to = c.to;
      chunks.splice(i--, 1);
    }
  }
  // A multi-note 2nd ending (2..4 notes) isolated after a repeat can borrow 1–2 lead-in bars from
  // the same section so the player practises entering it as a real phrase; a 1-note resolving bar
  // stays thin and is skipped below (it is still played in the section pass and whole tune).
  for (const c of chunks) {
    const n = notesIn(c);
    if (n < 2 || n >= MIN_UNIT_NOTES) continue;
    const sec = sectionOf(c.from);
    while (notesIn(c) < MIN_UNIT_NOTES && c.to - c.from + 1 < MAX_CHUNK && c.from > 0 && sectionOf(c.from - 1) === sec && !startsPart(c.from)) {
      c.from--;
    }
  }

  const signature = (c: { from: number; to: number }) => {
    const parts: string[] = [];
    for (let s = c.from; s <= c.to; s++)
      parts.push(sheet.bars[tl.slots[s].bar].notes.map((n) => (n.rest ? `r${n.durationBeats}` : `${n.midi}:${n.durationBeats}`)).join(","));
    return parts.join("|");
  };

  const steps: Step[] = [];
  // before any of it is learned, the whole of it is heard once: every part then has a place to go
  if (tl.slots.length)
    steps.push({ kind: "hear", from: 0, to: tl.slots.length - 1, section: "", title: "Hear the whole tune", detail: "Once through with the band, before learning any of it.", listen: true, read: false, pass: PASS.hear });
  const learned = new Map<string, string>(); // signature → where it was learned
  const totalNotes = tl.targets.length;
  let i = 0;
  while (i < chunks.length) {
    const section = sectionOf(chunks[i].from);
    const group: typeof chunks = [];
    while (i < chunks.length && sectionOf(chunks[i].from) === section) group.push(chunks[i++]);
    const from = Math.min(...group.map((c) => c.from));
    const to = Math.max(...group.map((c) => c.to));
    const sectionNotes = tl.targets.filter((x) => x.slot >= from && x.slot <= to).length;
    const playable = totalNotes < MIN_UNIT_NOTES ? group : group.filter((c) => notesIn(c) >= MIN_UNIT_NOTES);
    const anyNew = playable.some((c) => !learned.has(signature(c)));
    const singleCoversWhole = playable.length === 1 && playable[0].from === from && playable[0].to === to;
    // Only emit section-in-time & memory when the section spans more than a single emitted chunk
    // (avoid duplicate cards of the exact same bars, while still covering skipped thin endings).
    const hasSection = !singleCoversWhole && (anyNew || marked || playable.length === 0) && sectionNotes >= MIN_SECTION_NOTES;
    let prevNew: (typeof chunks)[number] | null = null;
    for (const c of playable) {
      const sig = signature(c);
      const same = learned.get(sig);
      if (same) {
        steps.push({ kind: "review", ...c, section, title: `Review ${span(c.from, c.to)}`, detail: `Same notes as ${same}.`, listen: true, read: false, pass: PASS.review });
        prevNew = null;
        continue;
      }
      learned.set(sig, span(c.from, c.to));
      steps.push({ kind: "new", ...c, section, title: `Learn ${span(c.from, c.to)}`, detail: "New: heard once, then slow in time with the band; your own pace when it is needed.", listen: true, read: false, pass: PASS.new });
      if (prevNew && prevNew.to + 1 === c.from)
        steps.push({ kind: "join", from: prevNew.from, to: c.to, section, title: `Join ${span(prevNew.from, c.to)}`, detail: "The last two chunks back to back, so the seam holds.", listen: false, read: false, pass: PASS.join });
      prevNew = c;
    }
    if (hasSection) {
      steps.push({ kind: "section", from, to, section, title: `${section} in time`, detail: `The whole of ${section}, repeats and endings included.`, listen: true, read: false, pass: PASS.section });
      if (anyNew || playable.length === 0)
        steps.push({ kind: "memory", from, to, section, title: `${section} from memory`, detail: "Page, bar-start landmarks, then hidden notes. Chords remain; the page can return at any time.", listen: false, read: false, pass: PASS.memory });
    }
  }
  if (tl.slots.length)
    steps.push({ kind: "tune", from: 0, to: tl.slots.length - 1, section: "", title: "The whole tune", detail: "Top to bottom with the backing.", listen: false, read: false, pass: PASS.tune });
  return steps;
}

// ---------- the melody over the chords ----------

const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

function parseChord(symbol: string): { root: number; minor: boolean; dim: boolean; aug: boolean; six: boolean } | null {
  const m = /^([A-G])([b#♭♯]?)(.*)$/.exec(symbol);
  if (!m) return null;
  const root = mod(LETTER_PC[m[1]] + (m[2] === "b" || m[2] === "♭" ? -1 : m[2] ? 1 : 0));
  const q = m[3].split("/")[0];
  return {
    root,
    minor: /^(m(?!aj)|-|min)/.test(q),
    dim: /dim|°|m7b5|ø/.test(q),
    aug: /\+|aug|#5/.test(q),
    six: /6|dim7/.test(q),
  };
}

function degree(interval: number, c: NonNullable<ReturnType<typeof parseChord>>): string {
  switch (interval) {
    case 0:
      return "R";
    case 1:
      return "♭9";
    case 2:
      return "9";
    case 3:
      return c.minor || c.dim ? "♭3" : "♯9";
    case 4:
      return "3";
    case 5:
      return "11";
    case 6:
      return c.dim ? "♭5" : "♯11";
    case 7:
      return "5";
    case 8:
      return c.aug ? "♯5" : "♭13";
    case 9:
      return c.six ? "6" : "13";
    case 10:
      return "♭7";
    default:
      return "7";
  }
}

const SCALE_LETTERS = "CDEFGAB";
const SCALE_DEGREE = ["1", "♭2", "2", "♭3", "3", "4", "♭5", "5", "♭6", "6", "♭7", "7"];

/** Scale degree relative to `scale.root`, spelling the tritone as ♯4 or ♭5 from the written letter when available. */
export function scaleDegreeOf(midi: number, scale: Pick<Scale, "root" | "names">, vexKey?: string): string {
  const iv = mod(midi - scale.root);
  if (iv === 6 && vexKey && scale.names[0]) {
    const noteLetter = SCALE_LETTERS.indexOf(vexKey[0].toUpperCase());
    const rootLetter = SCALE_LETTERS.indexOf(scale.names[0][0].toUpperCase());
    if (noteLetter >= 0 && rootLetter >= 0 && (noteLetter - rootLetter + 7) % 7 === 3) return "♯4";
  }
  return SCALE_DEGREE[iv];
}

export type DegreeSource = "chord" | "scale" | "outside";

/**
 * For each printed note: the chord sounding under it (when present), the note's degree over that
 * chord — or its scale degree relative to the active key when no chord is sounding — and whether
 * that degree comes from a chord, is diatonic to the key, or sits outside the key.
 */
export function melodyOverChords(
  sheet: LeadSheet,
  fallbackScale?: Scale | null,
): { chord: (string | null)[]; degree: (string | null)[]; source: DegreeSource[] } {
  const chord: (string | null)[] = [];
  const deg: (string | null)[] = [];
  const source: DegreeSource[] = [];
  let current: string | null = null;
  let activeScale = fallbackScale ?? scaleFromKeySignature(sheet.keySignature);
  for (const bar of sheet.bars) {
    if (bar.keyChange) activeScale = scaleFromKeySignature(bar.keyChange);
    const start = bar.notes[0]?.startBeat ?? 0;
    for (const n of bar.notes) {
      const beat = n.startBeat - start;
      bar.chordSymbols.forEach((sym, ci) => {
        if ((bar.chordBeats?.[ci] ?? 0) <= beat + 1e-6) current = /^N\.?C/i.test(sym) ? null : sym;
      });
      if (n.rest) continue;
      const parsed = current ? parseChord(current) : null;
      chord.push(parsed ? current : null);
      if (parsed) {
        deg.push(degree(mod(n.midi - parsed.root), parsed));
        source.push("chord");
      } else {
        deg.push(scaleDegreeOf(n.midi, activeScale, n.vexKey));
        source.push(activeScale.pcs.includes(mod(n.midi)) ? "scale" : "outside");
      }
    }
    // the bar's last chord carries into the next bar
    if (bar.chordSymbols.length) {
      const last = bar.chordSymbols[bar.chordSymbols.length - 1];
      current = /^N\.?C/i.test(last) ? null : last;
    }
  }
  return { chord, degree: deg, source };
}

const MELODIC_INTERVAL = ["", "m2", "M2", "m3", "M3", "P4", "TT", "P5", "m6", "M6", "m7", "M7", "P8", "m9", "M9", "m10", "M10", "P11"];

/** Directed interval from `prevMidi` to `midi`, matching the ear trainer's interval names. */
export function melodicInterval(prevMidi: number, midi: number): string {
  const diff = midi - prevMidi;
  if (diff === 0) return "=";
  const arrow = diff > 0 ? "↑" : "↓";
  const abs = Math.abs(diff);
  if (abs < MELODIC_INTERVAL.length) return arrow + MELODIC_INTERVAL[abs];
  if (abs === 19) return `${arrow}P12`;
  if (abs === 24) return `${arrow}2×8`;
  return `${arrow}${abs}st`;
}

/** For each printed non-rest note: its directed melodic interval from the previous sounding note. */
export function melodyIntervals(sheet: Pick<LeadSheet, "bars">): (string | null)[] {
  const out: (string | null)[] = [];
  let prevMidi: number | null = null;
  let tied = false;
  for (const bar of sheet.bars) {
    for (const n of bar.notes) {
      if (n.rest) continue;
      if (tied || prevMidi === null) {
        out.push(null);
      } else {
        out.push(melodicInterval(prevMidi, n.midi));
      }
      prevMidi = n.midi;
      tied = Boolean(n.tieToNext);
    }
  }
  return out;
}

/** "Dm: A (5) · Dm(maj7): C♯ (7)": the first melody note under each chord of a step. */
export function chordLandings(sheet: LeadSheet, tl: Timeline, step: Pick<Step, "from" | "to">, over: ReturnType<typeof melodyOverChords>) {
  const written: string[] = [];
  for (const bar of sheet.bars)
    for (const n of bar.notes) if (!n.rest) written.push(n.vexKey[0].toUpperCase() + n.vexKey.slice(1, n.vexKey.indexOf("/")).replace("#", "♯").replace(/b/g, "♭"));
  const out: { chord: string; note: string; degree: string }[] = [];
  let last = "";
  for (const t of tl.targets) {
    if (t.slot < step.from || t.slot > step.to) continue;
    const k = t.notes[0];
    const chord = over.chord[k];
    if (!chord || chord === last) continue;
    last = chord;
    out.push({ chord, note: written[k], degree: over.degree[k] ?? "" });
    if (out.length >= 8) break;
  }
  return out;
}

// ---------- is this part a melody? ----------

export interface PartDensity {
  notes: number;
  bars: number;
  perBar: number; // notes per bar
  restShare: number; // share of the part's beats that are rests
  longestGap: number; // bars in a row without a note
  thin: boolean; // mostly rests, sparse, or silent for long stretches: probably not the melody
}

/**
 * Whether an imported part looks like a melody worth learning. A part that is mostly rests, very
 * sparse, or silent for long stretches is flagged in the Library and kept out of learning until
 * the player confirms it (docs/SESSION_CONTENT_PLAN.md §4.11).
 */
export function partDensity(sheet: Pick<LeadSheet, "bars">): PartDensity {
  let notes = 0;
  let beats = 0;
  let rests = 0;
  let gap = 0;
  let longestGap = 0;
  for (const bar of sheet.bars) {
    const sounding = bar.notes.filter((n) => !n.rest).length;
    notes += sounding;
    for (const n of bar.notes) {
      beats += n.durationBeats;
      if (n.rest) rests += n.durationBeats;
    }
    gap = sounding ? 0 : gap + 1;
    longestGap = Math.max(longestGap, gap);
  }
  const bars = sheet.bars.length;
  const perBar = bars ? notes / bars : 0;
  const restShare = beats > 0 ? rests / beats : 1;
  const thin = bars > 0 && (perBar < 1.5 || restShare >= 0.6 || (bars >= 8 && longestGap >= Math.max(4, Math.round(bars * 0.25))));
  return { notes, bars, perBar: Math.round(perBar * 100) / 100, restShare: Math.round(restShare * 100) / 100, longestGap, thin };
}
