// The session on offer in the lobby and the settings, how long it is, and the next round after one is finished.

import { useMemo, useRef } from "react";
import { findCard, type Focus } from "../../song/deck";
import { LENGTH_MINUTES, LENGTHS, type SessionPlan } from "../../song/planner";
import type { SessionApi } from "../../song/useSession";
import { EMPTY_PLAN, planChosen, planNextRound, planSession, type PlanScope } from "./roomPlan";
import type { RoomDeck } from "./useRoomDeck";

export type RoomScope = "full" | "technique";

interface RoomPlanOptions {
  session: SessionApi;
  room: RoomDeck;
  tuneId: string;
  focus: Focus;
  scope: RoomScope;
  setScope(scope: RoomScope): void;
  /** A focused mode has a length in minutes; a full session is everything selected, short on time, or technique. */
  focusedLaunch: boolean;
  chosenCard: string | undefined;
  /** The plan is on screen: during an exercise, reading every tune's store after each note's save would be work nobody sees. */
  visible: boolean;
  skipSongs?: ReadonlySet<string>;
}

export function useRoomPlan({ session, room, tuneId, focus, scope, setScope, focusedLaunch, chosenCard, visible, skipSongs }: RoomPlanOptions) {
  const { store, finished, remaining, log, queue, pos } = session;
  const { deck, goal, scaleIds, isCurriculumHost } = room;
  const length = store.settings.length ?? "normal";
  const techniqueOnly = scope === "technique";
  const unavailable = Boolean(chosenCard?.startsWith("mel:passage:") && !deck.cards.some((card) => card.id === chosenCard));

  const planning: PlanScope = { deck, store, tuneId, focus, length, techniqueOnly, goal, scaleIds, skipSongs };
  const last = useRef<SessionPlan>(EMPTY_PLAN);
  const plan = useMemo<SessionPlan>(() => {
    if (!visible) return last.current;
    const chosen = findCard(deck.cards, chosenCard);
    if (chosen) return planChosen(chosen, store);
    if (unavailable) return { ...EMPTY_PLAN, why: "This passage is unavailable in the current arrangement. Choose it again in Songs." };
    return planSession(planning);
  }, [visible, chosenCard, deck, visible ? store : null, length, tuneId, goal, unavailable, focus, techniqueOnly, scaleIds, skipSongs]); // eslint-disable-line react-hooks/exhaustive-deps -- the store only matters while the plan is on screen
  last.current = plan;

  const next = useMemo<SessionPlan | null>(() => {
    if (!finished || (remaining ?? 0) > 0) return null;
    const played = new Set((log ?? []).filter((o) => o.result !== "skip").map((o) => o.id));
    if (queue?.[pos]) played.add(queue[pos]);
    return planNextRound(planning, played);
  }, [finished, remaining, log, queue, pos, deck, store, tuneId, focus, length, techniqueOnly, goal, scaleIds, skipSongs]); // eslint-disable-line react-hooks/exhaustive-deps -- `planning` is these

  const cycleLength = () => {
    if (focusedLaunch) session.updateSettings({ length: LENGTHS[(LENGTHS.indexOf(length) + 1) % LENGTHS.length] });
    else if (techniqueOnly) {
      setScope("full");
      session.updateSettings({ length: "normal" });
    } else if (length === "short" && !isCurriculumHost) setScope("technique");
    else session.updateSettings({ length: length === "short" ? "normal" : "short" });
  };
  const lengthLabel = focusedLaunch
    ? `Length · ${LENGTH_MINUTES[length]} min`
    : `Session · ${techniqueOnly ? "just technique" : length === "short" ? "short on time" : "everything selected"}`;

  return { plan, next, unavailable, cycleLength, lengthLabel };
}
