import type { Card, Deck, Family } from "./deck";
import { getStoredItem, removeStoredItem, setStoredItem } from "../storage";
import { GLUE, isShared } from "./ids";
import { chronologicalAttempts, isExcluded, planSession, unlocked, waiting, type Store } from "./leitner";
import { techniqueFamily } from "./technique";
import type { Axis, MistakeClass, SkillProfile, Weakness } from "./profile";
import { familyOf } from "./stats";
import { GOAL_LABELS, goalProgress, type Goal } from "./goals";
import type { FreePlayInsights } from "./freeAnalysis";

// A session with a shape, as a teacher would plan it: hands first (a key- and position-anchored
// warm-up), then the one thing most worth working on (the focus), an in-key pattern-breaker /
// reset between heavy melody work, what the box says is due (review), and something to play
// (music). The focus comes from the player's profile and holds for days (an arc) until the
// mistake behind it has shrunk. The plan fills minutes, not a number of cards: how long each kind
// of exercise takes is read off the player's own history.

export type Length = "short" | "normal" | "long";
export const LENGTHS: Length[] = ["short", "normal", "long"];
export const LENGTH_MINUTES: Record<Length, number> = { short: 10, normal: 25, long: 45 };

export type Role = "carry" | "warmup" | "focus" | "review" | "side" | "music";
export const ROLE_LABEL: Record<Role, string> = {
  carry: "From last time",
  warmup: "Warm-up",
  focus: "Focus",
  review: "Review",
  side: "Side study",
  music: "Music",
};

export interface Block {
  role: Role;
  cards: string[];
  minutes: number;
}

export interface Arc {
  cls: MistakeClass;
  start: string; // day it began
  strength: number; // how strong the mistake was then
}

export interface SessionPlan {
  blocks: Block[];
  ids: string[]; // the cards in order
  minutes: number; // estimated
  why: string; // the focus, as one fact; empty when there is none
  sideWhy?: string; // optional side-education / palate-cleanser reason
  arc: Arc | null; // the arc to keep after this plan (new, carried on, or none)
}

// Meatier per-card estimates so a 25-min session schedules ~4–6 cohesive units where the player
// can actually climb BPM instead of 10–12 rapid-fire flashcards.
const SECS: Record<Family, number> = { scales: 115, technique: 110, harmony: 175, melody: 215, chords: 175, reading: 120, ear: 95, fretboard: 85 };
const IMPROV_EXTRA_S = 35;
const BETWEEN_S = 15; // intro and result screens around each card
const ARC_DAYS = 10; // an arc rests after this long, resolved or not
const RESOLVED = 0.5; // ... or once the mistake is down to this share of where it began
const NEGLECT_DAYS = 7;
const MAX_FOCUS = 3;
const ZONE_ATTEMPTS = 16; // the attempts that say how it is going lately
const ZONE_LOW = 0.55;
const ZONE_MID = 0.7;
const ZONE_HIGH = 0.85;
const RUN_DAYS = 14; // a run-through's short bars are worked on for this long after it
const AXIS_FAMILIES: Record<Axis, Family[]> = {
  pitch: ["melody", "scales", "technique", "fretboard"],
  time: ["scales", "technique", "melody"],
  tempo: ["scales", "technique"],
  chords: ["chords", "harmony"],
  reading: ["reading"],
  ear: ["ear"],
};
const ARC_KEY = "guitar-arc";

const MELODY_SPAN_RANK: Record<string, number> = { new: 1, review: 1, join: 2, section: 3, memory: 3, tune: 4 };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function spanRank(card: Card | undefined): number {
  if (!card) return 0;
  if (card.run) return 5;
  return MELODY_SPAN_RANK[card.step?.kind ?? ""] ?? (card.to - card.from + 1);
}

function isShortMelodyChunk(card: Card | undefined): boolean {
  return Boolean(card && card.family === "melody" && (card.step?.kind === "new" || card.step?.kind === "review"));
}

function isChunkConfident(card: Card, store: Store): boolean {
  const st = store.cards[card.id];
  if (!st) return false;
  if (st.box >= 3) return true;
  const best = st.bestCleanBpm ?? 0;
  return card.goalBpm > 0 && best >= 0.8 * card.goalBpm;
}

/** Seconds a card of this family takes this player: bounded median of their own attempts, else a guess. */
export function cardSeconds(store: Store): Record<Family, number> {
  const out = { ...SECS };
  const by = new Map<Family, number[]>();
  for (const a of store.history ?? []) {
    if (a.result === "skip" || a.secs <= 0) continue;
    const f = familyOf(a.id);
    by.set(f, [...(by.get(f) ?? []), a.secs]);
  }
  for (const [f, xs] of by) {
    if (xs.length < 3) continue;
    const s = [...xs].sort((a, b) => a - b);
    const median = s[s.length >> 1];
    // Cap per-card planning estimates so marathon Free Ride sessions or tough phrases never
    // inflate estimates to 10+ minutes and collapse future sessions down to a single exercise.
    out[f] = Math.max(45, Math.min(Math.round(SECS[f] * 1.4), median));
  }
  return out;
}

/** The arc to keep: the last one while it holds, else the strongest mistake the profile names. */
export function nextArc(prev: Arc | null, profile: SkillProfile | null, day: string): Arc | null {
  const named = profile?.weaknesses ?? [];
  if (prev && daysBetween(prev.start, day) < ARC_DAYS) {
    const now = named.find((w) => w.cls === prev.cls);
    if (now && now.strength > prev.strength * RESOLVED) return prev;
  }
  const top = named.find((w) => !prev || w.cls !== prev.cls || daysBetween(prev.start, day) >= ARC_DAYS * 2);
  return top ? { cls: top.cls, start: day, strength: top.strength } : null;
}

export function loadArc(): Arc | null {
  try {
    return JSON.parse(getStoredItem(ARC_KEY) ?? "null") as Arc | null;
  } catch {
    return null;
  }
}

