// What the band plays under an exercise, and an exercise's notes as targets on its timeline.

import type { PatternStep } from "../../core/contract";
import { mod } from "../../musicTheory";
import type { Target, Timeline, Voice } from "../../tunes/order";
import { fingerLine, type Window } from "../fingering";
import type { Chord } from "../harmony";
import type { LineNote, Span } from "../lines";
import type { Card } from "./card";

const bassNote = (pc: number) => 40 + mod(pc - 40); // E2..D♯3

/** Root on the change, the 5th halfway through a bar or more (a two-feel). */
export function bassLine(spans: Span[]): Voice[] {
  const out: Voice[] = [];
  for (const s of spans) {
    const root = bassNote(s.chord.bass ?? s.chord.root);
    const fifth = bassNote(s.chord.root + s.chord.fifth);
    for (let b = 0; b < s.dur - 1e-6; b += 2) {
      const dur = Math.min(2, s.dur - b);
      out.push({ t: s.t + b, dur, midi: b % 4 === 0 || s.dur < 4 ? root : fifth });
    }
  }
  return out;
}

/** 3-5-7 (or 3-5-8) close voicing around middle C. */
function padVoicing(c: Chord): number[] {
  const third = c.third ?? 4;
  const ivs = [third, c.fifth, c.seventh ?? 12];
  const lowest = 52 + mod(c.root + third - 52);
  return ivs.map((iv) => lowest + (iv - third));
}

export function padHits(spans: Span[]): Timeline["comp"] {
  const out: Timeline["comp"] = [];
  for (const s of spans)
    for (let b = 0; b < s.dur - 1e-6; b += 4) out.push({ t: s.t + b, dur: Math.min(4, s.dur - b), midis: padVoicing(s.chord) });
  return out;
}

export function synthSlots(total: number): Timeline["slots"] {
  const bars = Math.max(1, Math.ceil(total / 4 - 1e-9));
  return Array.from({ length: bars }, (_, i) => ({ bar: i, pass: 1, start: i * 4, beats: 4, run: 0 }));
}

export function slotAt(tl: Pick<Timeline, "slots">, t: number): number {
  const i = tl.slots.findIndex((s) => t >= s.start - 1e-6 && t < s.start + s.beats - 1e-6);
  return i < 0 ? tl.slots.length - 1 : i;
}

export function toTargets(tl: Pick<Timeline, "slots">, notes: LineNote[]): Target[] {
  return notes.map((n, i) => {
    const slot = slotAt(tl, n.t);
    return { midi: n.midi, notes: [i], bar: tl.slots[slot].bar, slot, t: n.t, dur: n.dur };
  });
}

export function stepsFor(notes: LineNote[], w: Window, t0: number): PatternStep[] {
  const f = fingerLine(notes.map((n) => n.midi), w);
  return notes.map((n, i) => ({ string: f[i].string, fret: f[i].fret, pc: mod(n.midi), midi: n.midi, startBeat: n.t - t0, durationBeats: n.dur }));
}

/**
 * An exercise of its own making, on whole bars from start to end: its notes, over the chords given for that many
 * beats, or over nothing.
 */
export function onItsOwn(notes: LineNote[], band: (beats: number) => Pick<Timeline, "comp" | "bass"> = () => ({ comp: [] })): Pick<Card, "tl" | "from" | "to" | "first" | "last"> {
  const end = notes[notes.length - 1];
  const slots = synthSlots(end.t + end.dur);
  const total = slots.length * 4;
  return { tl: { slots, targets: toTargets({ slots }, notes), ...band(total), total }, from: 0, to: slots.length - 1, first: 0, last: notes.length - 1 };
}

export const bandOver = (spans: Span[]): Pick<Timeline, "comp" | "bass"> => ({ comp: padHits(spans), bass: bassLine(spans) });
