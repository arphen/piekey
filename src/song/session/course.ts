// The way through the session: starting, going on, stepping back, leaving and coming back.

import * as Tone from "tone";
import { ensureAudio } from "../../audio/context";
import { finishTake } from "../../audio/recorder";
import { uid } from "../../core/uid";
import { keepPracticeWrite } from "../../platform/practiceWindow";
import { absoluteId, saveCarry } from "../carry";
import { hush } from "../cues";
import { isExcluded, planExtra, planSession, today } from "../leitner";
import type { SessionSnapshot, VisitSnapshot } from "../resume";
import { meanShare } from "../stats";
import type { SessionCore } from "./core";
import { enterTime, nextPhase } from "./phases";
import { keepStore } from "./progress";
import { commitBanked, conclude, concludePlayed, conditionsFor } from "./results";
import { arrangementOf, RESULT_MS, SKIPPED_MS } from "./rules";
import { endSpot } from "./spots";

// ---------- moving through the session ----------

/** Call from a click: audio and the input can only start inside one; after that the session runs itself. */
export function begin(core: SessionCore, plan: string[], self = false): void {
  const { input } = core.now;
  const { setQueue, setPos, setFinished, setSelfGuided, setEnding, setPaused, setAway, setLog, setRunning } = core.set;
  ensureAudio();
  void Tone.start().catch(() => undefined);
  setQueue(plan);
  setPos(0);
  setFinished(false);
  setSelfGuided(self);
  setEnding(false);
  setPaused(false);
  setAway(false);
  core.lostInput = false;
  setLog([]);
  core.grown = new Map();
  core.recorded = { outcomes: 0, ms: 0 };
  const now = performance.now();
  core.clock = { active: 0, card: 0, heard: now, event: now, nudges: 0 };
  setRunning(true);
  if (!self && (input.status === "idle" || input.status === "error")) void input.start();
}

export function start(core: SessionCore): void {
  const { deck } = core.now;
  begin(core, planSession(deck, core.store, today()));
}

export function finish(core: SessionCore): void {
  const { stop } = core.now;
  const { setFinished, setEnding } = core.set;
  commitBanked(core);
  stop();
  hush();
  setFinished(true);
  setEnding(false);
  // what this session did not reach comes first next time; a session played through leaves nothing
  {
    const q = core.now.queue;
    const p = core.now.pos;
    const doneNow = Boolean(core.now.outcome && core.now.outcome.at === p && core.now.phase === "result");
    const played = new Set(core.log.filter((o) => o.result !== "skip").map((o) => o.id));
    if (doneNow && core.now.outcome) played.add(core.now.outcome.id);
    const left = q.slice(doneNow ? p + 1 : p).filter((id) => !played.has(id)).flatMap((id) => {
      const c = core.now.byId.get(id);
      return c && !c.once ? [absoluteId(c)] : [];
    });
    if (q.length) saveCarry(left, today());
  }
  const fresh = core.log.slice(core.recorded.outcomes).filter((o) => o.result !== "skip");
  const ms = core.clock.active - core.recorded.ms;
  core.recorded = { outcomes: core.log.length, ms: core.clock.active };
  if (!fresh.length) return;
  const entry = {
    uid: uid(),
    date: today(),
    minutes: Math.max(1, Math.round(ms / 60000)),
    cards: fresh.length,
    clean: fresh.filter((o) => o.result === "clean" && o.conditions?.source !== "self").length,
    share: meanShare(fresh) ?? undefined,
  };
  const n = { ...core.store, sessions: [...core.store.sessions, entry].slice(-200) };
  keepStore(core, n);
}