export function saveArc(arc: Arc | null) {
  try {
    if (arc) setStoredItem(ARC_KEY, JSON.stringify(arc));
    else removeStoredItem(ARC_KEY);
  } catch {
    // held for this visit
  }
}

/**
 * New cards for this session, from how recent attempts went: softened taper rather than a cliff —
 * under 55% clean keeps 1 new card flowing, 55–70% halves the usual pace (min 1), 70–85% holds
 * steady, and above 85% adds two more than usual.
 */
export function newCards(store: Store): number {
  const usual = store.settings.newPerSession;
  const recent = chronologicalAttempts(store.history ?? []).filter((a) => a.result !== "skip").slice(-ZONE_ATTEMPTS);
  if (recent.length < ZONE_ATTEMPTS / 2) return usual;
  const clean = recent.filter((a) => a.result === "clean").length / recent.length;
  if (clean < ZONE_LOW) return 1;
  if (clean < ZONE_MID) return Math.max(1, Math.floor(usual / 2));
  if (clean > ZONE_HIGH) return usual + 2;
  return usual;
}

export interface PlanOptions {
  minutes: number;
  tuneId: string; // the session's own tune: its ids carry no tune in the profile's terms
  profile?: SkillProfile | null;
  arc?: Arc | null;
  exclude?: Set<string>;
  goal?: Goal | null;
  /** Optional Free Play insights: skips redundant warm-ups already played today & elevates Free Play trouble spots. */
  freeInsights?: FreePlayInsights | null;
}

