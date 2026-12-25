// Scales: per key centre, its parent scales on the tonic. Notes first (the run), then the same notes on other
// grids and in melodic patterns; each step opens once the one before it is clean.

import { mod } from "../../musicTheory";
import { makeScale, parseChord, pretty, spellIn, type Scale } from "../harmony";
import { scaleLine, type LineNote, type ScaleDrill } from "../lines";
import { findShape, shapeFrets, shapeLine, shapeWindow, variantId, type ShapeOption } from "../scaleShapes";
import { bandOver, onItsOwn, stepsFor } from "./backing";
import { KIND_LABEL, type Card, type Context, type Rhythm } from "./card";
import type { Material } from "./material";
import { capital, list } from "./text";

const TRIAD_Q: Record<string, string> = { "4,7": "", "3,7": "m", "3,6": "°", "4,8": "+" };
const SEVENTH_Q: Record<string, string> = { "4,7,11": "Δ7", "4,7,10": "7", "3,7,10": "m7", "3,6,10": "ø7", "3,6,9": "°7", "3,7,11": "m(Δ7)", "4,8,11": "Δ7♯5" };

function diatonicChords(scale: Scale, size: 3 | 4): string {
  return scale.pcs
    .map((pc, i) => {
      const ivs = [2, 4, 6].slice(0, size - 1).map((k) => mod(scale.pcs[(i + k) % 7] - pc));
      return scale.names[i] + ((size === 3 ? TRIAD_Q : SEVENTH_Q)[ivs.join(",")] ?? "?");
    })
    .join(" ");
}

function scaleWhy(drill: ScaleDrill, scale: Scale, chords: string[], natural: Scale | null): string {
  const used = list(chords.slice(0, 4).map(pretty));
  switch (drill) {
    case "run":
      if (natural && scale.kind !== "naturalMinor") {
        const raised = scale.names.filter((_, i) => !natural.pcs.includes(scale.pcs[i]));
        const lowered = natural.names.filter((_, i) => !scale.pcs.includes(natural.pcs[i]));
        return `${list(raised)} instead of ${list(lowered)}: what ${used || "the dominant"} ${chords.length > 1 ? "need" : "needs"}. Everything else stays.`;
      }
      if (scale.kind === "naturalMinor") return `Home for ${used}. Same notes as ${makeScale(mod(scale.root + 3), "major", undefined).names[0]} major, centred on ${scale.names[0]}.`;
      return `The notes of ${chords.length > 4 ? `${chords.slice(0, 4).map(pretty).join(", ")} and more` : used}.`;
    case "thirds":
      return "Every pair is the bottom of a chord in the key: thirds are the sound of its harmony.";
    case "triads":
      return `The key's triads in one position: ${diatonicChords(scale, 3)}.`;
    default:
      return `Its 7th chords, the ones jazz is built on: ${diatonicChords(scale, 4)}.`;
  }
}

/** What a scale exercise in the deck's own position does. */
function drillDetail(drill: ScaleDrill, tonic: string): string {
  switch (drill) {
    case "run": return `From the lowest ${tonic} up to the top of the position, down to its lowest note and back to ${tonic}.`;
    case "thirds": return "In thirds from the tonic, up and back down.";
    case "triads": return "Each degree's triad up the scale in triplets, then down.";
    default: return "Each degree's 7th chord, 1-3-5-7, up the scale and back down.";
  }
}

/** What a scale exercise in a chosen shape does: where it turns round, in the scale's own spelling. */
function shapeDetail(drill: ScaleDrill, scale: Scale, option: ShapeOption, notes: LineNote[]): string {
  const name = (midi: number) => spellIn(scale, midi);
  const midis = notes.map((n) => n.midi);
  const top = name(Math.max(...midis));
  const low = Math.min(...midis);
  const start = name(midis[0]);
  const below = low < midis[0] ? `, down to ${name(low)}` : "";
  const span = Math.max(...midis) - midis[0];
  const where = option.own ? "where you played it" : `in the ${option.label}`;
  if (option.own && drill === "run") return `Your own version: ${start} up to ${top}${below} and back, as you played it.`;
  const what = drill === "run" ? "" : drill === "thirds" ? "In thirds: " : drill === "triads" ? "Each degree's triad: " : "Each degree's 7th chord: ";
  const route = top === start && !below ? `${span >= 24 ? "two octaves" : "an octave"} root to root, up and back down to ${start}` : `${start} up to ${top}${below} and back to ${start}`;
  return capital(`${what}${route}, ${where}.`);
}

