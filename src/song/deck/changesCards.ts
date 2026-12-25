// Over the changes, per section of the tune and per cadence: arpeggios, guide tones, arpeggio chains, shell
// voicings, comping and improvising.

import { mod } from "../../musicTheory";
import type { Target, Timeline } from "../../tunes/order";
import type { Window } from "../fingering";
import { makeScale, pretty, romanOf, spellIn, type Cadence, type Chord } from "../harmony";
import { arpLine, chainLine, guideLine, type LineNote, type Span } from "../lines";
import { voiceChords, type Voicing } from "../voicings";
import { bandOver, bassLine, slotAt, stepsFor, synthSlots, toTargets } from "./backing";
import { KIND_LABEL, type Card, type Kind } from "./card";
import { barsLabel, contextOf, melodyIn, spanAt, spansIn, timeOf, type Chunk, type Material, type Spanned } from "./material";
import { anchorFor } from "./melodyCards";
import { capital, list } from "./text";

/** The stretch an exercise covers: a section on the tune's own timeline, or a cadence looped by itself. */
interface Place {
  id: string;
  group: string;
  where: string;
  from: number; // slots
  to: number;
  goalBpm: number;
  /** The melody card a section hangs from; a cadence has none. */
  anchor?: string;
  spans: Spanned[];
  slots: Timeline["slots"];
  total: number;
}

/** What plays under a line, under the chords, and under comping. */
interface Backing {
  line: Pick<Timeline, "comp" | "bass">;
  chords: Pick<Timeline, "comp" | "bass" | "guide">;
  comping: Pick<Timeline, "comp" | "bass" | "guide">;
}

type LineKind = "arps" | "guides" | "chain";
type CompStyle = keyof typeof COMP;

const present = (card: Card | null): card is Card => card !== null;
const under = (place: Place) => (place.anchor ? `Under ${place.group} (${place.where}): ` : "");
const chordNames = (spans: readonly Span[]) => [...new Set(spans.map((s) => pretty(s.chord.symbol)))];

/** The part every card of a place shares. */
function placed(m: Material, place: Place, targets: Target[], band: Pick<Timeline, "comp" | "bass" | "guide">) {
  return {
    ...m.base,
    stage: 2 as const,
    ...(place.anchor ? { anchor: place.anchor } : {}),
    group: place.group,
    where: place.where,
    goalBpm: place.goalBpm,
    tl: { slots: place.slots, total: place.total, targets, ...band },
    from: place.from,
    to: place.to,
    first: 0,
    last: targets.length - 1,
  };
}

// ---------- a line over the changes ----------

const LINES: Record<LineKind, { play: (spans: Spanned[], w: Window) => LineNote[]; detail: string; bpm: number; pass: number }> = {
  arps: { play: arpLine, detail: "each chord as it arrives — 1-3-5-7 from its root, up and back down, in 8ths.", bpm: 60, pass: 0.8 },
  guides: { play: guideLine, detail: "the 3rd and 7th of each chord, each moving to the closest one of the next chord.", bpm: 72, pass: 0.8 },
  chain: { play: chainLine, detail: "unbroken 8ths on chord tones only. At every change, a step to the nearest note of the new chord.", bpm: 56, pass: 0.75 },
};

function lineWhy(kind: LineKind, place: Place, notes: LineNote[]): string {
  const { spans } = place;
  if (kind === "arps") return `${under(place)}${spans.length} chord${spans.length === 1 ? "" : "s"} under your fingers: ${list(chordNames(spans).slice(0, 6))}.`;
  if (kind === "chain") return capital(`${under(place)}this is how a line walks through the changes instead of restarting at every chord.`);
  const [first] = spans;
  const second = spans.find((s) => s.chord.symbol !== first.chord.symbol);
  const before = second && notes.find((n) => n.t < second.t);
  const after = second && notes.find((n) => n.t >= second.t - 1e-6);
  const example = before && after ? ` ${spellIn(first.scale, before.midi)} → ${spellIn(second.scale, after.midi)} from ${pretty(first.chord.symbol)} to ${pretty(second.chord.symbol)}.` : "";
  return capital(`${under(place)}the 3rd and 7th say which chord it is; between chords they move by step.${example}`);
}

