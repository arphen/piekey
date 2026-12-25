// An exercise opens, is introduced and heard, and starts.

import { type SessionCore } from "./core";
import { type Phase } from "./types";
import { today } from "../leitner";
import { LEARNING_STEPS, MIN_BPM, WARM_STEP, even, WARM_IN, OPEN_TOP, INTRO_NEW_MS, INTRO_MS, WAKE_GUARD_MS, START_TIME_MS } from "./rules";
import { familyBest, familyStartBpm } from "../technique";
import { passageCeiling } from "../bars";
import { type VisitConfig, enoughBpm, afterPause, startVisit } from "../visit";
import { bandSpotConfig } from "./spots";
import { say } from "../cues";
import { nextPhase } from "./phases";
import { midiOf } from "../../listen/pitch";
import { conclude } from "./results";

/** A new exercise (or the same one again later in the queue): reset, and introduce it. Or go on where it was left. */
export function openCard(core: SessionCore) {
  const { card, stop, cardKey, initialMemory, memoryExercise, maxTempo, minTempo, tuneIds } = core.now;
  const { setMemoryStage, setPhase, setTakes, setLastTake, setPasses, setPassLog, setSettling, setLoopLocked, setTempoLift, setBankedBpm, setFreeRide, setSuggestedSpot, setPushing, setWrapUp, setHandTempo, setHeardBpm, setDecay, setSilent, setSlowed, setBacked, setWaiting, setOutcome, setNudge, setFlow, setRun, setSpot, setSpotted, setPaused, setPriorBest, setLearning, setBpm, setTarget } = core.set;
  if (!card) return;
  stop();
  const restoredVisit = core.pendingRestore && core.pendingRestore.cardId === card.id ? core.pendingRestore : null;
  const restoredPaused = restoredVisit ? core.pendingRestorePaused : false;
  core.pendingRestore = null;
  core.pendingRestorePaused = false;

  const rawState = core.store.cards[card.id];
  const effectivePrev = rawState && rawState.seen > 0 ? rawState : undefined;
  core.cardPreVisit = effectivePrev;
  // Already counted when the player left it: more playing can raise its tempo, not count it again.
  core.visitCommitted = Boolean(restoredVisit?.committed) || core.resumeCounted === cardKey;
  core.resumeCounted = "";
  core.bestPass = null;
  core.memoryHeard = Boolean(restoredVisit?.heard);

  core.timeStarts = 0;
  core.banked = restoredVisit?.banked ? { ...restoredVisit.banked, conditions: { ...restoredVisit.banked.conditions } } : null;
  core.backFrom = null;
  core.parking = false;
  core.barBook = core.store.bars ?? {};
  core.checked = Boolean(restoredVisit && restoredVisit.passes.length > 0);
  core.unit = null;
  core.holds = 0;
  core.returnTo = null;
  core.ownTempo = null;
  core.memoryVisit = cardKey;
  const stage = restoredVisit ? restoredVisit.memoryStage : initialMemory.stage;
  setMemoryStage(stage);
  core.memorySeen = new Set(
    restoredVisit
      ? restoredVisit.memorySeen.length ? restoredVisit.memorySeen : [stage]
      : memoryExercise ? [initialMemory.stage] : [],
  );
  // A later-day task is still rehearsed if this tune has already been practised today.
  core.exposed = restoredVisit ? restoredVisit.exposed || restoredVisit.passes.length > 0 : initialMemory.rehearsed;
  core.interrupted = Boolean(restoredVisit);
  core.assessment = undefined;
  core.assessedBpm = undefined;
  core.manualTempoChanged = false;
  const now = performance.now();
  core.clock = { ...core.clock, card: restoredVisit?.cardMs ?? 0, event: now, nudges: 0 };
  const restoredPhase: Phase = restoredVisit
    ? restoredVisit.phase === "pace" || restoredVisit.phase === "time"
      ? restoredVisit.phase
      : restoredVisit.passes.length > 0 ? "time" : "intro"
    : "intro";
  setPhase(restoredPhase);
  setTakes(restoredVisit ? { ...restoredVisit.takes } : { clean: 0, unclean: 0 });
  setLastTake(restoredVisit?.lastTake ? { ...restoredVisit.lastTake } : null);
  setPasses(restoredVisit && !restoredVisit.committed ? [...restoredVisit.passes] : []);
  setPassLog(restoredVisit ? [...restoredVisit.passLog] : []);
  setSettling(false);
  setLoopLocked(Boolean(restoredVisit?.loopLocked));
  setTempoLift(null);
  setBankedBpm(restoredVisit?.banked?.bpm ?? null);
  setFreeRide(Boolean(restoredVisit?.freeRide));
  setSuggestedSpot(null);
  setPushing(null);
  setWrapUp(Boolean(restoredVisit?.wrapUp));
  setHandTempo(Boolean(restoredVisit?.handTempo));
  setHeardBpm(restoredVisit?.heardBpm ?? null);
  setDecay(0);
  setSilent(0);
  setSlowed(restoredVisit?.slowed ?? 0);
  setBacked(restoredVisit?.backed ?? 0);
  setWaiting(false);
  setOutcome(null);
  setNudge(0);
  setFlow(0.5);
  setRun(0);
  // A bar that worked alone with the band needs the tempo of the whole to go back to; without it, back to the whole
  const restoredSpot = restoredVisit?.spot && (!restoredVisit.spot.band || restoredVisit.unit) ? restoredVisit.spot : null;
  setSpot(restoredSpot ? { ...restoredSpot, key: cardKey } : null);
  if (restoredSpot && restoredVisit?.spotFrom) core.spotFrom = restoredVisit.spotFrom;
  setSpotted(restoredVisit?.spotted ?? 0);
  if (restoredPaused) setPaused(true);
  const cardState = effectivePrev;
  const prior = rawState?.bestCleanBpm ?? null;
  core.priorBest = prior;
  setPriorBest(prior);
  const day = today();
  // a tempo reached today is a known ceiling: a re-climb is quick
  const todayBest = (core.store.history ?? []).reduce((top, a) => (a.id === card.id && a.day === day && a.result === "clean" && a.conditions?.source !== "self" ? Math.max(top, a.bpm) : top), 0);
  const known = Math.max(prior ?? 0, todayBest);
  const climbs = card.goalBpm > card.bpm && !card.run;
  const isLearning = Boolean(card.family === "melody" && card.step && LEARNING_STEPS.has(card.step.kind) && !cardState && !memoryExercise);
  const restored = rawState?.bpm ?? card.bpm;
  const canWarmIn = Boolean(climbs && !memoryExercise && known > 0);
  // a spider permutation met for the first time starts near the family's level, not at its own start
  const family = card.family === "technique" ? familyBest(card.id, core.store.cards) : 0;
  const start = isLearning
    ? MIN_BPM // every new phrase starts slow, in time; a clean first pass moves it up quickly anyway
    : canWarmIn
      ? Math.max(card.bpm, Math.min(known - WARM_STEP, even(known * WARM_IN)))
      : !cardState && family > 0
        ? familyStartBpm(card.id, card.bpm, core.store.cards)
        : restored;
  const tempo = Math.min(maxTempo, Math.max(minTempo, start));
  // a passage never played clean: its real ceiling is its weakest bar, once every bar has held up
  const real = known > 0 || card.family !== "melody" ? null : passageCeiling(core.store.bars, card, card.tuneId !== tuneIds[0] ? card.tuneId : undefined);
  const ceiling = Math.min(maxTempo, Math.max(tempo, known > 0 ? known : real ?? (family > 0 ? family : card.goalBpm)));
  const drill = card.family === "scales" || card.family === "technique";
  const cfg: VisitConfig = {
    learning: isLearning,
    climbs,
    ceiling,
    enough: isLearning ? Math.min(maxTempo, Math.max(minTempo, enoughBpm(card.goalBpm))) : null,
    floor: minTempo,
    top: drill ? maxTempo : Math.min(maxTempo, Math.max(ceiling, even(card.goalBpm * OPEN_TOP))),
    canPace: !card.run && card.kind !== "improv",
    drill,
    targetAccuracy: core.store.settings.targetAccuracy,
  };
  core.visitCfg = cfg;
  if (restoredSpot?.band && restoredVisit?.unit) {
    core.unit = { bpm: restoredVisit.unit.bpm, visit: afterPause({ ...restoredVisit.unit.visit, push: null }), cfg };
    core.visitCfg = bandSpotConfig(core, restoredVisit.unit.bpm);
  }
  core.visit = restoredVisit?.visitState ? afterPause({ ...restoredVisit.visitState, shares: [...(restoredVisit.visitState.shares ?? [])], push: null }) : startVisit(cfg, performance.now());
  setLearning(isLearning);
  const liveBpm = restoredVisit ? Math.min(maxTempo, Math.max(minTempo, restoredVisit.bpm)) : tempo;
  const liveTarget = restoredVisit ? Math.min(maxTempo, Math.max(liveBpm, restoredVisit.target)) : ceiling;
  core.startBpm = restoredVisit?.startBpm ?? tempo;
  setBpm(liveBpm);
  setTarget(liveTarget);
  if (!restoredVisit && core.store.settings.voice) say(card.title);
}