/** A scale's exercises in the order they open: the notes, then other grids and melodic patterns. */
const SCALE_STAGES: { drill: ScaleDrill; rhythm?: Rhythm; needs?: string }[] = [
  { drill: "run" },
  { drill: "run", rhythm: "quarters", needs: "run" },
  { drill: "thirds", needs: "run" },
  { drill: "run", rhythm: "triplets", needs: "run" },
  { drill: "triads", needs: "thirds" },
  { drill: "run", rhythm: "sixteenths", needs: "run:triplets" },
  { drill: "sevenths", needs: "triads" },
];

/** Other divisions of the beat, each at a click that keeps the notes per minute sensible. */
const RHYTHMS: Record<Rhythm, { beats: number; label: string; count: string; bpm: number; goal: number }> = {
  quarters: { beats: 1, label: "quarter notes", count: "one", bpm: 84, goal: 144 },
  triplets: { beats: 1 / 3, label: "triplets", count: "three", bpm: 52, goal: 88 },
  sixteenths: { beats: 1 / 4, label: "16ths", count: "four", bpm: 44, goal: 76 },
};

export function scaleCards(m: Material): Card[] {
  const out: Card[] = [];
  for (const centre of m.harmony.centres) {
    const scales = centre.scales.filter((s) => s.scale.root === centre.key.tonic && s.beats >= 4).slice(0, 2);
    const natural = scales.find((s) => s.scale.kind === "naturalMinor")?.scale ?? null;
    const tonicChord = parseChord(centre.key.tonicName + (centre.key.mode === "minor" ? "m" : ""))!;
    const built = new Map<string, string>(); // each exercise's ID in the shape chosen for it
    for (const stage of SCALE_STAGES)
      for (const { scale, chords } of scales) {
        const { drill, rhythm } = stage;
        const beats = rhythm ? RHYTHMS[rhythm].beats : undefined;
        const baseId = `scale:${scale.id}:${drill}${rhythm ? `:${rhythm}` : ""}`;
        // a shape chosen for this exercise, when it can be played there; else the deck's own line
        const chosen = m.opts.shapes ? findShape(scale, m.opts.shapes, m.opts.shapes.chosen[baseId] ?? "") : null;
        const shaped = chosen ? shapeLine(drill, scale, chosen, beats) : [];
        const option: ShapeOption | null = shaped.length ? chosen : null;
        const cw = (option && shapeWindow(option)) || m.window;
        const notes = option ? shaped : scaleLine(drill, scale, m.window, beats);
        if (!notes.length) continue;
        const id = variantId(baseId, option?.id ?? "");
        built.set(baseId, id);
        const needBase = stage.needs ? `scale:${scale.id}:${stage.needs}` : undefined;
        const ctx: Context = { chord: tonicChord, scale, next: null, roman: centre.key.mode === "minor" ? "i" : "I" };
        const plain = rhythm ? `${scale.name} · ${RHYTHMS[rhythm].label}` : drill === "run" ? scale.name : `${scale.name} · ${KIND_LABEL[drill].toLowerCase()}`;
        out.push({
          ...m.base,
          p: cw.p,
          id,
          base: baseId,
          shape: option?.id ?? "",
          family: "scales",
          kind: drill,
          stage: 2,
          rhythm,
          needs: needBase ? built.get(needBase) ?? needBase : undefined,
          group: centre.key.name,
          title: option ? `${plain} · ${option.label}` : plain,
          detail: option ? shapeDetail(drill, scale, option, notes) : rhythm ? `The same run, ${RHYTHMS[rhythm].count} note${rhythm === "quarters" ? "" : "s"} to the click.` : drillDetail(drill, scale.names[0]),
          why: rhythm ? "Same notes on another grid: the picking hand divides the beat." : scaleWhy(drill, scale, chords, scale.kind === "naturalMinor" ? null : natural),
          where: option ? `${option.label} · ${shapeFrets(scale, option)}` : m.where,
          bpm: rhythm ? RHYTHMS[rhythm].bpm : drill === "triads" ? 60 : drill === "sevenths" ? 63 : 72,
          goalBpm: rhythm ? RHYTHMS[rhythm].goal : drill === "triads" ? 100 : 116,
          pass: 0.85,
          click: true,
          ...onItsOwn(notes, (beats) => bandOver([{ chord: tonicChord, t: 0, dur: beats }])),
          steps: stepsFor(notes, cw, 0),
          context: notes.map(() => ctx),
        });
      }
  }
  return out;
}