/** Snapshot of an unfinished session (including operational state of the open exercise) so it can be resumed across exits or reloads. */
export function snapshot(core: SessionCore, includeInactive = false): SessionSnapshot | null {
  if (!includeInactive && !core.now.running) return null;
  const q = core.now.queue;
  if (!q.length) return null;
  const p = core.now.pos;
  const doneNow = Boolean(core.now.outcome && core.now.outcome.at === p && core.now.phase === "result");
  const nextPos = doneNow ? p + 1 : p;
  if (nextPos >= q.length) return null;
  const liveVisit = core.visitSnap;
  const visitSnap: VisitSnapshot | null =
    !doneNow && liveVisit && liveVisit.cardId === q[nextPos]
      ? {
          ...liveVisit,
          passes: [...liveVisit.passes],
          passLog: liveVisit.passLog.slice(-16),
          takes: { ...liveVisit.takes },
          lastTake: liveVisit.lastTake ? { ...liveVisit.lastTake } : null,
          banked: core.banked ? { ...core.banked, conditions: { ...core.banked.conditions } } : null,
          memorySeen: [...core.memorySeen],
          exposed: core.exposed,
          heard: core.memoryHeard,
          committed: core.visitCommitted,
          cardMs: Math.round(core.clock.card),
          visitState: { ...core.visit, shares: [...core.visit.shares], push: core.visit.push ? { ...core.visit.push } : null },
          unit: core.unit ? { bpm: core.unit.bpm, visit: { ...core.unit.visit, shares: [...core.unit.visit.shares], push: null } } : null,
        }
      : null;
  if (nextPos === 0 && core.log.length === 0 && !visitSnap) return null;
  return {
    queue: [...q],
    pos: nextPos,
    log: [...core.log],
    selfGuided: core.now.selfGuided,
    activeMs: Math.round(core.clock.active),
    recordedOutcomes: core.recorded.outcomes,
    recordedMs: Math.round(core.recorded.ms),
    visit: visitSnap,
  };
}

/** Restore a saved partial session right where the player left off, including mid-exercise operational state. */
export function resumeFrom(core: SessionCore, saved: SessionSnapshot, opts?: { paused?: boolean }): void {
  const { input } = core.now;
  const { setQueue, setPos, setFinished, setSelfGuided, setEnding, setPaused, setAway, setLog, setRunning } = core.set;
  if (!saved.queue.length || saved.pos >= saved.queue.length) return;
  const startPaused = Boolean(opts?.paused);
  if (!startPaused) {
    ensureAudio();
    void Tone.start().catch(() => undefined);
  }
  core.pendingRestore = saved.visit ?? null;
  core.pendingRestorePaused = startPaused;
  setQueue([...saved.queue]);
  setPos(saved.pos);
  setFinished(false);
  setSelfGuided(saved.selfGuided);
  setEnding(false);
  setPaused(startPaused);
  setAway(false);
  core.lostInput = false;
  const restoredLog = [...saved.log];
  core.log = restoredLog;
  setLog(restoredLog);
  core.recorded = { outcomes: saved.recordedOutcomes, ms: saved.recordedMs };
  const now = performance.now();
  core.clock = { active: saved.activeMs, card: saved.visit?.cardMs ?? 0, heard: now, event: now, nudges: 0 };
  setRunning(true);
  if (!startPaused && !saved.selfGuided && (input.status === "idle" || input.status === "error")) void input.start();
}

/** Resume an ended-early session from the summary screen, picking up at the next unfinished exercise. */
export function resume(core: SessionCore): boolean {
  const { running, finished, remaining, currentConcluded, resumePos, queue, selfGuided, input } = core.now;
  const { setPos, setFinished, setEnding, setPaused, setAway } = core.set;
  if (!running || !finished || remaining <= 0) return false;
  ensureAudio();
  void Tone.start().catch(() => undefined);
  const now = performance.now();
  core.clock = { ...core.clock, heard: now, event: now };
  // Stopping mid-exercise already counted its clean pass: carrying on must not count it twice.
  const counted = !currentConcluded && core.log.some((o) => o.at === resumePos && o.id === queue[resumePos] && o.result !== "skip");
  core.resumeCounted = counted ? `${resumePos}:${queue[resumePos]}` : "";
  setPos(resumePos);
  setFinished(false);
  setEnding(false);
  setPaused(false);
  setAway(false);
  if (!selfGuided && (input.status === "idle" || input.status === "error")) void input.start();
  return true;
}