export function planBlocks(deck: Deck, store: Store, day: string, opts: PlanOptions): SessionPlan {
  const byId = new Map(deck.cards.map((c) => [c.id, c]));
  const secs = cardSeconds(store);
  const cost = (id: string) => {
    const card = byId.get(id);
    const baseSec = card ? secs[card.family] + (card.kind === "improv" ? IMPROV_EXTRA_S : 0) : 120;
    return (baseSec + BETWEEN_S) / 60;
  };
  const used = new Set(opts.exclude ?? []);
  const excluded = (id: string) => isExcluded(store.cards[id]);
  const known = (id: string) => Boolean(store.cards[id]) && !excluded(id);
  const budget = Math.max(0, opts.minutes);
  const goal = opts.goal?.tuneId === opts.tuneId ? opts.goal : null;
  const homeKeyName = deck.harmony.home.name;
  const activePos = deck.window.p;

  const isHomeScale = (card: Card | undefined) => Boolean(card && card.family === "scales" && card.group === homeKeyName);
  const isHomeArp = (card: Card | undefined) => Boolean(card && card.family === "harmony" && card.kind === "arps" && card.tuneId === opts.tuneId);
  const isFreshReading = (card: Card | undefined) => Boolean(card && card.family === "reading" && card.tuneId === opts.tuneId);

  /** Pick one crisp in-key, in-position pattern-breaker / reset card (reading, arpeggio, or home scale). */
  const pickReset = (maxMinutes: number, presentFamilies: Set<Family | undefined>, preferReading: boolean): { id: string; reason: string } | null => {
    const ok = (id: string) => {
      const c = byId.get(id);
      return Boolean(c && !used.has(id) && !excluded(id) && unlocked(c, store) && cost(id) <= maxMinutes);
    };
    const inWindowFirst = (ids: string[]) =>
      [...ids].sort((a, b) => Number(byId.get(b)!.p === activePos) - Number(byId.get(a)!.p === activePos) || (store.cards[a]?.box ?? 0) - (store.cards[b]?.box ?? 0));

    const readingIds = inWindowFirst(deck.intro.filter((id) => ok(id) && isFreshReading(byId.get(id))));
    const arpIds = inWindowFirst(deck.intro.filter((id) => ok(id) && isHomeArp(byId.get(id))));
    const scaleIds = inWindowFirst(deck.intro.filter((id) => ok(id) && isHomeScale(byId.get(id))));

    const buckets: { family: Family; ids: string[]; reason: string }[] = preferReading
      ? [
          { family: "reading", ids: readingIds, reason: "Pattern breaker · fresh reading in position" },
          { family: "harmony", ids: arpIds, reason: "Pattern breaker · in-key chord arpeggios" },
          { family: "scales", ids: scaleIds, reason: `Pattern breaker · ${homeKeyName} in position` },
        ]
      : [
          { family: "harmony", ids: arpIds, reason: "Palate cleanser · in-key chord arpeggios" },
          { family: "reading", ids: readingIds, reason: "Palate cleanser · fresh reading in position" },
          { family: "scales", ids: scaleIds, reason: `Palate cleanser · ${homeKeyName} in position` },
        ];

    // Prefer a reset family not already represented in the session, then fall back to any available bucket.
    const unrepresented = buckets.find((b) => !presentFamilies.has(b.family) && b.ids.length > 0);
    const chosen = unrepresented ?? buckets.find((b) => b.ids.length > 0);
    return chosen ? { id: chosen.ids[0], reason: chosen.reason } : null;
  };

  // A new tune starts directly on playing Bar 1 (never auto-inserts mel:hear as Card 1).
  // While the opening join/section is still below Box 2, prioritize the tune's own melody chunks
  // and newly unlocked joins — and weave in a crisp in-key, in-position reset card when only one
  // melody chunk fits or when returning to opening work so sessions aren't stuck at 1 card.
  const openingCard = (["join", "section", "tune"] as const)
    .map((kind) => deck.cards.find((c) => c.tuneId === opts.tuneId && c.step?.kind === kind))
    .find(Boolean);
  const hasOwnSide = deck.cards.some((c) => c.family !== "melody" && c.family !== "scales" && c.family !== "technique" && known(c.id));
  const hasCustomCurriculum = deck.cards.some((c) => c.id.startsWith("custom:") && !used.has(c.id) && !excluded(c.id));
  const learningOpening = !goal && !hasOwnSide && !hasCustomCurriculum && Boolean(openingCard && !excluded(openingCard.id) && (store.cards[openingCard.id]?.box ?? 0) < 2);
  if (learningOpening) {
    const ownMelodies = deck.intro.filter((id) => {
      const c = byId.get(id);
      return Boolean(c && c.family === "melody" && c.tuneId === opts.tuneId && !c.once && !used.has(id) && !excluded(id));
    });
    const practicedOwn = ownMelodies.filter((id) => Boolean(store.cards[id]));
    // Due opening chunks first (lowest box first), then newly unlocked chunks/joins in order.
    const dueOwn = ownMelodies
      .filter((id) => store.cards[id] && store.cards[id].due <= day)
      .sort((a, b) => store.cards[a].box - store.cards[b].box);
    const freshOwn = ownMelodies.filter((id) => !store.cards[id] && unlocked(byId.get(id), store));

    const openingIds: string[] = [];
    const addOpening = (id: string) => {
      if (used.has(id) || !byId.has(id)) return;
      used.add(id);
      openingIds.push(id);
    };
    let m = 0;
    for (const id of [...dueOwn, ...freshOwn]) {
      if (used.has(id)) continue;
      if (openingIds.length > 0 && m + cost(id) > budget) continue;
      addOpening(id);
      m += cost(id);
    }

    // If the opening chunks were already practised today (not due) and no fresh chunk/join is open
    // yet, revisit the lowest-box opening chunks AND allow a crisp in-key reset card alongside them.
    const revisitingToday = practicedOwn.length > 0 && openingIds.length === 0;
    if (revisitingToday) {
      const fallback = [...practicedOwn].sort((a, b) => store.cards[a].box - store.cards[b].box);
      for (const id of fallback) {
        if (openingIds.length > 0 && m + cost(id) > budget) continue;
        addOpening(id);
        m += cost(id);
      }
    }

    // Returning to opening work after already practising chunks: weave 1 crisp in-key/in-position
    // reset card when room remains so repeats don't feel like a closed loop or 1-card session.
    let resetCard: { id: string; reason: string } | null = null;
    if (practicedOwn.length > 0 && openingIds.length > 0 && budget - m >= 1) {
      const stalled = openingIds.some((id) => store.cards[id]?.last === "fail" || store.cards[id]?.last === "ok");
      if (openingIds.length === 1 || revisitingToday || stalled || openingIds.length >= 2) {
        resetCard = pickReset(budget - m, new Set<Family | undefined>(["melody"]), stalled);
        if (resetCard) {
          used.add(resetCard.id);
          m += cost(resetCard.id);
        }
      }
    }

    if (openingIds.length > 0) {
      const spent = (ids: string[]) => ids.reduce((a, id) => a + cost(id), 0);
      const blocks: Block[] = [];
      if (resetCard && openingIds.length >= 2) {
        blocks.push(
          { role: "focus", cards: [openingIds[0]], minutes: Math.round(spent([openingIds[0]])) },
          { role: "side", cards: [resetCard.id], minutes: Math.round(spent([resetCard.id])) },
          { role: "music", cards: openingIds.slice(1), minutes: Math.round(spent(openingIds.slice(1))) },
        );
      } else if (resetCard && openingIds.length === 1) {
        blocks.push(
          { role: "side", cards: [resetCard.id], minutes: Math.round(spent([resetCard.id])) },
          { role: "music", cards: openingIds, minutes: Math.round(spent(openingIds)) },
        );
      } else {
        blocks.push({ role: "music", cards: openingIds, minutes: Math.round(spent(openingIds)) });
      }
      const ids = blocks.flatMap((b) => b.cards);
      return {
        blocks,
        ids,
        minutes: ids.length ? Math.min(budget, Math.max(1, Math.round(spent(ids)))) : 0,
        why: "",
        ...(resetCard ? { sideWhy: resetCard.reason } : {}),
        arc: null,
      };
    }
  }

  const relevant = new Set<string>();
  const include = (id: string) => {
    if (relevant.has(id) || !byId.has(id)) return;
    relevant.add(id);
    const needs = byId.get(id)?.needs;
    if (needs) include(needs);
  };
  goal?.essentialTasks.forEach((task) => include(task.cardId));
  const servesGoal = (id: string) => !goal || relevant.has(id);
  const local = (id: string) => (id.startsWith(opts.tuneId + GLUE) ? id.slice(opts.tuneId.length + GLUE.length) : id);
  const profile = goal && opts.profile ? {
    ...opts.profile,
    weaknesses: opts.profile.weaknesses.map((weakness) => ({ ...weakness, cards: weakness.cards.filter((id) => servesGoal(local(id))) })).filter((weakness) => weakness.cards.length),
  } : opts.profile;

  // the box's own plan: warm-up scale, due cards lowest box first, a few new ones; how many new ones
  // depends on how the last sessions went (the zone where practice teaches most)
  const rawBase = planSession(goal ? { ...deck, intro: deck.intro.filter(servesGoal) } : deck, store, day, used, newCards(store));

  // As shorter melody chunks gain box/tempo confidence, prefer longer melody passages (joins,
  // sections, whole tune) while keeping weak/slow chunks drillable.
  const confidentShortIds = new Set(
    deck.cards.filter((c) => c.tuneId === opts.tuneId && isShortMelodyChunk(c) && isChunkConfident(c, store)).map((c) => c.id),
  );
  const hasLongerPassage = deck.cards.some(
    (c) => c.tuneId === opts.tuneId && c.family === "melody" && !c.once && spanRank(c) >= 2 && (known(c.id) || unlocked(c, store)),
  );
  const base = confidentShortIds.size && hasLongerPassage
    ? [...rawBase].sort((a, b) => Number(confidentShortIds.has(a)) - Number(confidentShortIds.has(b)))
    : rawBase;

  // Position-anchored, key-anchored warm-up: prioritize the tune's own home-key scale (or arpeggio)
  // in the active fret window. Never pull remote-key tech:* foundations into song sessions; only
  // use tech:* as a warm-up when the deck has no scale card (e.g., Technique focus mode).
  const hasDeckScales = deck.cards.some((c) => c.family === "scales");
  const findKnown = (pred: (card: Card) => boolean, minBox = 2) =>
    deck.intro.find((id) => !used.has(id) && !excluded(id) && byId.has(id) && pred(byId.get(id)!) && (store.cards[id]?.box ?? 0) >= minBox) ??
    deck.intro.find((id) => !used.has(id) && !excluded(id) && byId.has(id) && pred(byId.get(id)!) && known(id));
  const homeScaleWarm =
    findKnown((c) => isHomeScale(c) && c.p === activePos) ??
    findKnown((c) => isHomeScale(c)) ??
    findKnown((c) => c.family === "scales") ??
    base.find((id) => !used.has(id) && !excluded(id) && byId.get(id)?.family === "scales" && known(id));
  const homeArpWarm = findKnown((c) => isHomeArp(c) && c.p === activePos) ?? findKnown((c) => isHomeArp(c));
  const techWarm = !hasDeckScales ? findKnown((c) => c.family === "technique") : undefined;
  const candidateWarm = homeScaleWarm ?? homeArpWarm ?? techWarm;
  // If the player already warmed up cleanly on this exact card in Free Play today, don't nag it again.
  const warm = candidateWarm && opts.freeInsights?.warmedUpToday.has(candidateWarm) ? undefined : candidateWarm;
  const warmup: string[] = [];

  // focus: the arc's mistake, where it shows most (capped at MAX_FOCUS = 3)
  const arc = nextArc(opts.arc ?? null, profile ?? null, day);
  const weak: Weakness | undefined = arc ? profile?.weaknesses.find((w) => w.cls === arc.cls) : undefined;
  let focus: string[] = [];
  let why = "";
  // A focus works on a part. The whole tune and the run-through show every mistake most (they are
  // the longest), but working on them is playing the tune again: they stay music, never the focus.
  const whole = (id: string) => Boolean(byId.get(id)?.run || byId.get(id)?.once || byId.get(id)?.step?.kind === "tune");
  if (weak) {
    const candidates = weak.cards.map(local).filter((id) => byId.has(id) && !used.has(id) && !excluded(id) && !whole(id));
    // Keep weak/slow chunks drillable; only demote short chunks that are already confident when longer passages are also named.
    const sorted = confidentShortIds.size
      ? [...candidates].sort((a, b) => Number(confidentShortIds.has(a)) - Number(confidentShortIds.has(b)))
      : candidates;
    focus = sorted.slice(0, MAX_FOCUS);
    if (focus.length) why = weak.fact;
  }
  if (!focus.length && (!goal || goal.kind === "melody")) {
    // the last run-through's short bars, in the smallest melody cards that hold them
    const run = chronologicalAttempts(store.history ?? []).reverse().find((x) => x.conditions?.source !== "self" && x.id === "mel:run" && x.ev?.weakBars?.length && daysBetween(x.day, day) < RUN_DAYS);
    const weakBars = run?.ev?.weakBars ?? [];
    const barsOf = (id: string) => {
      const c = byId.get(id)!;
      return new Set(c.tl.slots.slice(c.from, c.to + 1).map((x) => x.bar));
    };
    const picked: string[] = [];
    for (const bar of weakBars) {
      const best = deck.intro
        .filter((id) => servesGoal(id) && !used.has(id) && !excluded(id) && !picked.includes(id) && byId.get(id)?.family === "melody" && !byId.get(id)?.run && byId.get(id)?.tuneId === opts.tuneId && barsOf(id).has(bar))
        .sort((x, y) => barsOf(x).size - barsOf(y).size)[0];
      if (best && !picked.some((id) => barsOf(id).has(bar))) picked.push(best);
      if (picked.length >= MAX_FOCUS) break;
    }
    if (picked.length) {
      focus = picked;
      why = `Run-through · bar${weakBars.length > 1 ? "s" : ""} ${weakBars.slice(0, 4).map((b) => b + 1).join(", ")}`;
    }
  }
  if (!focus.length && goal) {
    const ready = (id: string, visiting = new Set<string>()): string | undefined => {
      if (used.has(id) || excluded(id) || visiting.has(id) || !byId.has(id)) return;
      visiting.add(id);
      const card = byId.get(id)!;
      return unlocked(card, store) ? id : card.needs ? ready(card.needs, visiting) : id;
    };
    // Box rank and kinship can schedule a task; only an actual clean tempo can satisfy its target.
    const demonstrated = new Set(goalProgress(goal, store).taskIds);
    const unfinished = goal.essentialTasks.filter((item) => !demonstrated.has(item.cardId));
    const id = (unfinished.length ? unfinished : goal.essentialTasks).map((item) => ready(item.cardId)).find(Boolean);
    if (id) {
      focus = [id];
      why = `${GOAL_LABELS[goal.kind]} · ${byId.get(id)!.title}`;
    }
  }
  if (!focus.length && opts.freeInsights && !goal) {
    // Free Play spotted a timing/intonation trouble spot or a clean exercise ready for its next rung
    const trouble = opts.freeInsights.troubleSpots.find(
      (s) => byId.has(s.cardId) && !used.has(s.cardId) && !excluded(s.cardId) && !whole(s.cardId),
    );
    if (trouble) {
      focus = [trouble.cardId];
      why = trouble.reason;
    } else {
      const next = opts.freeInsights.readyToAdvance.find(
        (r) => byId.has(r.nextCardId) && !used.has(r.nextCardId) && !excluded(r.nextCardId) && unlocked(byId.get(r.nextCardId), store),
      );
      if (next) {
        focus = [next.nextCardId];
        why = `Free Play · ${next.reason}`;
      }
    }
  }
  if (!focus.length && opts.profile && !goal) {
    // nothing named: the skill left alone longest, if it has been a while
    const stale = (Object.entries(opts.profile.axes) as [Axis, SkillProfile["axes"][Axis]][])
      .filter(([, a]) => a.last && daysBetween(a.last, day) >= NEGLECT_DAYS)
      .sort((x, y) => x[1].last!.localeCompare(y[1].last!))[0];
    if (stale) {
      const fams = AXIS_FAMILIES[stale[0]];
      focus = deck.intro
        .filter((id) => !used.has(id) && !excluded(id) && known(id) && fams.includes(byId.get(id)!.family))
        .sort((a, b) => Number(confidentShortIds.has(a)) - Number(confidentShortIds.has(b)) || store.cards[a].box - store.cards[b].box)
        .slice(0, MAX_FOCUS);
      if (focus.length) why = `${stale[0][0].toUpperCase()}${stale[0].slice(1)} · ${daysBetween(stale[1].last!, day)} days`;
    }
  }

  // Reserve something from the tune before spending the budget on drills. Prefer a different passage
  // from the focus, and once shorter chunks are confident, graduate to longer passages (joins,
  // sections, whole tune, run-through).
  const melodies = (goal ? goal.essentialTasks.map((task) => task.cardId) : deck.intro)
    .filter((id) => {
      const c = byId.get(id);
      if (used.has(id) || excluded(id) || !c || c.tuneId !== opts.tuneId || c.once) return false;
      if (goal) return unlocked(c, store);
      if (c.family !== "melody") return false;
      if (known(id) || base.includes(id)) return true;
      // When shorter chunks have gained confidence, also offer unlocked longer passages directly.
      return confidentShortIds.size > 0 && spanRank(c) >= 2 && unlocked(c, store);
    })
    .sort((a, b) => {
      const focusDiff = Number(focus.includes(a)) - Number(focus.includes(b));
      if (focusDiff !== 0) return focusDiff;
      if (!goal && confidentShortIds.size > 0) {
        const confDiff = Number(confidentShortIds.has(a)) - Number(confidentShortIds.has(b));
        if (confDiff !== 0) return confDiff;
        const spanDiff = spanRank(byId.get(b)) - spanRank(byId.get(a));
        if (spanDiff !== 0) return spanDiff;
      }
      return (store.cards[b]?.box ?? 0) - (store.cards[a]?.box ?? 0);
    });
  const melody = melodies.find((id) => cost(id) <= budget);
  const music: string[] = melody ? [melody] : [];
  if (melody) used.add(melody);
  let remaining = budget - (melody ? cost(melody) : 0);

  // Every block uses the same budget, including the focus. Skip an oversized card so a shorter
  // candidate can still fit; an estimate is allowed to be short, never silently longer.
  const fit = (ids: string[], minutes: number) => {
    const out: string[] = [];
    let m = 0;
    for (const id of ids) {
      if (used.has(id) || m + cost(id) > minutes) continue;
      out.push(id);
      used.add(id);
      m += cost(id);
    }
    return out;
  };
  const spent = (ids: string[]) => ids.reduce((a, id) => a + cost(id), 0);
  if (warm && cost(warm) <= remaining) {
    warmup.push(warm);
    used.add(warm);
    remaining -= cost(warm);
  }
  focus = fit(focus, remaining);
  remaining -= spent(focus);
  if (!focus.length) why = "";

  // Pattern-breaker / reset: in normal/long un-goaled sessions for returning players, weave 1 crisp
  // in-key, in-position reset card (fresh reading, in-key arpeggio, or home-key scale) between heavy
  // melody work instead of dumping unrelated side-study families at the end.
  const side: string[] = [];
  let sideWhy = "";
  const hasHistory = Object.keys(store.cards).length > 0;
  const recentMelodyMiss = chronologicalAttempts(store.history ?? [])
    .slice(-6)
    .some((a) => familyOf(a.id) === "melody" && (a.result === "fail" || a.result === "ok"));
  const focusHasMelody = focus.some((id) => byId.get(id)?.family === "melody");
  const melodyStalled = recentMelodyMiss || [...focus, ...music].some((id) => byId.get(id)?.family === "melody" && (store.cards[id]?.last === "fail" || store.cards[id]?.last === "ok"));
  if (!goal && hasHistory && budget >= 15 && remaining >= 1) {
    const presentFamilies = new Set([...warmup, ...focus, ...music].map((id) => byId.get(id)?.family));
    const reset = pickReset(remaining, presentFamilies, melodyStalled || focusHasMelody);
    if (reset) {
      side.push(reset.id);
      used.add(reset.id);
      remaining -= cost(reset.id);
      sideWhy = reset.reason;
    }
  }

  const review = fit(base, remaining);
  remaining -= spent(review);

  // nothing at all due or named (or budget still has room after only 1 card): fill from the box's
  // leftovers or unlocked cards so a planned session doesn't collapse to 1 exercise when more fits.
  const scheduledCount = warmup.length + focus.length + side.length + review.length + music.length;
  if ((scheduledCount === 0 || (scheduledCount === 1 && remaining >= 1)) && remaining > 0) {
    const extraKnown = deck.intro
      .filter((id) => servesGoal(id) && !used.has(id) && !excluded(id) && known(id) && !byId.get(id)?.once)
      .sort((a, b) => store.cards[a].box - store.cards[b].box);
    const extraFresh = deck.intro
      .filter((id) => servesGoal(id) && !used.has(id) && !excluded(id) && !store.cards[id] && !byId.get(id)?.once && unlocked(byId.get(id), store));
    review.push(...fit([...extraKnown, ...extraFresh], remaining));
  }

  // Place the pattern-breaker / reset right between focus and review (when focus has heavy work),
  // or between review and closing music otherwise, so heavy melody blocks always get a breath.
  const ordered: { role: Role; cards: string[] }[] = focus.length
    ? [
        { role: "warmup", cards: warmup },
        { role: "focus", cards: focus },
        { role: "side", cards: side },
        { role: "review", cards: review },
        { role: "music", cards: music },
      ]
    : [
        { role: "warmup", cards: warmup },
        { role: "review", cards: review },
        { role: "side", cards: side },
        { role: "music", cards: music },
      ];

  const blocks: Block[] = ordered
    .filter((b) => b.cards.length)
    .map((b) => ({ role: b.role, cards: [...b.cards], minutes: Math.round(spent(b.cards)) }));
  const ids = blocks.flatMap((b) => b.cards);
  return { blocks, ids, minutes: ids.length ? Math.min(budget, Math.max(1, Math.round(spent(ids)))) : 0, why, ...(sideWhy ? { sideWhy } : {}), arc };
}

