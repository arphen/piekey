// What a session in the practice room consists of: planned from everything the player has done, or built
// around one exercise they asked for.

import { latencyMeasured } from "../../audio/latency";
import { carriedIn, loadCarry } from "../../song/carry";
import { findCard, type Card, type Deck, type Focus } from "../../song/deck";
import { buildFreePlayInsights } from "../../song/freeAnalysis";
import type { Goal } from "../../song/goals";
import { allStores, isExcluded, loadStores, today, type Store } from "../../song/leitner";
import { cardSeconds, LENGTH_MINUTES, loadArc, planBlocks, planCurriculum, type Length, type SessionPlan } from "../../song/planner";
import { allAttempts, buildProfile } from "../../song/profile";

type Blocks = SessionPlan["blocks"];

export const EMPTY_PLAN: SessionPlan = { ids: [], blocks: [], minutes: 0, why: "", arc: null };

/** Everything planning looks at, besides what is stored. */
export interface PlanScope {
  deck: Deck;
  store: Store;
  tuneId: string;
  focus: Focus;
  length: Length;
  /** Narrowed to technique in the lobby of a full session: its own length applies. */
  techniqueOnly: boolean;
  goal: Goal | null;
  scaleIds: readonly string[];
  skipSongs?: ReadonlySet<string>;
}

const planMinutes = ({ techniqueOnly, length }: PlanScope) => (techniqueOnly ? LENGTH_MINUTES.normal : LENGTH_MINUTES[length]);

/** The player across every tune: what the planners decide from. */
function playerToday() {
  const day = today();
  return { day, profile: buildProfile(allAttempts(allStores()), day, latencyMeasured()), arc: loadArc(), freeInsights: buildFreePlayInsights(day) };
}

/** The whole curriculum (every selected item is played and the length follows from it), or one focus in so many minutes. */
export function planSession(scope: PlanScope): SessionPlan {
  const { deck, store, tuneId, focus, length, goal, scaleIds, skipSongs } = scope;
  const { day, ...player } = playerToday();
  return focus === "all"
    ? planCurriculum(deck, store, day, { tuneId, short: length === "short", carry: carriedIn(deck, loadCarry()), goal, scaleIds, skipSongs, ...player })
    : planBlocks(deck, store, day, { minutes: planMinutes(scope), tuneId, goal, ...player });
}

/** Another round after a finished one: what has not just been played, as long as there is any. */
export function planNextRound(scope: PlanScope, played: ReadonlySet<string>): SessionPlan {
  const { deck, store, tuneId, focus, length, goal, scaleIds, skipSongs } = scope;
  const { day, ...player } = playerToday();
  if (focus === "all") {
    const opts = { tuneId, short: length === "short", goal, scaleIds, skipSongs, ...player };
    const fresh = planCurriculum(deck, store, day, { ...opts, avoid: played });
    return fresh.ids.length ? fresh : planCurriculum(deck, store, day, opts);
  }
  const opts = { minutes: planMinutes(scope), tuneId, goal, ...player };
  const fresh = planBlocks(deck, store, day, { ...opts, exclude: played });
  return fresh.ids.length ? fresh : planBlocks(deck, store, day, opts);
}

const withFollower = (card: Card) => [card.id, ...(card.followedBy ? [card.followedBy] : [])];

/** One exercise chosen before the room opened: that, and the phrase its rhythm belongs to. */
export function planChosen(card: Card, store: Store): SessionPlan {
  const ids = withFollower(card);
  const minutes = Math.max(1, Math.ceil(ids.length * cardSeconds(store)[card.family] / 60));
  return { ids, blocks: [{ role: "focus", cards: ids, minutes }], minutes, why: card.followedBy ? "Rhythm, then the phrase" : "Selected exercise", arc: null };
}

/** The room opened straight into one exercise: alone if it is a whole tune or a passage, else with a session behind it. */
export function planDirect(scope: Omit<PlanScope, "store" | "length">, cardId: string | undefined, tuneIds: readonly string[]): Pick<SessionPlan, "ids" | "blocks"> | null {
  const { deck } = scope;
  const card = findCard(deck.cards, cardId);
  if (!card) return null;
  if (card.once || card.run || card.step?.kind === "tune" || card.followedBy || card.id.startsWith("mel:passage:")) {
    const ids = withFollower(card);
    return { ids, blocks: oneExercise(ids) };
  }
  const store = loadStores([...tuneIds]);
  const planned = planSession({ ...scope, store, length: store.settings.length ?? "normal" });
  const rest = planned.ids.filter((id) => id !== card.id);
  for (const id of rest.length ? [] : deck.intro) {
    const other = deck.cards.find((entry) => entry.id === id);
    if (id === card.id || !other || other.once || isExcluded(store.cards[id])) continue;
    rest.push(id);
    if (rest.length >= 3) break;
  }
  return { ids: [card.id, ...rest], blocks: startWith(card.id, rest.length ? planned.blocks : []) };
}

export const oneExercise = (cards: string[]): Blocks => [{ role: "focus", cards, minutes: 2 }];

/** The session's blocks with this exercise first. */
export const startWith = (id: string, blocks: Blocks): Blocks => [
  ...oneExercise([id]),
  ...blocks.map((block) => ({ ...block, cards: block.cards.filter((other) => other !== id) })).filter((block) => block.cards.length),
];

/** A session about time plays its focus with gaps in the band. */
export function gapsIn({ arc, blocks }: SessionPlan): ReadonlySet<string> {
  const onTime = arc && ["rushing", "dragging", "unsteady"].includes(arc.cls);
  return new Set(onTime ? blocks.find((block) => block.role === "focus")?.cards ?? [] : []);
}