export function keepGoing(core: SessionCore, planned?: readonly string[]): boolean {
  const { byId, queue, pos, deck } = core.now;
  const { setQueue, setPos, setFinished, setPaused, setAway } = core.set;
  ensureAudio();
  void Tone.start().catch(() => undefined);
  const curStore = core.store;
  let more: string[] = [];
  if (planned?.length) {
    more = planned.filter((id) => byId.has(id) && !isExcluded(curStore.cards[id]));
  }
  if (!more.length) {
    const done = new Set(core.log.filter((o) => o.result !== "skip").map((o) => o.id));
    const lastId = queue[pos];
    if (lastId) done.add(lastId);
    const count = Math.max(2, curStore.settings.newPerSession);
    const seen = new Set(done);
    const take = (ids: string[]) => {
      for (const id of ids) {
        if (more.length >= 4 || seen.has(id)) continue;
        seen.add(id);
        more.push(id);
      }
    };
    take(planSession(deck, curStore, today(), seen, count));
    // If the tune's opening isn't Box 2 yet, ignore `after` gating so the player can keep going with scales/harmony/reading
    if (more.length < 2) take(planSession(deck, curStore, today(), seen, count, true));
    if (more.length < 2) take(planExtra(deck, curStore, 4));
    if (more.length < 2) take(deck.intro.filter((id) => !seen.has(id) && !isExcluded(curStore.cards[id]) && !byId.get(id)?.once));
    // Last resort on a tiny deck where every card was just played: replay lowest-box active cards instead of dead-ending
    if (!more.length) more = planExtra(deck, curStore, 4);
    if (!more.length) more = deck.intro.filter((id) => !isExcluded(curStore.cards[id]) && !byId.get(id)?.once).slice(0, 4);
  }
  if (!more.length) return false;
  const now = performance.now();
  core.clock = { ...core.clock, heard: now, event: now };
  setQueue((q) => [...q, ...more]);
  setPos(queue.length);
  setFinished(false);
  setPaused(false);
  setAway(false);
  return true;
}

export function exit(core: SessionCore): SessionSnapshot | null {
  const { running, finished, stop } = core.now;
  const { setRunning, setFinished } = core.set;
  if (running && !finished) finish(core);
  const saved = running ? snapshot(core, true) : null;
  stop();
  hush();
  setRunning(false);
  setFinished(false);
  return saved;
}

export function skip(core: SessionCore): void {
  const { card, spot, phase, stop, selfGuided, passes, pos, queue } = core.now;
  const { setPaused, setAway, setPos } = core.set;
  if (!card) return;
  setPaused(false);
  setAway(false);
  if (spot && phase !== "result") endSpot(core);
  else if (card.once && phase === "listen") conclude(core, "clean");
  else if (phase === "intro" || phase === "listen") nextPhase(core, phase);
  else if (phase === "pace") {
    // An echo, or notes found on the neck: there is no band to go on to
    if (card.family === "ear" || card.family === "fretboard") conclude(core, "skip");
    else {
      stop();
      enterTime(core);
    }
  } else if (phase === "time") {
    if (core.banked) {
      const b = core.banked;
      conclude(core, "clean", b.share, undefined, { bpm: b.bpm, conditions: b.conditions });
    } else if (!selfGuided && passes.length >= 2) concludePlayed(core);
    else conclude(core, "skip");
  }
  else if (pos + 1 < queue.length) setPos(pos + 1);
  else finish(core);
}

/** Step back to the previous exercise in this session, banking any earned clean pass first. */
export function prev(core: SessionCore): void {
  const { running, finished, pos, stop } = core.now;
  const { setPaused, setAway, setWaiting, setEnding, setSpot, setPos } = core.set;
  if (!running || finished || pos <= 0) return;
  commitBanked(core);
  stop();
  hush();
  setPaused(false);
  setAway(false);
  setWaiting(false);
  setEnding(false);
  setSpot(null);
  setPos((p) => Math.max(0, p - 1));
}

