// How an exercise ends: its result, what it unlocks, and what it leaves in the history.

import { latencyMeasured } from "../../audio/latency";
import { uid } from "../../core/uid";
import { chime, hush } from "../cues";
import { applyResult, carryOver, excludeCard, headStart, logAttempt, today, unlocked as isUnlocked, type AttemptConditions, type Result, type Store } from "../leitner";
import { growthIndex } from "../planner";
import type { SessionCore } from "./core";
import { keepStore } from "./progress";
import { arrangementOf, LEARNING_STEPS, MAX_GROWN } from "./rules";
import type { Outcome } from "./types";

export function conditionsFor(core: SessionCore, tempo: AttemptConditions["tempo"]): AttemptConditions {
  const { selfGuided, phase, guideMelody, memoryExercise, mix, card, nudge, follow } = core.now;
  return {
    v: 1, source: selfGuided ? "self" : "measured", confidence: "unknown", tempo,
    support: phase === "time" ? guideMelody || (memoryExercise && core.memoryHeard) || (mix.guide && card?.tl.guide?.length) ? "guide" : mix.shadow ? "adaptive" : "none" : nudge ? "adaptive" : "none",
    notation: card?.view === "score" ? memoryExercise
      ? core.memorySeen.size === 1 && core.memorySeen.has("hidden") ? "hidden"
        : core.memorySeen.size === 1 && core.memorySeen.has("page") ? "visible" : "faded"
      : card.memory ? "faded" : "visible" : undefined,
    exposure: core.exposed || follow.take > 1 ? "repeated" : "first",
    uninterrupted: selfGuided ? undefined : !core.interrupted && follow.take <= 1,
  };
}

/**
 * Permanently bank an already-earned clean pass if the player stops, leaves, or switches away
 * before explicitly advancing past the exercise. Runs at most once per visit.
 */
export function commitBanked(core: SessionCore): Outcome | null {
  const { options, tuneIds } = core.now;
  const { setBankedBpm, setLog } = core.set;
  const c = core.now.card;
  const banked = core.banked;
  if (!c || !banked || core.now.selfGuided || core.visitCommitted || core.now.phase === "result") return null;
  const before = core.store;
  const prev = core.cardPreVisit;
  const day = today();
  let nextState = applyResult(prev, c, "clean", banked.bpm, day);
  let used = 0;
  if (!prev) {
    const head = headStart(nextState, before.credit?.[c.id] ?? 0, day);
    nextState = head.state;
    used = head.used;
  }
  const from = prev?.box ?? 0;
  const prior = core.priorBest;
  const newBest = Boolean(Number.isFinite(banked.bpm) && banked.bpm > 0 && c.goalBpm > c.bpm && (prior === null || banked.bpm > prior));
  const unlocked = from < 2 && nextState.box >= 2
    ? core.now.deck.cards.filter((entry) => entry.needs === c.id && !before.cards[entry.id]).slice(0, 2).map((entry) => entry.title)
    : [];
  const o: Outcome = {
    id: c.id,
    at: core.now.pos,
    result: "clean",
    from,
    to: nextState.box,
    bpm: banked.bpm,
    share: banked.share,
    secs: Math.round(core.clock.card / 1000),
    also: [],
    spots: core.now.spotted,
    secret: c.secret,
    conditions: banked.conditions,
    priorBest: prior,
    startBpm: core.startBpm,
    newBest,
    ...(unlocked.length ? { unlocked } : {}),
  };
  let n: Store = { ...before, cards: { ...before.cards, [c.id]: nextState } };
  if (core.barBook !== (before.bars ?? {}) && Object.keys(core.barBook).length) n = { ...n, bars: core.barBook };
  if (used) n = { ...n, credit: { ...n.credit, [c.id]: (n.credit?.[c.id] ?? 0) - used } };
  const carried = carryOver(n, core.now.deck, c, day);
  n = carried.store;
  o.also = carried.moved;
  n = logAttempt(n, {
    uid: uid(),
    id: c.id,
    day,
    at: Date.now(),
    timingMeasured: latencyMeasured(),
    goalBpm: c.goalBpm,
    arrangementFingerprint: arrangementOf(options, tuneIds, c.tuneId),
    result: "clean",
    bpm: banked.bpm,
    share: o.share,
    secs: o.secs,
    from,
    to: o.to,
    ev: core.now.evidence.done(),
    conditions: banked.conditions,
  });
  keepStore(core, n);
  core.visitCommitted = true;
  core.banked = null;
  setBankedBpm(null);
  const nextLog = [...core.log, o];
  core.log = nextLog;
  setLog(nextLog);
  return o;
}

export function feel(core: SessionCore): void {
  const { estimator } = core.now;
  const { setFlow, setRun } = core.set;
  setFlow(Math.round(estimator.value() * 20) / 20);
  setRun(estimator.run());
}

