// Ear: a phrase is played, then found on the neck by ear (any octave). Its notes are the tune's own home scale,
// so only keys the player plays songs in come up. Nothing is shown until the last note is found (memory: true);
// the call adapts to the player's level (echoStats.ts) and every visit brings a new phrase. Song fragments of
// about three notes are calls of their own, never a gate.

import { OPEN_MIDI } from "../../core/scales";
import { mod } from "../../musicTheory";
import type { Timeline } from "../../tunes/order";
import { earPhrase, echoOfTune } from "../ear";
import { ECHO_LEVELS, START_LEVEL, type EchoLevel } from "../echoStats";
import { notesIn } from "../fingering";
import { pretty, spellForContext, type Chord, type Scale } from "../harmony";
import type { LineNote } from "../lines";
import { bandOver, onItsOwn, stepsFor } from "./backing";
import type { Card, Context } from "./card";
import { barsLabel, contextOf, melodyIn, spanAt, spansIn, timeOf, type Chunk, type Material, type Spanned } from "./material";
import { anchorFor } from "./melodyCards";
import { list } from "./text";

type Text = Pick<Card, "id" | "title" | "detail" | "why" | "needs" | "where" | "anchor">;

/** What sounds under a phrase: chords of the tune, the key's own triad held, or nothing. */
type Under = Spanned[] | "key" | "nothing";

/** Where the ear exercises live on the neck. */
interface Reach {
  lo: number;
  hi: number;
}

export function earCards(m: Material, melody: readonly Card[]): Card[] {
  const { window } = m;
  const reach: Reach = { lo: Math.max(window.low, OPEN_MIDI[4] + window.p), hi: OPEN_MIDI[0] + window.p + 3 };
  const level = ECHO_LEVELS[Math.max(1, Math.min(ECHO_LEVELS.length, m.opts.echo?.level ?? START_LEVEL)) - 1];
  return [
    twoNotes(m, reach),
    call(m, reach, level),
    ...commonChords(m.spans).map((chord) => arpeggio(m, reach, chord)),
    ...otherKeys(m, reach, level),
    ...m.chunks.slice(0, 3).map((chunk) => songFragment(m, chunk, anchorFor(melody, chunk)?.id)),
  ].filter((card): card is Card => card !== null);
}

function earCard(m: Material, notes: LineNote[], text: Text, scale: Scale = m.homeScale, under: Under = "key"): Card | null {
  if (notes.length < 2) return null;
  const spans = Array.isArray(under) ? under : null;
  const plain: Context = { chord: null, scale, next: null, roman: "" };
  const context = notes.map((n) => (spans ? contextOf(spanAt(spans, n.t) ?? spans[spans.length - 1]) : plain));
  return {
    ...m.base,
    ...text,
    family: "ear",
    kind: "echo",
    stage: 2,
    group: "Ear",
    fresh: true,
    memory: true,
    listen: true,
    pace: true,
    click: false,
    pass: 0.8,
    bpm: 76,
    goalBpm: 76,
    secret: notes.map((n, i) => spellForContext(context[i], n.midi)).join(" "),
    ...onItsOwn(notes, (beats) => (spans ? bandOver(spans) : { comp: under === "key" ? heldTriad(m, beats) : [] })),
    steps: stepsFor(notes, m.window, 0),
    context,
  };
}

/** The key, quietly under it. */
function heldTriad({ home }: Material, beats: number): Timeline["comp"] {
  const root = 48 + mod(home.tonic - 48);
  const midis = [root, root + (home.mode === "minor" ? 3 : 4), root + 7];
  return Array.from({ length: beats / 4 }, (_, bar) => ({ t: bar * 4, dur: 4, midis }));
}

/** The call itself: at the player's level. */
function call(m: Material, { lo, hi }: Reach, level: EchoLevel): Card | null {
  const { homeScale, home, rand } = m;
  const middle = Math.round((lo + hi) / 2);
  let notes = earPhrase(homeScale.pcs, home.tonic, Math.max(lo - 2, middle - level.span), Math.min(hi + 2, middle + level.span), level, rand("ear:call"));
  if (level.outside && notes.length >= 4) {
    // one inner note leans in from a semitone below its neighbour: a note outside the key
    const k = 1 + Math.floor(rand("ear:call:out")() * (notes.length - 2));
    const lean = notes[k + 1].midi - 1;
    if (!homeScale.pcs.includes(mod(lean)) && lean !== notes[k - 1].midi) notes = notes.map((n, i) => (i === k ? { ...n, midi: lean } : n));
  }
  return earCard(m, notes, {
    id: "ear:call",
    title: level.title,
    detail: "Hear it, then find it on the neck. Nothing is shown until the last note is found.",
    why: level.chord ? "The key's chord underneath helps the ear place the scale." : "Only the ear: no chord underneath.",
    where: m.where,
  }, homeScale, level.chord ? "key" : "nothing");
}

