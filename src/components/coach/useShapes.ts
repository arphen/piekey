// Where on the neck a scale exercise is played. Chosen from the card or the guitar menu, or played: a whole
// pass of the scale that is not the score is offered as a shape of its own.

import { useMemo, useState } from "react";
import type { InputApi } from "../../listen/useInput";
import { today } from "../../song/leitner";
import { assignNoteKeys, commandMidis } from "../../song/notekeys";
import { knownLine, placeOwn, variantId, type ShapeBook } from "../../song/scaleShapes";
import { chooseShape, keepOwnShape } from "../../song/shapeBook";
import { useHeardPass } from "../../song/useHeardPass";
import type { SessionApi } from "../../song/useSession";
import { playableShapes } from "./shared";

export function useShapes(input: InputApi, session: SessionApi, shapeBook: ShapeBook, uncovered: boolean) {
  const { card } = session;
  const shapes = useMemo(() => (card ? playableShapes(card, shapeBook) : []), [card, shapeBook]);
  const current = shapes.findIndex((o) => o.id === (card?.shape ?? ""));
  const pick = (shapeId: string) => {
    if (!card?.base || card.spot) return;
    chooseShape(card.base, shapeId);
    session.swap(card.id, variantId(card.base, shapeId));
  };
  const cycle = () => {
    if (shapes.length > 1) pick(shapes[(current + 1) % shapes.length].id);
  };

  const scale = card?.family === "scales" ? card.context[card.first]?.scale ?? null : null;
  const listening = Boolean(scale && card?.kind === "run" && !card.spot) && uncovered && !session.paused && (session.phase === "pace" || session.phase === "time");
  const { keys } = session;
  const reserved = useMemo(() => new Set(Object.values(keys).filter((m): m is number => m !== null)), [keys]);
  const heard = useHeardPass(input, listening, scale?.pcs ?? null, reserved, `${session.pos}:${card?.id ?? ""}`);
  const unknown = useMemo(() => {
    if (!heard || !card || !scale) return null;
    const lines = [card.tl.targets.slice(card.first, card.last + 1).map((t) => t.midi), ...(shapeBook.own[scale.id] ?? []).map((o) => o.notes)];
    return knownLine(heard, lines) ? null : heard;
  }, [heard, card, scale, shapeBook]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const offer = unknown && dismissed !== unknown.join(",") ? unknown : null;
  const keepKey = useMemo(() => (offer && card ? assignNoteKeys(["keep"], [...commandMidis(card), ...reserved], { keep: [78, 73, 47] }).keep : null), [offer, card, reserved]);
  const keep = () => {
    if (!offer || !card?.base || !scale) return;
    const id = keepOwnShape(scale.id, offer, placeOwn(offer, card.p), today());
    chooseShape(card.base, id);
    session.swap(card.id, variantId(card.base, id));
  };
  return { shapes, label: shapes[current]?.label ?? "Default", pick, cycle, offer, keepKey, keep, dismiss: () => { if (offer) setDismissed(offer.join(",")); } };
}

export type Shapes = ReturnType<typeof useShapes>;