export function conclude(core: SessionCore, result: Result, share: number | null = null, recordingId?: string, override?: { bpm?: number; conditions?: AttemptConditions; keepTempo?: boolean }): void {
  const { card, selfGuided, memoryExercise, phase, memoryStage, spot, stop, bpm, pos, spotted, deck, options, tuneIds, evidence, learning, queue, byId, backed } = core.now;
  const { setSpot, setBankedBpm, setFreeRide, setSuggestedSpot, setPushing, setWrapUp, setLog, setOutcome, setPhase, setQueue } = core.set;
  if (!card) return;
  // A finished visible/own-pace pass is still part of learning this memory task.
  // Ending, skipping or taking a spot must not defer its later hidden review.
  if (!selfGuided && memoryExercise && (phase !== "time" || memoryStage !== "hidden" || spot)) result = "skip";
  stop();
  // The result is the whole exercise's: a part that was out goes back in
  setSpot(null);
  core.unit = null;
  const before = core.store;
  const prev = core.cardPreVisit;
  const conditions = override?.conditions ?? (selfGuided ? conditionsFor(core, phase === "time" ? "fixed" : "own-pace") : core.assessment);
  const self = conditions?.source === "self";
  const playedBpm = override?.bpm ?? (self ? bpm : core.assessedBpm ?? bpm);
  const day = today();
  const counted = !self && core.visitCommitted
    ? [...core.log].reverse().find((entry) => entry.id === card.id && entry.at === pos && entry.result !== "skip")
    : undefined;
  if (counted) {
    // The visit was counted when the player left it (commitBanked). Its result stands; a faster
    // clean pass since then is already kept by checkpointCleanBpm and shown here. The attempt in the
    // history stays as it is: another device may have it already.
    const faster = result === "clean" && playedBpm > counted.bpm;
    const kept: Outcome = {
      ...counted, secs: Math.round(core.clock.card / 1000), spots: spotted,
      ...(faster ? { bpm: playedBpm, share, conditions, newBest: card.goalBpm > card.bpm && (counted.priorBest == null || playedBpm > counted.priorBest) } : {}),
    };
    core.banked = null;
    setBankedBpm(null);
    setFreeRide(false);
    setSuggestedSpot(null);
    setPushing(null);
    setWrapUp(false);
    core.parking = false;
    setLog((l) => l.map((entry) => (entry === counted ? kept : entry)));
    setOutcome(kept);
    setPhase("result");
    if (result !== "skip") chime(result !== "fail");
    return;
  }
  let nextState = applyResult(prev, card, result, playedBpm, day);
  if (override?.keepTempo) nextState = { ...nextState, bpm: prev?.bpm ?? card.bpm };
  if (result !== "skip" && before.cards[card.id]?.bestCleanBpm) {
    nextState = { ...nextState, bestCleanBpm: Math.max(nextState.bestCleanBpm ?? 0, before.cards[card.id].bestCleanBpm!) };
  }
  let used = 0;
  if (!self && !prev && result === "clean") {
    const head = headStart(nextState, before.credit?.[card.id] ?? 0, day);
    nextState = head.state;
    used = head.used;
  }
  const from = prev?.box ?? 0;
  const prior = core.priorBest;
  const newBest = Boolean(!self && result === "clean" && Number.isFinite(playedBpm) && playedBpm > 0 && card.goalBpm > card.bpm && (prior === null || playedBpm > prior));
  const unlocked = !self && result === "clean" && from < 2 && nextState.box >= 2
    ? deck.cards.filter((c) => c.needs === card.id && !before.cards[c.id]).slice(0, 2).map((c) => c.title)
    : [];
  const o: Outcome = {
    id: card.id, at: pos, result, from, to: result === "skip" || self ? from : nextState.box, bpm: playedBpm,
    share: self ? null : share, secs: Math.round(core.clock.card / 1000), also: [], spots: spotted,
    secret: result === "clean" || result === "ok" ? card.secret : undefined,
    bars: card.run ? core.runBars : undefined, recordingId, conditions,
    priorBest: prior, startBpm: core.startBpm, newBest, ...(unlocked.length ? { unlocked } : {}),
  };
  if (result !== "skip") {
    core.visitCommitted = true;
    let n: Store = self ? before : { ...before, cards: { ...before.cards, [card.id]: nextState } };
    if (!self && core.barBook !== (before.bars ?? {}) && Object.keys(core.barBook).length) n = { ...n, bars: core.barBook };
    if (used) n = { ...n, credit: { ...n.credit, [card.id]: (n.credit?.[card.id] ?? 0) - used } };
    if (!self && result === "clean") {
      const carried = carryOver(n, deck, card, day);
      n = carried.store;
      o.also = carried.moved;
    }
    n = logAttempt(n, { uid: uid(), id: card.id, day, at: Date.now(), timingMeasured: self ? undefined : latencyMeasured(), goalBpm: card.goalBpm, arrangementFingerprint: arrangementOf(options, tuneIds, card.tuneId), result, bpm: playedBpm, share: o.share, secs: o.secs, from, to: o.to, ev: self ? undefined : evidence.done(), conditions });
    keepStore(core, n);
    if (!self) chime(result !== "fail");
  }
  core.banked = null;
  setBankedBpm(null);
  setFreeRide(false);
  setSuggestedSpot(null);
  setPushing(null);
  setWrapUp(false);
  setLog((l) => [...l, o]);
  setOutcome(o);
  setPhase("result");
  // A phrase cleared while being learnt: the next frontier unit of its tune follows in this same
  // session (the plan grows), a few at most — the rest consolidates overnight. The first follows
  // at once; more of them wait until the session's other songs have been played.
  if (result === "clean" && !self && learning && card.step && LEARNING_STEPS.has(card.step.kind) && !spot) {
    const after = core.store;
    const count = core.grown.get(card.tuneId) ?? 0;
    const upcoming = new Set(queue.slice(pos + 1));
    const frontier = count < MAX_GROWN ? deck.cards.find((c) => c.family === "melody" && c.tuneId === card.tuneId && c.step && c.step.kind !== "hear" && !c.once && !c.run
      && !after.cards[c.id] && !upcoming.has(c.id) && c.id !== card.id && isUnlocked(c, after)) : undefined;
    if (frontier) {
      core.grown.set(card.tuneId, count + 1);
      setQueue((q) => {
        const at = growthIndex(q, pos, card.tuneId, count, (id) => byId.get(id));
        return [...q.slice(0, at), frontier.id, ...q.slice(at)];
      });
    }
  }
  // Set aside, not failed: a miss, a fall back to the player's own pace, or a long fight left by the
  // player comes round once more this session, a few cards later — never immediately back-to-back.
  const comesBack = result === "fail" || (result !== "clean" && !self && (backed > 0 || core.parking));
  core.parking = false;
  if (comesBack && pos + 1 < queue.length && !queue.slice(pos + 1).includes(card.id) && queue.filter((id) => id === card.id).length < 2)
    setQueue((q) => [...q.slice(0, pos + 4), card.id, ...q.slice(pos + 4)]);
}