function lineCard(m: Material, kind: LineKind, place: Place, { line }: Backing): Card | null {
  const { spans, slots } = place;
  const { play, detail, bpm, pass } = LINES[kind];
  const notes = play(spans, m.window);
  if (notes.length < 3) return null;
  return {
    ...placed(m, place, toTargets({ slots }, notes), line),
    id: `${place.id}:${kind}`,
    family: "harmony",
    kind,
    title: `${place.group} · ${KIND_LABEL[kind].toLowerCase()}`,
    detail: capital(`${under(place)}${detail}`),
    why: lineWhy(kind, place, notes),
    bpm,
    ...(kind === "guides" ? { goalBpm: Math.max(90, place.goalBpm) } : {}),
    pass,
    listen: true,
    steps: stepsFor(notes, m.window, slots[place.from].start),
    context: notes.map((n) => contextOf(spanAt(spans, n.t) ?? spans[spans.length - 1])),
  };
}

// ---------- chords ----------

const strum = (index: number, slot: number, slots: Timeline["slots"], at: { t: number; dur: number }, chord: Chord, { midis }: Voicing, strike?: true): Target => ({
  midi: midis[midis.length - 1],
  notes: [index],
  bar: slots[slot].bar,
  slot,
  ...at,
  chord: { required: chord.required, clash: chord.clash, voicing: midis, ...(strike ? { strike } : {}) },
});

function voicingCard(m: Material, place: Place, { chords }: Backing): Card {
  const { spans, slots, group } = place;
  const voicings = voiceChords(spans.map((s) => s.chord), m.window);
  const targets = spans.map(({ chord, t, dur }, i) => strum(i, slotAt({ slots }, t), slots, { t, dur }, chord, voicings[i]));
  return {
    ...placed(m, place, targets, chords),
    id: `${place.id}:voicings`,
    family: "chords",
    kind: "voicings",
    title: `${group} · voicings`,
    detail: capital(`${under(place)}each chord strummed as it comes — at your own pace first, then in time under the melody.`),
    why: capital(`${under(place)}shells (root, 3rd and 7th) hold the harmony of ${group}. Hear the melody sit on top of them.`),
    bpm: Math.min(72, m.tempo),
    pass: 0.7,
    listen: true,
    view: "chords",
    steps: targets.map(() => null),
    context: spans.map(contextOf),
    voicings,
  };
}

/** Moments in every bar of a place, with the chord sounding there. */
function beatsIn({ spans, slots, from, to }: Place, beatsOf: (beats: number) => readonly number[]): { t: number; slot: number; left: number; span: Spanned }[] {
  return slots.slice(from, to + 1).flatMap((bar, i) => beatsOf(bar.beats).flatMap((beat) => {
    const span = beat < bar.beats ? spanAt(spans, bar.start + beat) : undefined;
    return span ? [{ t: bar.start + beat, slot: from + i, left: bar.beats - beat, span }] : [];
  }));
}

// Comping: the same shapes struck on a rhythm, with the bass; every hit must be struck again, not left
// ringing. Two and four first (the hi-hat's beats), then the Charleston (one, and of two).
const COMP = {
  comp24: { beats: [1, 3], label: "on 2 and 4", detail: "Each chord short on beats 2 and 4, where the hi-hat is.", needs: "voicings" },
  charleston: { beats: [0, 1.5], label: "Charleston", detail: "Every bar: on one, then on the and of two. Short.", needs: "comp24" },
} as const;

function compCard(m: Material, style: CompStyle, place: Place, { comping }: Backing): Card | null {
  const { spans, slots, group, where } = place;
  const { beats, label, detail, needs } = COMP[style];
  const voiced = voiceChords(spans.map((s) => s.chord), m.window);
  const hits = beatsIn(place, () => beats).map((hit) => ({ ...hit, voicing: voiced[spans.indexOf(hit.span)] }));
  if (hits.length < 2) return null;
  const targets = hits.map(({ t, slot, span, voicing }, i) => strum(i, slot, slots, { t, dur: 0.5 }, span.chord, voicing, true));
  return {
    ...placed(m, place, targets, comping),
    id: `${place.id}:${style}`,
    family: "chords",
    kind: "comping",
    needs: `${place.id}:${needs}`,
    title: `${group} · comping ${label}`,
    detail: place.anchor ? `Behind ${group} (${where}): ${detail.charAt(0).toLowerCase()}${detail.slice(1)}` : detail,
    why: place.anchor
      ? `Anchored to ${group} (${where}): comp the shapes you know in time with the bass.`
      : "Most of a tune is played behind the melody. The shapes you know, now in time with the bass.",
    bpm: Math.min(80, m.tempo),
    pass: 0.7,
    listen: true,
    pace: false, // the shapes were learnt at your own pace on the voicings card
    click: true,
    view: "chords",
    steps: targets.map(() => null),
    context: hits.map((hit) => contextOf(hit.span)),
    voicings: hits.map((hit) => hit.voicing),
  };
}

