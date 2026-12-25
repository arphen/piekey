// The tune as the card makers see it: its harmony, its sections, the band under it, and the hand's position.

import type { LeadSheet } from "../../tunes/musicxml";
import type { Timeline, Voice } from "../../tunes/order";
import { chooseWindow, windowAt } from "../fingering";
import { analyze, makeScale, type Chord, type ChordEvent, type Scale } from "../harmony";
import type { Span } from "../lines";
import { seeded } from "../rand";
import type { ShapeBook } from "../scaleShapes";
import type { Voicing } from "../voicings";
import { bandOver } from "./backing";
import type { Context } from "./card";
import { capital } from "./text";

export interface Spanned extends Span {
  scale: Scale;
  next: Chord | null;
  roman: string;
}

/** Chord spans between two times, the chord already sounding at `from` included. */
export function spansIn(events: ChordEvent[], from: number, to: number): Spanned[] {
  const out: Spanned[] = [];
  events.forEach((e, i) => {
    const a = Math.max(e.t, from);
    const b = Math.min(e.t + e.dur, to);
    if (b - a < 1e-6) return;
    out.push({ chord: e.chord, t: a, dur: b - a, scale: e.scale, next: events[i + 1]?.chord ?? null, roman: e.roman });
  });
  return out;
}

export interface Chunk {
  label: string; // "A section", "A section · bars 2–5"
  key: string; // stable id part
  from: number; // slots
  to: number;
}

export const sectionName = (label: string) => (/^[A-Z]\d?$/.test(label.trim()) ? `${label.trim()} section` : label.trim());

export function barsLabel(sheet: LeadSheet, tl: Timeline, from: number, to: number): string {
  const a = sheet.barNumbers[tl.slots[from].bar] ?? String(tl.slots[from].bar + 1);
  const b = sheet.barNumbers[tl.slots[to].bar] ?? String(tl.slots[to].bar + 1);
  return a === b ? `bar ${a}` : `bars ${a}–${b}`;
}

/** The sections in playing order, each taken once (the first time through), cut to 8 bars at most. */
function chunks(sheet: LeadSheet, tl: Timeline, events: ChordEvent[]): Chunk[] {
  const marked = sheet.bars.some((b) => b.section);
  const sectionOf = (bar: number) => {
    for (let b = bar; b >= 0; b--) if (sheet.bars[b].section) return sheet.bars[b].section!;
    return "";
  };
  const runs: { label: string; from: number; to: number }[] = [];
  tl.slots.forEach((s, i) => {
    const label = marked ? sectionOf(s.bar) : "";
    const last = runs[runs.length - 1];
    if (last && last.label === label && s.bar > tl.slots[i - 1].bar) last.to = i;
    else runs.push({ label, from: i, to: i });
  });
  const seen = new Set<string>();
  const covered = new Set<number>();
  const out: Chunk[] = [];
  for (const r of runs) {
    if (marked && (!r.label || seen.has(r.label))) continue;
    const bars = tl.slots.slice(r.from, r.to + 1).map((s) => s.bar);
    if (!marked && bars.filter((b) => covered.has(b)).length * 2 >= bars.length) continue; // a repeat played again
    seen.add(r.label);
    bars.forEach((b) => covered.add(b));
    for (let a = r.from; a <= r.to; a += 8) {
      const b = Math.min(r.to, a + 7);
      // Absorb a lone 1-bar leftover tail into the previous chunk of the same run instead of making a 1-bar section
      if (a > r.from && b === a && out.length && out[out.length - 1].to === a - 1) {
        const prev = out[out.length - 1];
        prev.to = b;
        const name = r.label ? sectionName(r.label) : "";
        const whole = r.from === prev.from && r.to === b;
        const label = name && whole ? name : name ? `${name} · ${barsLabel(sheet, tl, prev.from, b)}` : barsLabel(sheet, tl, prev.from, b);
        prev.label = capital(label);
        continue;
      }
      const t0 = tl.slots[a].start;
      const t1 = tl.slots[b].start + tl.slots[b].beats;
      if (!events.some((e) => e.t < t1 - 1e-6 && e.t + e.dur > t0 + 1e-6)) continue;
      const whole = r.from === a && r.to === b;
      const name = r.label ? sectionName(r.label) : "";
      const label = name && whole ? name : name ? `${name} · ${barsLabel(sheet, tl, a, b)}` : barsLabel(sheet, tl, a, b);
      // an unmarked tune with a repeat has several runs that start at nought
      const place = `${r.label || "bars"}#${a - r.from}`;
      const key = out.some((chunk) => chunk.key === place) ? `${place}@${a}` : place;
      out.push({ label: capital(label), key, from: a, to: b });
    }
  }
  return out;
}

/** When two bars of the playing order start and end. */
export const timeOf = (tl: Timeline, from: number, to: number): [number, number] => [tl.slots[from].start, tl.slots[to].start + tl.slots[to].beats];

/** The tune's own notes that start between two times. */
export const melodyIn = (tl: Timeline, start: number, end: number): Voice[] => tl.targets.filter((x) => x.t >= start - 1e-6 && x.t < end - 1e-6).map(({ midi, t, dur }) => ({ midi, t, dur }));

/** What a span says about a note in it, for spelling and labels. */
export const contextOf = ({ chord, scale, next, roman }: Spanned): Context => ({ chord, scale, next, roman });

export const spanAt = <S extends Span>(spans: readonly S[], t: number): S | undefined => spans.find((s) => t >= s.t - 1e-6 && t < s.t + s.dur - 1e-6);

export interface DeckOptions {
  /** The fret the hand's position starts at; otherwise one that suits the key. */
  window?: number;
  /** Changes whenever the reading exercises' notes should be new: a new day, another session. */
  round?: string;
  /** How often each exercise has been played: how hard the reading is, and which known tune comes next. */
  seen?: Record<string, number>;
  rhythmFrom?: string;
  passageFrom?: string;
  shapes?: ShapeBook;
  foundations?: readonly string[];
  echo?: { level: number; weak: number | null };
  slowFrets?: Readonly<Record<number, readonly number[]>>;
}

export type Material = ReturnType<typeof materialOf>;

export function materialOf(sheet: LeadSheet, tl: Timeline, opts: DeckOptions) {
  const harmony = analyze(sheet, tl);
  const { home } = harmony;
  const window = opts.window ? windowAt(opts.window) : chooseWindow(home.tonic);
  const spans = spansIn(harmony.events, 0, tl.total);
  const fromFile = tl.comp.length > 0;
  const homeScale = makeScale(home.tonic, home.mode === "minor" ? "naturalMinor" : "major", home.tonicName);
  const band: Pick<Timeline, "comp" | "bass"> = fromFile ? { comp: tl.comp } : bandOver(spans);
  const seen = (id: string) => opts.seen?.[id] ?? 0;
  return {
    sheet, tl, opts, harmony, home, homeScale, window, spans, seen,
    chunks: chunks(sheet, tl, harmony.events),
    tempo: sheet.tempo ?? 90,
    /** The band under the tune: the file's own, or a plain one from the chord symbols. */
    band,
    /** The tune's own timeline with that band. */
    withBand: fromFile ? tl : { ...tl, ...band },
    /** Random, but the same all through one round. */
    rand: (id: string) => seeded(`${sheet.id}:${id}:${opts.round ?? ""}:${seen(id)}`),
    where: `frets ${window.p}–${window.p + 3}`,
    /** What every card starts from. */
    base: { tuneId: sheet.id, tune: sheet.title, p: window.p, listen: false, pace: true, memory: false, click: false, view: "fretboard" as const, voicings: [] as (Voicing | null)[] },
  };
}