/** Two notes come back only when an interval keeps going wrong. */
function twoNotes(m: Material, { lo, hi }: Reach): Card | null {
  const weak = m.opts.echo?.weak ?? null;
  if (weak === null) return null;
  const pool = notesIn(m.homeScale.pcs, lo, hi);
  const starts = pool.filter((midi) => pool.includes(midi + weak));
  if (!starts.length) return null;
  const from = starts[Math.floor(m.rand("ear:int")() * starts.length)];
  return earCard(m, [{ midi: from, t: 0, dur: 2 }, { midi: from + weak, t: 2, dur: 2 }], {
    id: "ear:int",
    title: "Echo · two notes",
    detail: "Hear the step, then find both notes.",
    why: "This step has been hard to find lately: it comes on its own until it is easy.",
    where: m.where,
  });
}

/** The three chords the tune spends most time on. */
function commonChords(spans: readonly Spanned[]): Chord[] {
  const time = new Map<string, { chord: Chord; beats: number }>();
  for (const { chord, dur } of spans) time.set(chord.symbol, { chord: time.get(chord.symbol)?.chord ?? chord, beats: (time.get(chord.symbol)?.beats ?? 0) + dur });
  return [...time.values()].sort((a, b) => b.beats - a.beats).slice(0, 3).map(({ chord }) => chord);
}

/** Harmony heard as a line. */
function arpeggio(m: Material, { lo, hi }: Reach, chord: Chord): Card | null {
  const id = `ear:arp:${chord.symbol}`;
  const tones = notesIn(chord.pcs, lo, hi);
  const root = tones.findIndex((midi) => mod(midi) === chord.root);
  if (root < 0 || tones.length < root + 3) return null;
  const up = tones.slice(root, root + Math.min(4, chord.pcs.length));
  const line = m.rand(id)() < 0.5 ? up : [...up].reverse();
  return earCard(m, line.map((midi, k) => ({ midi, t: k, dur: k === line.length - 1 ? 4 - (k % 4) : 1 })), {
    id,
    title: `Echo · ${pretty(chord.symbol)} as a line`,
    detail: "Hear the chord's notes one by one, then play them back.",
    why: "The chords of the tune, heard from the inside: what an arpeggio over them sounds like.",
    needs: "ear:call",
    where: m.where,
  });
}

/** Phrases where the tune goes: its other key centres. */
function otherKeys(m: Material, { lo, hi }: Reach, level: EchoLevel): (Card | null)[] {
  const away = m.harmony.centres.filter((centre) => centre.key.id !== m.home.id && centre.scales.length).slice(0, 2);
  return away.map(({ key, scales: [{ scale }] }) => {
    const id = `ear:key:${key.id}`;
    return earCard(m, earPhrase(scale.pcs, key.tonic, lo, hi, level, m.rand(id)), {
      id,
      title: `Echo · in ${key.name}`,
      detail: "Hear it, then play it back.",
      why: `The tune moves to ${key.name}; this is how its notes sound.`,
      needs: "ear:call",
      where: m.where,
    }, scale);
  });
}

/** About three notes of the tune itself, over its own chords: a card of its own, never a gate before learning a phrase. */
function songFragment(m: Material, chunk: Chunk, anchor: string | undefined): Card | null {
  const { sheet, tl, harmony } = m;
  const to = Math.min(chunk.to, chunk.from + 1);
  const [start, end] = timeOf(tl, chunk.from, to);
  const melody = melodyIn(tl, start, end);
  const notes = echoOfTune(melody, start, 3);
  if (notes.length < 2) return null;
  // the phrase starts at nought, so its chords move with it
  const offset = melody[0].t;
  const last = notes[notes.length - 1];
  const total = Math.max(4, Math.ceil((last.t + last.dur) / 4 - 1e-9) * 4);
  const spans = spansIn(harmony.events, offset, offset + total).map((s) => ({ ...s, t: s.t - offset }));
  const where = barsLabel(sheet, tl, chunk.from, to);
  const chords = list([...new Set(spans.map((s) => pretty(s.chord.symbol)))].slice(0, 4));
  return earCard(m, notes, {
    id: `ear:tune:${chunk.key}`,
    title: `${chunk.label} · echo the tune`,
    detail: `Hear this ${chunk.label} phrase (${where})${chords ? ` over ${chords}` : ""}, then play it back.`,
    why: `Anchored to ${chunk.label} (${where}): ${chords ? `hear how the melody sits over ${chords}.` : "a phrase of the tune itself, by ear."}`,
    where,
    ...(anchor ? { anchor } : {}),
  }, spans[0]?.scale, spans.length ? spans : "key");
}