// ---------- improvising ----------

/**
 * Improvisation proposals over known sections: nothing written, any notes; on strong beats (one and three) a
 * note of the sounding chord counts as landed. Unlocks directly from the section's melody card (falling back to
 * guide tones when no melody section exists), followed by a concrete motif / call-and-response proposal
 * grounded in that section's changes.
 */
function improvCards(m: Material, place: Place, { line }: Backing): Card[] {
  const { spans, group, where } = place;
  const strong = beatsIn(place, (beats) => (beats >= 4 ? [0, 2] : [0]));
  if (strong.length < 4) return [];
  const { low } = m.window;
  const targets = strong.map(({ t, slot, left, span }): Target => ({
    midi: low + mod(span.chord.root - low), // the root in the position, for the page
    notes: [],
    bar: place.slots[slot].bar,
    slot,
    t,
    dur: Math.min(2, left),
    any: span.chord.pcs,
  }));
  const chords = list(chordNames(spans).slice(0, 4));
  const [first] = spans;
  const opening = pretty(first.chord.symbol);
  const second = spans.find((s) => s.chord.symbol !== first.chord.symbol);
  const guides = [first.chord.third, first.chord.seventh].flatMap((iv) => (iv === null ? [] : [spellIn(first.scale, first.chord.root + iv)]));
  const hint = guides.length ? ` (try ${guides.join(" or ")} on ${opening})` : "";
  const motif = second
    ? `Play a 2-bar motif over ${opening}, then answer it into ${pretty(second.chord.symbol)} by enclosing a 3rd or 7th from a step above and below.`
    : `State a 3–4 note motif on ${opening}, rest a beat, then answer it with a rhythmic variation landing on a chord tone.`;

  const core: Card = {
    ...placed(m, place, targets, line),
    id: `${place.id}:improv`,
    family: "harmony",
    kind: "improv",
    stage: 3,
    needs: place.anchor ?? `${place.id}:guides`,
    proposal: `Land chord tones of ${chords} on beats 1 and 3${hint}; leave space between phrases.`,
    title: `${group} · improvise`,
    detail: `Over ${group} (${where}): any notes, any rhythm — land a chord tone of ${chords} on beats 1 and 3${hint}.`,
    why: place.anchor
      ? `You know the ${group} melody — now shape your own line over ${chords}. Chord tones on strong beats make it sound like the changes.`
      : "Scales and arpeggios are there to make lines up with. A chord tone on the strong beats is what makes a line sound like the changes.",
    bpm: Math.min(80, m.tempo),
    pass: 0.6,
    pace: false,
    click: true,
    view: "improv",
    steps: targets.map(() => null),
    context: strong.map((beat) => contextOf(beat.span)),
  };
  return [core, {
    ...core,
    id: `${place.id}:improv-motif`,
    needs: core.id,
    proposal: motif,
    title: `${group} · motif & answer`,
    detail: motif,
    why: `Call-and-response turns ${group} (${where}) into real phrasing: repeat a short rhythmic idea and steer its landing note through ${chords}.`,
    bpm: Math.min(84, m.tempo),
  }];
}

// ---------- where they come from ----------

function sectionCards(m: Material, chunk: Chunk, anchor: string | undefined): Card[] {
  const { sheet, tl, harmony, tempo } = m;
  const { from, to } = chunk;
  const [start, end] = timeOf(tl, from, to);
  const spans = spansIn(harmony.events, start, end);
  if (!spans.length) return [];
  const place: Place = { id: `sec:${chunk.key}`, group: chunk.label, where: barsLabel(sheet, tl, from, to), from, to, goalBpm: tempo, anchor, spans, slots: tl.slots, total: tl.total };
  // the tune's band under a line; under the player's chords only the bass, with the melody on top
  const behind = { comp: [], bass: bassLine(spans), guide: melodyIn(tl, start, end) };
  const backing: Backing = { line: m.band, chords: behind, comping: behind };
  return [
    lineCard(m, "arps", place, backing),
    lineCard(m, "guides", place, backing),
    voicingCard(m, place, backing),
    compCard(m, "comp24", place, backing),
    compCard(m, "charleston", place, backing),
    lineCard(m, "chain", place, backing),
    ...improvCards(m, place, backing),
  ].filter(present);
}

