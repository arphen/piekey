// Melody: the learning plan's phrases, joins, sections, memory, whole tune and run-through, over the backing.
// The section cards of the other families hang from these.

import { buildPlan, type Step } from "../../tunes/learn";
import { parsePassageId, passageId, passageLabel, passageTimeline, validPassage } from "../../tunes/passage";
import { scaleFromKeySignature, type Scale } from "../harmony";
import { densityStartBpm } from "../technique";
import type { Card, Context } from "./card";
import { barsLabel, contextOf, sectionName, spanAt, type Chunk, type Material } from "./material";

const WHY: Partial<Record<Step["kind"], string>> = {
  hear: "The whole shape first, so every part learned after it has a place to go.",
  memory: "The page fades in steps; a clean pass schedules a later review.",
  join: "Seams are where tunes fall apart; this one crosses a seam.",
  tune: "Top to bottom, as you'd play it.",
};

/** What sounds under each of the tune's notes. */
function contextOfTune({ sheet, tl, spans, homeScale }: Material): Context[] {
  const scaleByBar: Scale[] = [];
  let scale = homeScale;
  for (const bar of sheet.bars) {
    if (bar.keyChange) scale = scaleFromKeySignature(bar.keyChange);
    scaleByBar.push(scale);
  }
  return tl.targets.map((x) => {
    const span = spanAt(spans, x.t);
    return span ? contextOf(span) : { chord: null, scale: scaleByBar[x.bar] ?? homeScale, next: null, roman: "" };
  });
}

export function melodyCards(m: Material): Card[] {
  const { sheet, tl, tempo } = m;
  const context = contextOfTune(m);
  const plan = buildPlan(sheet, tl);
  const out: Card[] = [];
  // Each step of the plan builds on the one before it, except the opening section's first two
  // chunks, which are both open so the first session can work through them before joining.
  // A memory card hangs off its section; hearing the tune through is met once and builds on nothing.
  let chain: string | undefined;
  let openingChunks = 0;
  const firstMelodySection = plan.find((s) => s.kind === "new")?.section;
  for (const step of plan) {
    const first = tl.targets.findIndex((x) => x.slot >= step.from);
    let last = -1;
    tl.targets.forEach((x, i) => {
      if (x.slot <= step.to) last = i;
    });
    if (first < 0 || last < first) continue;
    const id = `mel:${step.kind}:${step.from}-${step.to}`;
    const hear = step.kind === "hear";
    const isOpeningChunk = step.kind === "new" && step.section === firstMelodySection && openingChunks < 2;
    if (isOpeningChunk) openingChunks++;
    const needs = hear || isOpeningChunk ? undefined : chain;
    if (!hear && step.kind !== "memory") chain = id;
    out.push({
      ...m.base,
      id,
      family: "melody",
      kind: "melody",
      stage: 1,
      needs,
      ...(hear ? { once: true } : {}),
      group: step.section ? sectionName(step.section) : sheet.title,
      title: step.title,
      detail: step.detail,
      why: WHY[step.kind] ?? "With the band playing the chords, so you hear where each note sits.",
      where: barsLabel(sheet, tl, step.from, step.to),
      bpm: hear ? tempo : densityStartBpm(tl.targets.slice(first, last + 1), tempo),
      goalBpm: tempo,
      pass: step.pass,
      listen: step.listen,
      pace: step.read,
      memory: step.kind === "memory",
      view: "score",
      tl: m.withBand,
      from: step.from,
      to: step.to,
      first,
      last,
      steps: tl.targets.map(() => null),
      context,
      step,
    });
  }

  // the run-through: the whole tune once with the band, like playing it for someone. It opens once
  // the tune top to bottom has been played clean; a wrong note does not stop it.
  const whole = out.find((c) => c.step?.kind === "tune") ?? out[out.length - 1];
  if (whole && tl.targets.length) {
    out.push({
      ...m.base,
      id: "mel:run",
      family: "melody",
      kind: "melody",
      stage: 1,
      needs: whole.id,
      group: sheet.title,
      title: "Run-through",
      detail: "The whole tune once with the band, at the tempo it is heading for. Nothing stops for a wrong note.",
      why: "Getting through a wrong note without stopping is its own skill, and only a run-through trains it.",
      where: barsLabel(sheet, tl, 0, tl.slots.length - 1),
      bpm: Math.max(40, Math.round((tempo * 0.75) / 2) * 2),
      goalBpm: tempo,
      pass: 0.75,
      listen: false,
      pace: false,
      view: "score",
      tl: m.withBand,
      from: 0,
      to: tl.slots.length - 1,
      first: 0,
      last: tl.targets.length - 1,
      steps: tl.targets.map(() => null),
      context,
      run: true,
    });
  }
  return out;
}

/** The melody card a section's other exercises hang from. */
export const anchorFor = (melody: readonly Card[], ch: Chunk): Card | undefined =>
  melody.find((c) => c.step?.kind === "section" && c.from <= ch.to && c.to >= ch.from) ??
  melody
    .filter((c) => c.step && c.step.kind !== "hear" && c.step.kind !== "memory" && c.step.kind !== "tune" && c.from <= ch.to && c.to >= ch.from)
    .sort((a, b) => (Math.min(b.to, ch.to) - Math.max(b.from, ch.from)) - (Math.min(a.to, ch.to) - Math.max(a.from, ch.from)))[0] ??
  melody.find((c) => c.step?.kind === "tune");

/** Bars the player picked in Songs, by themselves. */
export function passageCard({ sheet, tl, opts, withBand, spans }: Material, melody: readonly Card[]): Card | null {
  const id = opts.passageFrom;
  const passage = parsePassageId(id);
  const source = melody.find((card) => card.step?.kind === "tune") ?? melody[0];
  if (!id || !passage || !source || !validPassage(tl, passage) || passageId(sheet, passage) !== id) return null;
  const { start, end } = passage;
  const selected = passageTimeline(sheet, withBand, passage);
  const inside = selected.targets.flatMap((target, i) => (target.slot >= start && target.slot <= end ? [i] : []));
  if (!inside.length) return null;

  const fromBar = tl.slots[start].bar;
  const [first, last] = [fromBar, tl.slots[end].bar].map((bar) => sheet.barNumbers[bar] ?? String(bar + 1));
  const straight = tl.slots.slice(start, end + 1).every((slot, i) => slot.bar === fromBar + i);
  const bars = start === end ? `Bar ${first}` : straight ? `Bars ${first}–${last}` : `Bar ${first} → bar ${last}`;
  return {
    ...source,
    id,
    title: `${bars} · playing order ${start + 1}${end === start ? "" : `–${end + 1}`}`,
    where: passageLabel(sheet, tl, passage),
    detail: "Your selected bars, at your own pace and then in time.",
    why: "Keep this exact passage together, including its rests and returns.",
    from: start,
    to: end,
    first: inside[0],
    last: inside[inside.length - 1],
    tl: selected,
    step: undefined,
    needs: undefined,
    memory: false,
    run: false,
    listen: false,
    pace: true,
    context: selected.targets.map((target) => {
      const span = spanAt(spans, target.t);
      return span ? contextOf(span) : null;
    }),
  };
}