/** On to the next exercise, from wherever this one is. If a clean pass was already banked in Free Ride, bank it cleanly! */
export function next(core: SessionCore): void {
  const { card, phase, selfGuided, passes, bpm, options, tuneIds, pos, queue } = core.now;
  const { setPaused, setAway, setPos } = core.set;
  if (!card) return;
  setPaused(false);
  setAway(false);
  hush();
  if (phase !== "result") {
    if (!selfGuided && core.banked) {
      const b = core.banked;
      conclude(core, "clean", b.share, undefined, { bpm: b.bpm, conditions: b.conditions });
      return;
    }
    // leaving a visit that was really played: it stays in its box and, after a long fight, it is
    // set aside to come back a few exercises later. Nothing is a failure.
    if (!selfGuided && phase === "time" && passes.length >= 2) {
      concludePlayed(core);
      return;
    }
    let recordingId: string | undefined;
    if (selfGuided && card.run) {
      const rec = core.take;
      core.take = null;
      recordingId = `take-${uid()}`;
      void keepPracticeWrite(finishTake({ id: recordingId, tuneId: card.tuneId, cardId: card.id, day: today(), at: Date.now(), bpm, share: null, conditions: conditionsFor(core, phase === "time" ? "fixed" : "own-pace"), arrangementFingerprint: arrangementOf(options, tuneIds, card.tuneId) }, rec));
    }
    conclude(core, selfGuided ? "ok" : "skip", null, recordingId);
  }
  else if (pos + 1 < queue.length) setPos(pos + 1);
  else finish(core);
}

export function finishAfterPass(core: SessionCore): void {
  const { phase, selfGuided, waiting, listening } = core.now;
  const { setEnding } = core.set;
  if (phase === "result" || phase === "intro" || phase === "listen" || selfGuided || waiting || !listening) finish(core);
  else setEnding(true);
}

export function continueWithoutScoring(core: SessionCore): void {
  const { setSelfGuided, setPaused, setAway, setWaiting, setPasses, setLastTake, setTakes, setFlow, setRun, setLoopKey } = core.set;
  setSelfGuided(true);
  setPaused(false);
  setAway(false);
  setWaiting(false);
  core.lostInput = false;
  core.interrupted = true;
  setPasses([]);
  core.bestPass = null;
  setLastTake(null);
  setTakes({ clean: 0, unclean: 0 });
  setFlow(0.5);
  setRun(0);
  setLoopKey((value) => value + 1);
}

/**
 * The same exercise in another shape: `to` takes `from`'s place wherever the session has it,
 * and the current visit starts over (a new shape is new music, so it opens at the player's pace).
 */
export function swap(core: SessionCore, from: string, to: string): void {
  const { queue } = core.now;
  const { setPaused, setAway, setWaiting, setSpot, setQueue } = core.set;
  if (from === to || !queue.includes(from)) return;
  if (core.now.card?.id === from) commitBanked(core); // the clean pass already earned in the old shape counts
  if (!core.now.suspended) setPaused(false);
  setAway(false);
  setWaiting(false);
  setSpot(null);
  setQueue((q) => q.map((id) => (id === from ? to : id)));
}

// result → next card: only auto-advance on an explicit skip or when finishing after this pass.
// Real exercise outcomes wait until the player chooses to move on so they can actually read them.
export function advance(core: SessionCore) {
  const { phase, inactive, outcome, ending, pos, queue } = core.now;
  const { setPos } = core.set;
  if (phase !== "result" || inactive) return;
  const autoSkip = outcome?.result === "skip" && !outcome.excluded;
  if (!autoSkip && !ending) return;
  const id = window.setTimeout(
    () => {
      if (ending) finish(core);
      else if (pos + 1 < queue.length) setPos(pos + 1);
      else finish(core);
    },
    autoSkip ? SKIPPED_MS : RESULT_MS,
  );
  return () => window.clearTimeout(id);
}