/** A cadence of the tune, looped on its own: | ii | V | I | I |  or  | V | V | I | I | */
function cadenceCards(m: Material, cadence: Cadence): Card[] {
  const { sheet, harmony, tempo } = m;
  const spans = cadenceSpans(cadence);
  const total = 16;
  const slots = synthSlots(total);
  const bars = [...new Set(cadence.where.map((i) => sheet.barNumbers[harmony.events[i].bar] ?? String(harmony.events[i].bar + 1)))];
  const place: Place = {
    id: `cad:${cadence.id}`,
    group: cadence.label,
    where: `${cadence.chords.map((c) => pretty(c.symbol)).join(" ")} · bar${bars.length > 1 ? "s" : ""} ${bars.slice(0, 4).join(", ")}`,
    from: 0,
    to: slots.length - 1,
    goalBpm: Math.max(tempo, 100),
    spans,
    slots,
    total,
  };
  const band = bandOver(spans);
  const backing: Backing = { line: band, chords: { ...band, guide: [] }, comping: { comp: [], bass: band.bass } };
  const times = `${cadence.label} comes ${cadence.where.length === 1 ? "once" : `${cadence.where.length} times`} in the tune.`;
  return [
    lineCard(m, "arps", place, backing),
    lineCard(m, "guides", place, backing),
    voicingCard(m, place, backing),
    compCard(m, "comp24", place, backing),
    compCard(m, "charleston", place, backing),
  ].filter(present).map((card) => ({
    ...card,
    why: `${times} ${card.kind === "comping" ? "Struck in time, the change has to be ready before the beat." : card.why}`,
    ...(card.kind === "voicings" ? { detail: "The cadence round and round: at your own pace first, then in time over the bass." } : {}),
  }));
}

function cadenceSpans({ chords: [a, b, c], key, form }: Cadence): Spanned[] {
  const minor = key.mode === "minor";
  const home = makeScale(key.tonic, minor ? "harmonicMinor" : "major", key.tonicName);
  const natural = makeScale(key.tonic, "naturalMinor", key.tonicName);
  const scaleOf = (chord: Chord) => [home, natural].find((scale) => chord.pcs.every((pc) => scale.pcs.includes(pc))) ?? makeScale(key.tonic, "melodicMinor", key.tonicName);
  // two bars a chord in a V–I: a line plays its bar, then rests on the root, so each change has room to be heard
  const steps: [Chord, number][] = form === "ii-V-I" ? [[a, 4], [b, 4], [c, 8]] : [[a, 8], [b, 8]];
  let t = 0;
  return steps.map(([chord, dur], i) => {
    const span: Spanned = { chord, t, dur, scale: scaleOf(chord), next: steps[(i + 1) % steps.length][0], roman: romanOf(chord, key.tonic) };
    t += dur;
    return span;
  });
}

/** In the order they are introduced: along the tune, and in each section small to big, its cadences on their own first. */
export function changesCards(m: Material, melody: readonly Card[]): Card[] {
  const { harmony, chunks } = m;
  let waiting = harmony.cadences.map((cadence) => ({ at: harmony.events[cadence.where[0]].slot, cards: cadenceCards(m, cadence) }));
  const out: Card[] = [];
  for (const chunk of chunks) {
    const section = sectionCards(m, chunk, anchorFor(melody, chunk)?.id);
    // each cadence joins where it first turns up
    const here = waiting.filter(({ at }) => at >= chunk.from && at <= chunk.to);
    const cadences = here.flatMap(({ cards }) => cards);
    waiting = waiting.filter((cadence) => !here.includes(cadence));
    const pick = (cards: Card[], ...kinds: Kind[]) => kinds.flatMap((kind) => cards.filter((card) => card.kind === kind));
    out.push(
      ...cadences.filter((card) => card.kind !== "voicings" && card.kind !== "comping"),
      ...pick(section, "arps", "guides"),
      ...pick(cadences, "voicings"),
      ...pick(section, "voicings"),
      ...pick(cadences, "comping"),
      ...pick(section, "comping", "chain", "improv"),
    );
  }
  return [...out, ...waiting.flatMap(({ cards }) => cards)];
}