// ---------- a session of the whole curriculum ----------
//
// Choosing "practice curriculum" is a promise: every selected song and every selected curriculum
// item (foundations, scales, recorded exercises) is played, and the session runs as long as that
// takes (docs/SESSION_CONTENT_PLAN.md §4.1). What the last session did not reach comes first, in
// the place of the same item's work for today and never on top of it: a debt that adds up would
// make every plan longer than the last one, until the songs drown in it. The
// songs carry the session: a song still being learnt is worked at its frontier (the phrase learnt
// last time, then the next 2-bar unit; joins, the section and memory follow as they open), a song
// already learnt gets maintenance (a due section, memory work, the whole tune). Side work serves
// the songs and takes 30–50% of the time, between the song blocks: a physical grind (a foundation
// or a scale) in the hungry slot after a heavy block, a short head card (ear, reading, the neck,
// the harmony) between songs. "Short on time" plays each item briefly.

export const SIDE_MIN = 0.3;
export const SIDE_AIM = 0.4;
export const SIDE_MAX = 0.5;
const MAX_FOCUS_CURRICULUM = 2;
const SONG_CARDS = 3; // a song's share of one session: last time's phrase, the next unit, what is due
const UNIT_KINDS = new Set(["new", "review", "join"]);
const HANDS: ReadonlySet<Family> = new Set(["technique", "scales"]);