/** Leaving a visit that was really played: its best pass, at the tempo that pass was played at. */
export function concludePlayed(core: SessionCore): void {
  const { passLog, passes } = core.now;
  core.parking = false;
  // after a reload only the pass log is left to say which tempo belonged to which pass
  const best = core.bestPass ?? passLog.reduce<{ share: number; bpm: number; conditions?: AttemptConditions } | null>(
    (top, p) => (!p.push && !p.settle && p.bpm !== undefined && (!top || p.share > top.share) ? { share: p.share, bpm: p.bpm } : top), null);
  if (best) conclude(core, "ok", best.share, undefined, { bpm: best.bpm, conditions: best.conditions });
  else conclude(core, "ok", Math.max(...passes));
}

/**
 * Explicitly accept this piece as done and exclude it from future sessions/scoring.
 * Unlocks any downstream cards that depended on it without fabricating measured attempts or clean tempos.
 */
export function accept(core: SessionCore): void {
  const { whole, stop, deck, pos, bpm, spotted } = core.now;
  const { setPaused, setAway, setWaiting, setSpot, setBankedBpm, setFreeRide, setSuggestedSpot, setLog, setOutcome, setPhase } = core.set;
  if (!whole) return;
  stop();
  hush();
  setPaused(false);
  setAway(false);
  setWaiting(false);
  setSpot(null);
  const before = core.store;
  const prev = before.cards[whole.id];
  const from = prev?.box ?? 0;
  const nextState = excludeCard(prev, whole);
  const unlocked = deck.cards
    .filter((c) => c.needs === whole.id && !before.cards[c.id])
    .slice(0, 2)
    .map((c) => c.title);
  const n: Store = { ...before, cards: { ...before.cards, [whole.id]: nextState } };
  keepStore(core, n);
  const o: Outcome = {
    id: whole.id,
    at: pos,
    result: "skip",
    excluded: true,
    from,
    to: from,
    bpm,
    share: null,
    secs: Math.round(core.clock.card / 1000),
    also: [],
    spots: spotted,
    ...(unlocked.length ? { unlocked } : {}),
  };
  core.banked = null;
  setBankedBpm(null);
  setFreeRide(false);
  setSuggestedSpot(null);
  setLog((l) => [...l, o]);
  setOutcome(o);
  setPhase("result");
}