/** intro → first phase, by itself after a moment. */
export function introTimer(core: SessionCore) {
  const { phase, card, inactive, box } = core.now;
  if (phase !== "intro" || !card || inactive) return;
  const id = window.setTimeout(() => nextPhase(core, "intro"), box === 0 ? INTRO_NEW_MS : INTRO_MS);
  return () => window.clearTimeout(id);
}

/**
 * …or at once, woken by a fresh note after a brief ringout guard. A stray note never dismisses `result`: the player
 * needs to read what happened first.
 */
export function wakeByNote(core: SessionCore) {
  const { phase, card, inactive, selfGuided, sessionSubscribe } = core.now;
  if (phase !== "intro" || !card || inactive || selfGuided) return;
  const entered = performance.now();
  let seenQuiet = false;
  let steady = 0;
  let lastMidi: number | null = null;
  let fired = false;
  return sessionSubscribe((f) => {
    if (fired) return;
    const m = midiOf(f);
    if (m === null || f.rms < 0.012) {
      seenQuiet = true;
      steady = 0;
      lastMidi = null;
      return;
    }
    if (f.now - entered < WAKE_GUARD_MS || !seenQuiet) return;
    steady = m === lastMidi ? steady + 1 : 1;
    lastMidi = m;
    if (steady < 3) return;
    fired = true;
    nextPhase(core, "intro");
  });
}

export function afterListening(core: SessionCore) {
  const { phase, inactive, playback, card } = core.now;
  if (phase !== "listen" || inactive) return;
  if (playback.playing) core.heard = true;
  else if (core.heard) {
    core.heard = false;
    if (card?.once && !core.returnTo) conclude(core, "clean");
    else nextPhase(core, "listen");
  }
}

/** In time: loop with the band. */
export function startLoop(core: SessionCore) {
  const { phase, card, inactive, waiting, play } = core.now;
  if (phase !== "time" || !card || inactive || waiting) return;
  const id = window.setTimeout(() => {
    core.manualTempoChanged = false;
    void play(card.from, card.to, true);
  }, core.timeStarts++ === 0 ? START_TIME_MS : 250);
  return () => window.clearTimeout(id);
}