export interface CurriculumPlanOptions {
  tuneId: string; // the session's own tune: its ids carry no tune in the profile's terms
  short?: boolean; // short on time: every item, briefly
  carry?: readonly string[]; // exercises the last session did not reach (this deck's ids)
  profile?: SkillProfile | null;
  arc?: Arc | null;
  goal?: Goal | null;
  scaleIds?: readonly string[]; // standalone scales selected in the curriculum
  skipSongs?: ReadonlySet<string>; // unconfirmed thin parts: kept out of learning until confirmed in Library
  avoid?: ReadonlySet<string>; // already played in this sitting: prefer fresh material for a next round
  freeInsights?: FreePlayInsights | null;
}

export function planCurriculum(deck: Deck, store: Store, day: string, opts: CurriculumPlanOptions): SessionPlan {
  const byId = new Map(deck.cards.map((c) => [c.id, c]));
  const order = new Map(deck.cards.map((c, i) => [c.id, i]));
  const secs = cardSeconds(store);
  const cost = (id: string) => {
    const card = byId.get(id);
    return ((card ? secs[card.family] + (card.kind === "improv" ? IMPROV_EXTRA_S : 0) : 120) + BETWEEN_S) / 60;
  };
  const spent = (ids: readonly string[]) => ids.reduce((a, id) => a + cost(id), 0);
  const used = new Set<string>();
  const skip = opts.skipSongs;
  const avoid = opts.avoid;
  const skippedSong = (c: Card) => Boolean(skip?.has(c.tuneId) && !isShared(c.id));
  const excluded = (id: string) => isExcluded(store.cards[id]);
  const playable = (id: string) => {
    const c = byId.get(id);
    return Boolean(c && !c.once && !excluded(id) && !skippedSong(c) && !avoid?.has(id) && unlocked(c, store));
  };
  const take = (out: string[], id: string | undefined) => {
    if (!id || used.has(id) || !playable(id)) return false;
    used.add(id);
    out.push(id);
    return true;
  };
  const box = (id: string) => store.cards[id]?.box ?? 0;

  // 1. what the last session did not reach: a song's own passages, up to its share of a session.
  //    (Foundations and side work left over take their own item's place in 4 and 5.)
  const quota = opts.short ? 1 : SONG_CARDS;
  const owed = new Set<string>();
  const owedBy = new Map<string, number>();
  const leftOver = [...new Set(opts.carry ?? [])].filter(playable);
  const isSong = (c: Card) => c.family === "melody" && !c.id.startsWith("custom:");
  for (const id of leftOver) {
    const c = byId.get(id)!;
    const n = owedBy.get(c.tuneId) ?? 0;
    if (!isSong(c) || n >= quota) continue;
    // played since, in another session, and not due any more: not owed
    if (store.cards[id] && store.cards[id].due > day) continue;
    used.add(id);
    owed.add(id);
    owedBy.set(c.tuneId, n + 1);
  }

  // 2. the mistake the player's history shows most, worked on in a part (never the whole tune)
  const arc = nextArc(opts.arc ?? null, opts.profile ?? null, day);
  const weak: Weakness | undefined = arc ? opts.profile?.weaknesses.find((w) => w.cls === arc.cls) : undefined;
  const local = (id: string) => (id.startsWith(opts.tuneId + GLUE) ? id.slice(opts.tuneId.length + GLUE.length) : id);
  const whole = (id: string) => Boolean(byId.get(id)?.run || byId.get(id)?.once || byId.get(id)?.step?.kind === "tune");
  const focus: string[] = [];
  let why = "";
  if (weak && !opts.short) {
    for (const id of weak.cards.map(local)) {
      if (focus.length >= MAX_FOCUS_CURRICULUM) break;
      if (byId.has(id) && !whole(id)) take(focus, id);
    }
    if (focus.length) why = weak.fact;
  }
  if (!focus.length && opts.freeInsights && !opts.short) {
    const trouble = opts.freeInsights.troubleSpots.find((s) => byId.has(s.cardId) && !whole(s.cardId));
    if (trouble && take(focus, trouble.cardId)) why = trouble.reason;
    else {
      const next = opts.freeInsights.readyToAdvance.find((r) => byId.has(r.nextCardId));
      if (next && take(focus, next.nextCardId)) why = `Free Play · ${next.reason}`;
    }
  }

  // 3. every selected song: the lead first, then the others as the deck has them
  const songs: string[] = [];
  for (const c of deck.cards) if (c.family === "melody" && !skip?.has(c.tuneId) && !songs.includes(c.tuneId)) songs.push(c.tuneId);
  songs.sort((a, b) => Number(b === opts.tuneId) - Number(a === opts.tuneId));
  const history = chronologicalAttempts(store.history ?? []);
  const ready = (id: string, seen = new Set<string>()): string | undefined => {
    const card = byId.get(id);
    if (!card || used.has(id) || excluded(id) || seen.has(id)) return undefined;
    seen.add(id);
    return unlocked(card, store) ? id : card.needs ? ready(card.needs, seen) : undefined;
  };
  const songBlock = (tune: string): string[] => {
    const out: string[] = [];
    // what is left of the song's share once last session's leftovers are in
    const room = quota - (owedBy.get(tune) ?? 0);
    if (room <= 0) return out;
    const melody = deck.cards.filter((c) => c.family === "melody" && c.tuneId === tune && !c.once && !excluded(c.id));
    const goal = opts.goal?.tuneId === tune ? opts.goal : null;
    if (goal) {
      const demonstrated = new Set(goalProgress(goal, store).taskIds);
      const tasks = goal.essentialTasks.filter((task) => !demonstrated.has(task.cardId));
      take(out, (tasks.length ? tasks : goal.essentialTasks).map((task) => ready(task.cardId)).find(Boolean));
      if (!out.length && !why) why = `${GOAL_LABELS[goal.kind]} · ${byId.get(goal.essentialTasks[0]?.cardId ?? "")?.title ?? ""}`.replace(/ · $/, "");
      else if (out.length && !why) why = `${GOAL_LABELS[goal.kind]} · ${byId.get(out[0])!.title}`;
      if (opts.short) return out;
    }
    const frontier = melody.find((c) => !c.run && !used.has(c.id) && !store.cards[c.id] && unlocked(c, store));
    const units = new Set(melody.filter((c) => c.step && UNIT_KINDS.has(c.step.kind)).map((c) => c.id));
    const lastUnit = [...history].reverse().find((a) => units.has(a.id) && a.result !== "skip" && a.conditions?.source !== "self")?.id;
    const due = melody
      .filter((c) => store.cards[c.id] && store.cards[c.id].due <= day)
      .sort((a, b) => box(a.id) - box(b.id) || order.get(a.id)! - order.get(b.id)!);
    if (frontier && frontier.step?.kind !== "tune") {
      // still being learnt: retrieve last time's phrase, then the next unit
      if (!opts.short && room >= SONG_CARDS && lastUnit && lastUnit !== frontier.id && box(lastUnit) <= 3) take(out, lastUnit);
      if (out.length < room) take(out, frontier.id);
      if (!opts.short && out.length < room) take(out, due.find((c) => !avoid?.has(c.id) && c.step && ["join", "section", "memory"].includes(c.step.kind))?.id);
    } else {
      // learnt: a due part, then the song itself. The whole tune (and later the run-through) keeps
      // its place whatever else is due: with a song's worth of parts in the box something always is.
      const tune = melody.find((c) => c.step?.kind === "tune");
      const run = melody.find((c) => c.run);
      const open = (c: Card | undefined) => Boolean(c && !used.has(c.id) && playable(c.id) && (!store.cards[c.id] || store.cards[c.id].due <= day));
      const music = open(tune) ? tune : open(run) ? run : undefined;
      const parts = opts.short ? (music ? 0 : 1) : Math.min(music ? 1 : 2, room - (music ? 1 : 0));
      for (const c of due) if (out.length < parts && c !== music) take(out, c.id);
      if (out.length < room) take(out, music?.id);
      if (!out.length) take(out, tune?.id);
      if (!out.length) take(out, frontier?.id);
    }
    // nothing due and nothing new: the weakest passage, so the song is still played
    if (!out.length && room === quota) take(out, melody.filter((c) => store.cards[c.id] && !avoid?.has(c.id)).sort((a, b) => box(a.id) - box(b.id))[0]?.id);
    return out;
  };
  const songBlocks = songs.map((tune) => ({ tune, ids: songBlock(tune) })).filter((b) => b.ids.length);

  // 4. selected curriculum items, all of them: one variant per foundation family (the least
  //    practised one, so permutations rotate), every recorded exercise and every chosen scale
  const hands: string[] = [];
  const heads: string[] = [];
  const late = new Set(leftOver); // not reached last time: it is this item's turn
  const families = new Map<string, Card[]>();
  for (const c of deck.cards) {
    if (c.family !== "technique" || !c.id.startsWith("tech:") || !playable(c.id)) continue;
    const family = techniqueFamily(c.id);
    families.set(family, [...(families.get(family) ?? []), c]);
  }
  for (const variants of families.values()) {
    const pick = variants.find((c) => late.has(c.id)) ?? [...variants].sort((a, b) => (store.cards[a.id]?.seen ?? 0) - (store.cards[b.id]?.seen ?? 0) || order.get(a.id)! - order.get(b.id)!)[0];
    take(hands, pick.id);
  }
  for (const c of deck.cards) if (c.id.startsWith("custom:")) take(HANDS.has(c.family) ? hands : heads, c.id);
  for (const id of opts.scaleIds ?? []) take(hands, deck.cards.find((c) => c.id === id)?.id ?? deck.cards.find((c) => c.base === id)?.id);

  // 5. side work drawn from the songs, up to its share of the session: due first, then new
  //    (on brand-new songs whose opening join is not yet at Box 2, gentle prerequisite-free ear,
  //    reading, neck and home-scale cards can still round out side work when nothing else is open)
  const songMinutes = spent([...owed, ...focus, ...songBlocks.flatMap((b) => b.ids)]);
  const aim = songMinutes * ((opts.short ? SIDE_MIN : SIDE_AIM) / (1 - (opts.short ? SIDE_MIN : SIDE_AIM)));
  const cap = songMinutes * (SIDE_MAX / (1 - SIDE_MAX));
  let side = spent([...hands, ...heads]);
  const songRank = new Map(songs.map((tune, i) => [tune, i]));
  const sideCards = deck.intro.flatMap((id) => {
    const c = byId.get(id);
    return c && c.family !== "melody" && !skippedSong(c) && !c.id.startsWith("tech:") && !c.id.startsWith("custom:") ? [c] : [];
  });
  const dueSide = sideCards.filter((c) => store.cards[c.id] && store.cards[c.id].due <= day).sort((a, b) => box(a.id) - box(b.id));
  const newSide = sideCards.filter((c) => !store.cards[c.id] && !waiting(c, store));
  const gentleSide = sideCards.filter((c) => !store.cards[c.id] && waiting(c, store) && !c.needs && (c.family === "ear" || c.family === "reading" || c.family === "scales" || c.family === "fretboard"));
  // round the songs in turn, so side work serves each of them, due before new within a song
  const lanes = new Map<string, Card[]>();
  for (const c of [...dueSide, ...newSide, ...gentleSide]) lanes.set(c.tuneId, [...(lanes.get(c.tuneId) ?? []), c]);
  const laneOrder = [...lanes.keys()].sort((a, b) => (songRank.get(a) ?? songs.length) - (songRank.get(b) ?? songs.length));
  const candidates: Card[] = [];
  for (let i = 0; laneOrder.some((t) => i < lanes.get(t)!.length); i++) for (const t of laneOrder) if (i < lanes.get(t)!.length) candidates.push(lanes.get(t)![i]);
  const perSong = new Map<string, number>();
  // side work left over comes before anything new, inside the same share; a card that has been
  // played since and is not due any more is not owed
  for (const id of leftOver) {
    const c = byId.get(id)!;
    if (side >= aim) break;
    if (used.has(id) || isSong(c) || id.startsWith("tech:") || id.startsWith("custom:")) continue;
    if (store.cards[id] && store.cards[id].due > day) continue;
    if (opts.short && (perSong.get(c.tuneId) ?? 0) >= 1) continue;
    if (side + cost(id) > cap && side > 0) continue;
    if (!take(HANDS.has(c.family) ? hands : heads, id)) continue;
    side += cost(id);
    perSong.set(c.tuneId, (perSong.get(c.tuneId) ?? 0) + 1);
  }
  let wantHands = hands.length <= heads.length;
  for (let pass = 0; pass < 2 && side < aim; pass++) {
    for (const c of candidates) {
      if (side >= aim) break;
      if (used.has(c.id) || HANDS.has(c.family) !== wantHands && pass === 0) continue;
      if (opts.short && (perSong.get(c.tuneId) ?? 0) >= 1) continue;
      if (side + cost(c.id) > cap && side > 0) continue;
      if (take(HANDS.has(c.family) ? hands : heads, c.id)) {
        side += cost(c.id);
        perSong.set(c.tuneId, (perSong.get(c.tuneId) ?? 0) + 1);
        wantHands = !wantHands;
      }
    }
  }

  // 6. head and hands alternate: a grind in the hungry slot after each song block, a short head
  //    card between songs; the rest of the side work alternates after the last song
  const blocks: Block[] = [];
  const push = (role: Role, cards: string[]) => {
    if (!cards.length) return;
    const last = blocks[blocks.length - 1];
    if (last && last.role === role && role === "side") last.cards.push(...cards);
    else blocks.push({ role, cards: [...cards], minutes: 0 });
  };
  // everything left over that has its place today comes first, in the order it was left
  const inSide = new Set([...hands, ...heads]);
  const first = leftOver.filter((id) => owed.has(id) || inSide.has(id));
  const firstSet = new Set(first);
  const restHands = hands.filter((id) => !firstSet.has(id));
  const restHeads = heads.filter((id) => !firstSet.has(id));
  push("carry", first);
  push("focus", focus);
  let h = 0;
  let k = 0;
  songBlocks.forEach((b, i) => {
    push("music", b.ids);
    if (h < restHands.length) push("side", [restHands[h++]]);
    if (i < songBlocks.length - 1 && k < restHeads.length) push("side", [restHeads[k++]]);
  });
  while (h < restHands.length || k < restHeads.length) {
    if (k < restHeads.length) push("side", [restHeads[k++]]);
    if (h < restHands.length) push("side", [restHands[h++]]);
  }
  for (const b of blocks) b.minutes = Math.round(spent(b.cards));
  let ids = blocks.flatMap((b) => b.cards);
  // a curriculum with nothing in it yet: the box's own plan, so a session never comes up empty
  if (!ids.length) {
    const fallback = planSession(deck, store, day, new Set(), newCards(store)).filter(playable).slice(0, 6);
    if (fallback.length) {
      blocks.push({ role: "review", cards: fallback, minutes: Math.round(spent(fallback)) });
      ids = fallback;
    }
  }
  return { blocks, ids, minutes: ids.length ? Math.max(1, Math.round(spent(ids))) : 0, why, arc };
}

/**
 * Where a unit the plan grows by goes. The next phrase follows at once, while the player is hungry
 * for it; any more wait until every other song of the session has had its turn, since everything
 * selected gets played and a session can be stopped at any time.
 */
export function growthIndex(queue: readonly string[], pos: number, tuneId: string, already: number, cardOf: (id: string) => Pick<Card, "family" | "tuneId"> | undefined): number {
  if (already === 0) return pos + 1;
  for (let i = queue.length - 1; i > pos; i--) {
    const c = cardOf(queue[i]);
    if (c?.family === "melody" && c.tuneId !== tuneId) return i + 1;
  }
  return pos + 1;
}
