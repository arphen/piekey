import { useCallback, useEffect, useMemo, useState } from "react";
import { createSupport } from "./support";
import { useFollower } from "../follow/useFollower";
import { useSearch } from "../follow/useSearch";
import { type SearchOptions } from "../follow/search";
import { pitchOf } from "../listen/pitch";
import { createAttacks } from "../listen/attacks";
import { createStringTracker, getActiveStringModel, type StringEstimate } from "../listen/stringDetect";
import type { InputApi } from "../listen/useInput";
import { midiOfFrequency } from "../pitchDetection";
import type { NoteResult } from "../core/contract";
import { usePlayback } from "../tunes/usePlayback";
import { mod } from "../musicTheory";
import type { Card, Deck } from "./deck";
import { hush } from "./cues";
import { createEstimator } from "./estimator";
import { createEvidence, type EvidenceLog } from "./evidence";
import { loadStores, seedUnits, today, type LoopMode, type Store } from "./leitner";
import { assignNoteKeys, commandMidis } from "./notekeys";
import { createTrouble, spotCard, type Spot } from "./spot";
import { useChordFollower } from "./useChordFollower";
import { isShared, tuneOf } from "./ids";
import { createBreakdown, weakBars } from "./bars";
import { type SessionOptions, type Phase, type PassEntry, type Outcome, type MemoryStage, type ActKind } from "./session/types";
import { MIN_BPM, MAX_BPM, arrangementOf, SPOT_CLEAN, KEY_IDS_WITH_PREV, KEY_IDS, GAP_BARS, EMPTY, NEXT_TAKE_MS } from "./session/rules";
import { createSessionCore } from "./session/core";
import { bindTo } from "../platform/bind";
import { ACTIONS } from "./session/index";
import { changeMemoryStage } from "./session/phases";
import { countTake, chordsDone, searchDone, soundMissedNote, padUnderPace, followPulse } from "./session/ownPace";
import { recordRun, feelNotes } from "./session/inTime";
import { waitForNote, hearPlaying, countTime, wakeFromRest, watchInput } from "./session/attention";
import { advance } from "./session/course";
import { openCard, introTimer, wakeByNote, afterListening, startLoop } from "./session/opening";
import { judgePass } from "./session/judgePass";

export type { ActKind, Outcome, PassEntry, Phase, SessionOptions } from "./session/types";

/** `tuneIds`: the tune the session belongs to, then any others whose exercises are mixed in. */
export function useSession(deck: Deck, tuneIds: string[], input: InputApi, options: SessionOptions = {}) {
  const [store, setStore] = useState<Store>(() => seedUnits(deck, loadStores(tuneIds)));
  const initQueue = options.initialQueue?.length ? [...options.initialQueue] : null;
  const initTempo = (() => {
    const first = initQueue ? deck.cards.find((c) => c.id === initQueue[0]) : undefined;
    if (!first) return 80;
    const restored = store.cards[first.id]?.bpm ?? first.bpm;
    const min = first.tuneId === tuneIds[0] ? options.tempoBounds?.minBpm ?? MIN_BPM : MIN_BPM;
    const max = first.tuneId === tuneIds[0] ? options.tempoBounds?.targetBpm ?? MAX_BPM : MAX_BPM;
    return Math.min(max, Math.max(min, restored));
  })();
  const [core] = useState(() => createSessionCore(store, initTempo, initQueue ? performance.now() : 0));
  const [actions] = useState(() => bindTo(core, ACTIONS));
  core.store = store;
  const suspended = options.suspended === true;
  const { subscribe: subscribeInput } = input;
  const sessionSubscribe = useCallback<InputApi["subscribe"]>((receive) => subscribeInput((frame) => {
    if (!core.now.suspended) receive(frame);
  }), [core, subscribeInput]);
  const sessionInput = useMemo(() => ({ ...input, subscribe: sessionSubscribe }), [input, sessionSubscribe]);
  const boxesKey = tuneIds.join("|");
  const [queue, setQueue] = useState<string[]>(() => initQueue ?? []);
  const [pos, setPos] = useState(0);
  const [running, setRunning] = useState(() => Boolean(initQueue));
  const [finished, setFinished] = useState(false);
  const [selfGuided, setSelfGuided] = useState(false);
  const [ending, setEnding] = useState(false);
  const [phase, setPhase] = useState<Phase>("intro");
  const [paused, setPaused] = useState(false);
  const inactive = paused || suspended;
  const [away, setAway] = useState(false); // resting after a long silence: a note wakes it
  const [waiting, setWaiting] = useState(false); // the band stopped: play to bring it back
  const [bpm, setBpm] = useState(() => initTempo);
  const [target, setTarget] = useState(() => initTempo); // the tempo this visit is heading for
  const [priorBest, setPriorBest] = useState<number | null>(null);
  const [bankedBpm, setBankedBpm] = useState<number | null>(null);
  const [freeRide, setFreeRide] = useState(false); // the day's target reached: the room shifts, nothing stops
  const [suggestedSpot, setSuggestedSpot] = useState<Spot | null>(null); // quiet bar-drill offer without yanking
  const [decay, setDecay] = useState(0); // 0..1 decorative tension/decay signal for atmosphere & pool
  const [missSerial, setMissSerial] = useState(0); // increments on missed note/pass for decorative decay ripple
  const [takes, setTakes] = useState({ clean: 0, unclean: 0 });
  const [lastTake, setLastTake] = useState<{ hit: number; total: number; clean: boolean } | null>(null);
  const [passes, setPasses] = useState<number[]>([]);
  const [passLog, setPassLog] = useState<PassEntry[]>([]);
  const [settling, setSettling] = useState(false); // true briefly after a forgiven Pass 1 settle-in
  const [loopLocked, setLoopLocked] = useState(false); // adaptive loop tightens to continuous once a pass lands cleanly
  const [tempoLift, setTempoLift] = useState<{ from: number; to: number; key: number } | null>(null);
  const [pushing, setPushing] = useState<{ from: number; to: number } | null>(null);
  const [wrapUp, setWrapUp] = useState(false); // a new phrase has had enough for today: it ends after this pass unless the player stays
  const [learning, setLearning] = useState(false); // a first visit to a phrase
  const [handTempo, setHandTempo] = useState(false); // the last change was by hand: it lands at once, not at the loop
  const [heardBpm, setHeardBpm] = useState<number | null>(null); // the tempo the last pass was actually played at
  const [silent, setSilent] = useState(0);
  const [slowed, setSlowed] = useState(0);
  const [backed, setBacked] = useState(0); // times the band stepped back to the player's own pace
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [log, setLog] = useState<Outcome[]>([]);
  const [loopKey, setLoopKey] = useState(0);
  const [listenKey, setListenKey] = useState(0);
  const [click, setClickState] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem("guitar-session-click");
      if (saved === "0") return false;
      if (saved === "1") return true;
    } catch {
      // storage unavailable
    }
    return true;
  });
  const setClick = useCallback((next: boolean | ((prev: boolean) => boolean)) => {
    setClickState((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      try { localStorage.setItem("guitar-session-click", value ? "1" : "0"); } catch { /* ignore */ }
      return value;
    });
  }, []);
  const [flow, setFlow] = useState(0.5); // how it is going right now, 0..1
  const [run, setRun] = useState(0); // notes landed in a row, right now
  const [nudge, setNudge] = useState(0); // times the app has spoken up in a silence, this card
  const [spotState, setSpot] = useState<(Spot & { key: string }) | null>(null); // a part of this card, taken out
  const [memoryStage, setMemoryStage] = useState<MemoryStage>("page");
  const [spotted, setSpotted] = useState(0); // times that happened, this card
  core.log = log;
  const [attemptKey, setAttemptKey] = useState(0); // a finished exercise played again is a new attempt
  const [pulse, setPulse] = useState<number | null>(null); // the player's own tempo, once the notes come evenly

  useEffect(() => {
    setStore(seedUnits(deck, loadStores(core.now.tuneIds)));
  }, [core, boxesKey]); // eslint-disable-line react-hooks/exhaustive-deps -- a new deck of the same tunes is the effect below
  // a deck with new unit ids (2-bar units) inherits the progress of the units they replace
  useEffect(() => {
    const seeded = seedUnits(deck, core.store);
    if (seeded !== core.store) {
      core.store = seeded;
      setStore(seeded);
    }
  }, [core, deck]);

  const byId = useMemo(() => new Map(deck.cards.map((c) => [c.id, c])), [deck]);
  const whole: Card | undefined = running && !finished ? byId.get(queue[pos]) : undefined;
  const cardKey = whole ? `${pos}:${whole.id}` : "";
  const spot = spotState && spotState.key === cardKey ? spotState : null;
  // the exercise in front of the player: all of it, or the part taken out
  const card = useMemo(() => (whole && spot ? spotCard(whole, spot) : whole), [whole, spot]);
  const memoryExercise = Boolean(whole?.memory && whole.family === "melody" && whole.view === "score");
  const trouble = useMemo(() => (whole ? createTrouble(whole) : null), [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps -- one for every visit
  const breakdown = useMemo(() => (whole ? createBreakdown(whole) : null), [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps -- one for every visit
  const barTune = whole && whole.tuneId !== tuneIds[0] ? whole.tuneId : undefined;
  // the bars the picture says were weak last time: the first pass checks whether they still are
  const checkFirst = useMemo(() => (whole ? weakBars(core.store.bars, whole, barTune) : []), [core, cardKey]); // eslint-disable-line react-hooks/exhaustive-deps -- as it was when the visit began
  const state = card ? store.cards[card.id] : undefined;
  const box = state?.box ?? 0; // 0: new
  // a new exercise whose relatives are already under the fingers needs less leading in
  const level = state?.box ?? (card && (store.credit?.[card.id] ?? 0) >= 0.5 ? 2 : 0);
  const settings = store.settings;
  const listening = input.status === "listening" && !input.paused;
  const tempoBounds = card?.tuneId === tuneIds[0] ? options.tempoBounds : undefined;
  const minTempo = tempoBounds?.minBpm ?? MIN_BPM;
  const maxTempo = tempoBounds?.targetBpm ?? MAX_BPM;
  core.visitSnap = whole
    ? {
        cardId: whole.id,
        phase,
        bpm,
        target,
        startBpm: core.startBpm,
        handTempo,
        heardBpm,
        passes,
        passLog,
        takes,
        lastTake,
        loopLocked,
        freeRide,
        wrapUp,
        slowed,
        backed,
        spotted,
        spot: spot ? { from: spot.from, to: spot.to, first: spot.first, last: spot.last, asked: spot.asked, band: spot.band } : null,
        spotFrom: core.spotFrom,
        memoryStage,
      }
    : null;
  const initialMemory = useMemo(() => {
    const day = today();
    const previous = [...(core.store.history ?? [])].reverse().find((attempt) => attempt.id === whole?.id && attempt.result !== "skip");
    const arrangement = whole && arrangementOf(options, tuneIds, whole.tuneId);
    const review = Boolean(memoryExercise && whole && previous && (previous.result === "clean" || previous.result === "ok")
      && previous.day < day && Boolean(arrangement && previous.arrangementFingerprint === arrangement)
      && (core.store.cards[whole.id]?.due ?? "9999") <= day);
    const practisedToday = (core.store.history ?? []).some((attempt) => attempt.day === day && attempt.result !== "skip" && !isShared(attempt.id) && (tuneOf(attempt.id) ?? tuneIds[0]) === whole?.tuneId);
    // A heard/read card can have been skipped without creating a saved attempt.
    const visitedThisSession = core.log.some((attempt) => !isShared(attempt.id) && byId.get(attempt.id)?.tuneId === whole?.tuneId);
    const rehearsed = memoryExercise && (practisedToday || visitedThisSession);
    return { stage: review ? "hidden" as const : "page" as const, review, rehearsed };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a visit's starting evidence stays fixed while it runs
  }, [core, cardKey]);

  // what this card asks for, given its box — 1 clean own-pace take is enough to bring the band in smoothly
  const isDrill = card?.family === "scales" || card?.family === "technique";
  const needClean = spot
    ? SPOT_CLEAN
    : !card || !card.pace
      ? 0
      : card.fresh
        ? 1 // new notes every time: always read through once first
        : card.view === "chords"
          ? (level <= 2 ? 1 : 0)
          : isDrill
            ? (level <= 1 ? 1 : 0)
            : level <= 2
              ? 1
              : 0;
  const doListen = Boolean(card?.listen && (level <= 1 || card.family === "ear")); // an echo is always heard first
  const heardBefore = Boolean(card && (core.store.cards[card.id]?.seen ?? 0) > 0);

  // notes that work the session instead of the exercise: never heard as part of it
  const hasPrev = pos > 0;
  const keys = useMemo(() => assignNoteKeys(hasPrev ? KEY_IDS_WITH_PREV : KEY_IDS, card ? commandMidis(card) : []), [card, hasPrev]);
  const directKeys = Boolean(card && !card.run && card.step?.kind !== "tune" && card.kind !== "improv");
  const ignore = useMemo(() => new Set(directKeys ? Object.values(keys).filter((m): m is number => m !== null) : []), [keys, directKeys]);

  const midis = useMemo(() => (card && card.view !== "chords" ? card.tl.targets.slice(card.first, card.last + 1).map((t) => t.midi) : []), [card]);
  const goals = useMemo(
    () => (card && card.view === "chords" ? card.tl.targets.slice(card.first, card.last + 1).map((t) => t.chord ?? { required: [], clash: [] }) : []),
    [card],
  );
  const pacing = phase === "pace" && !inactive && Boolean(card) && !selfGuided;
  // an echo, or notes on a string: searched for, one by one, never pushed on by a wrong note
  const searching = Boolean(card && !spot && (card.family === "ear" || (card.family === "fretboard" && card.kind === "onstring")));
  const searchOpts = useMemo((): SearchOptions => {
    if (!card || card.family === "ear") return { anyOctave: true, accept: (played, i) => mod(played) === mod(midis[i] ?? -1) };
    // on a string: the exact note, or an octave up on the E and A strings, where the detector often
    // hears high (so an octave-higher note on an upper string matches too: the string itself is not heard)
    const low = (i: number) => {
      const string = card.steps[card.first + i]?.string;
      return string === 5 || string === 4;
    };
    return { anyOctave: false, accept: (played, i) => played === midis[i] || (low(i) && played === midis[i] + 12), stable: (i) => (low(i) ? 3 : 2) };
  }, [card, midis]);
  const search = useSearch(midis, sessionInput, pacing && searching, searchOpts, ignore);
  const follow = useFollower(midis, sessionInput, pacing && card?.view !== "chords" && !searching, !card?.exact, ignore);
  const chords = useChordFollower(goals, sessionInput, pacing && card?.view === "chords");
  // both hand out a new object every render; these two are the same functions throughout
  const restartFollow = follow.restart;
  const restartChords = chords.restart;
  const restartSearch = search.restart;

  const guideMelody = settings.guide && card?.family === "melody" && !memoryExercise;
  // Adaptive shadow melody: for new/low-box melody & harmony cards (never fresh sight-reading or memory),
  // start gently blended in so it "joins in" from note 1 and melts away as soon as your notes land.
  const shadow = useMemo(() => {
    if (!whole) return null;
    const warmStart = !whole.fresh && !memoryExercise && whole.kind !== "improv" && whole.family !== "technique" && (core.store.cards[whole.id]?.box ?? 0) <= 1 ? 0.36 : 0;
    return createSupport(whole.tl.targets.map((t) => t.t), { warmStart });
  }, [core, cardKey]); // eslint-disable-line react-hooks/exhaustive-deps -- as it was when the visit began
  const loopMode: LoopMode = settings.loop ?? "adaptive";
  const phraseLoops = Boolean(
    card &&
      card.view !== "chords" &&
      !card.run &&
      (card.family === "scales" || card.family === "harmony" || card.family === "melody" || card.family === "reading" || card.family === "ear"),
  );
  // Short phrases (2-bar chunks, 4-bar joins) and drills cycle continuously in a circle by default;
  // only longer sections (> 4 bars) take a live-band turnaround bar while learning.
  const cardBars = card ? card.to - card.from + 1 : 0;
  const longSection = Boolean(
    card &&
      cardBars > 4 &&
      (card.family === "melody" || card.family === "reading" || card.family === "ear"),
  );
  const wantsBreath = phase === "time" && phraseLoops && (
    loopMode === "turnaround" || (loopMode === "adaptive" && longSection && box < 3 && !loopLocked)
  );
  const mix = {
    bpm,
    melody: phase === "listen" || (phase === "time" && guideMelody),
    shadow: phase === "time" && card?.kind !== "improv" && !memoryExercise ? shadow : null,
    fill: phase === "listen" || phase === "time",
    chords: true,
    click: phase === "time" && (Boolean(card?.click) || isDrill) && click,
    pulse: phase === "listen" || phase === "time", // rests are heard as time, at any tempo
    // adaptive live-band turnaround while settling/learning, tightening into continuous groove once locked in
    breath: wantsBreath,
    countIn: true,
    bass: true,
    guide: !memoryExercise || phase === "listen",
    tempoOnLoop: !handTempo, // a decided change is announced and lands where the loop comes round
  };
  // Opt-in gap click: only drop out the band on scale/technique drills when the player explicitly
  // turns on "Band dropouts on scales" in Settings. By default the full band and beat stay on.
  const gapped = Boolean(card && !spot && isDrill && settings.gapClick === true);
  const barBeats = card?.tl.slots[card.from]?.beats ?? 4;
  const gap = gapped ? { on: GAP_BARS * barBeats, off: (box >= 5 ? 2 : 1) * GAP_BARS * barBeats } : null;
  const playback = usePlayback(card?.tl ?? EMPTY, { ...mix, gap }, sessionInput, phase === "time" && listening && !selfGuided && !suspended, !card?.exact, ignore);
  const { play, stop } = playback;
  useEffect(() => {
    if (!suspended) return;
    if (phase === "pace" || phase === "time") core.interrupted = true;
    stop();
    hush();
  }, [core, suspended, phase, stop]);

  const currentConcluded = Boolean(outcome && outcome.at === pos && phase === "result");
  const resumePos = currentConcluded ? pos + 1 : pos;
  const remaining = running && queue.length > 0 ? Math.max(0, queue.length - resumePos) : 0;

  // a new card (or the same one again later in the queue): reset and introduce it
  const estimator = useMemo(() => createEstimator(card?.family === "scales" || card?.family === "technique" ? "scale" : "melody"), [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps -- one for every visit
  // where this visit goes wrong, kept with its attempt
  // eslint-disable-next-line react-hooks/exhaustive-deps -- one for every attempt
  const evidence = useMemo<EvidenceLog>(() => createEvidence(), [cardKey, attemptKey]);
  useEffect(() => openCard(core), [core, cardKey]);

  // intro → first phase (auto timer, or immediately woken by a fresh played note after a brief ringout guard).
  // Never dismiss `result` on a stray played note: the player needs to read what happened first.
  useEffect(() => introTimer(core), [core, phase, card, inactive, box]);

  useEffect(() => wakeByNote(core), [core, phase, card, inactive, selfGuided, sessionSubscribe]);

  // listen: hear it once
  useEffect(() => {
    if (phase !== "listen" || !card || inactive) return;
    core.exposed = true;
    if (memoryExercise) core.memoryHeard = true;
    core.heard = false;
    void play(card.from, card.to, false);
  }, [core, phase, card, inactive, memoryExercise, play, listenKey]);
  useEffect(() => afterListening(core), [core, playback.playing, phase, inactive, card]);

  // at your own pace: count finished takes; starting over mid-take is free
  useEffect(() => countTake(core), [core, phase, follow.done]);
  useEffect(() => chordsDone(core), [core, phase, chords.done]);
  useEffect(() => searchDone(core), [core, phase, search.done]);

  // Keep the completed take, but defer its next action while a menu owns the guitar.
  const takeDone = searching ? search.done : card?.view === "chords" ? chords.done : follow.done;
  useEffect(() => {
    if (phase !== "pace" || inactive || !takeDone) return;
    const id = window.setTimeout(() => core.afterTake?.(), NEXT_TAKE_MS);
    return () => window.clearTimeout(id);
  }, [core, phase, inactive, takeDone]);

  useEffect(() => soundMissedNote(core), [core, phase, card, cardKey, inactive, selfGuided, follow.index, follow.take, follow.wrong]);
  const paceIndex = card?.view === "chords" ? chords.index : follow.index;
  useEffect(() => padUnderPace(core), [core, phase, card, inactive, paceIndex, follow.take]);
  useEffect(() => followPulse(core), [core, phase, card, inactive, follow.index, follow.take]);
  const runNow = phase === "time" && Boolean(card?.run) && !inactive;
  useEffect(() => recordRun(core), [core, runNow, cardKey]);

  // in time: loop with the band
  useEffect(() => startLoop(core), [core, phase, card, inactive, waiting, loopKey, play]);
  useEffect(() => feelNotes(core), [core, playback.results]);
  useEffect(() => judgePass(core), [core, playback.lastPass]);

  // the band waits: any steady note brings it back in
  useEffect(() => waitForNote(core), [core, waiting, inactive, sessionSubscribe]);

  // result → next card: only auto-advance on an explicit skip or when finishing after this pass.
  // Real exercise outcomes wait until the player chooses to move on so they can actually read them.
  useEffect(() => advance(core), [core, phase, inactive, pos, queue.length, outcome, ending]);

  useEffect(() => hearPlaying(core), [core, running, finished, suspended, sessionSubscribe]);
  core.live = { paused: inactive, playing: playback.playing };
  useEffect(() => countTime(core), [core, running, finished, selfGuided]);

  // resting: a steady note wakes the session
  useEffect(() => wakeFromRest(core), [core, away, suspended, sessionSubscribe]);

  // the input went away (unplugged, switched off): hold still, and carry on when it is back
  useEffect(() => watchInput(core), [core, listening, running, finished, selfGuided, suspended]);

  // the contextual key: one action at a time, never the dedicated Next
  const actKind: ActKind | null = phase !== "time" || selfGuided ? null : wrapUp ? "stay" : null;

  useEffect(() => () => hush(), []);

  // ---------- what the screen shows ----------

  const results = useMemo((): NoteResult[] => {
    if (!card) return [];
    if (selfGuided) return card.tl.targets.map(() => null);
    if (phase === "pace" && searching) return card.tl.targets.map((_, i) => (i >= card.first && i - card.first < search.index ? "hit" : null));
    if (phase === "pace" && card.view !== "chords") {
      const out: NoteResult[] = card.tl.targets.map(() => null);
      follow.results.forEach((r, i) => (out[card.first + i] = r));
      return out;
    }
    if (phase === "pace") return card.tl.targets.map((_, i) => (i >= card.first && i < card.first + chords.index ? "hit" : null));
    if (phase === "time") return playback.results.map((r, i) => (i >= card.first && i <= card.last ? r : null));
    return card.tl.targets.map(() => null);
  }, [card, phase, follow.results, chords.index, playback.results, selfGuided, searching, search.index]);
  const heardString = useCallback((midi: number): StringEstimate | null => core.heardStrings.get(midi) ?? null, [core]);
  const trackStrings = running && listening && !inactive && !selfGuided && (phase === "pace" || phase === "time") && card?.view !== "chords";

  useEffect(() => {
    core.heardStrings.clear();
  }, [core, cardKey]);

  useEffect(() => {
    if (!trackStrings) return;
    const tracker = createStringTracker(getActiveStringModel);
    const attacks = createAttacks();
    return subscribeInput((f) => {
      const found = attacks(f);
      const p = pitchOf(f);
      const m = p.frequency !== null ? midiOfFrequency(p.frequency) : null;
      const est = tracker.push(f, m, p.frequency, found.length > 0);
      if (est && est.confidence >= 0.35) core.heardStrings.set(est.midi, est);
    });
  }, [core, trackStrings, subscribeInput]);

  /** The pitch played in place of each missed note: drawn as a shadow next to it. */
  const shadows = useMemo((): (number | null)[] => {
    if (!card || card.view === "chords" || selfGuided) return [];
    const out: (number | null)[] = [];
    if (searching) return out; // a search shows distance, never the note a wrong one stood for
    if (phase === "pace") follow.wrongAt.forEach((m, i) => (out[card.first + i] = follow.results[i] === "miss" ? m : null));
    else if (phase === "time") playback.wrong.forEach((m, i) => (out[i] = playback.results[i] === "miss" ? m : null));
    return out;
  }, [card, phase, follow.wrongAt, follow.results, playback.wrong, playback.results, selfGuided, searching]);

  const active = !card
    ? -1
    : phase === "pace" && searching
      ? search.done ? -1 : card.first + search.index
      : phase === "pace"
      ? card.view === "chords"
        ? chords.done
          ? -1
          : card.first + chords.index
        : follow.done
          ? -1
          : card.first + follow.index
      : playback.activeTarget >= 0
        ? playback.activeTarget
        : phase === "intro" || phase === "time"
          ? card.first
          : -1;

  // What the functions in session/ read, as of this render. Effects run after it.
  core.now = { tuneIds, selfGuided, phase, guideMelody, memoryExercise, mix, card, nudge, follow, stop, restartFollow, restartChords, input, deck, pos, spotted, options, evidence, queue, outcome, byId, running, finished, remaining, currentConcluded, resumePos, minTempo, estimator, maxTempo, target, doListen, needClean, spot, heardBefore, memoryStage, bpm, learning, backed, cardKey, whole, suggestedSpot, inactive, paceIndex, settings, paused, passLog, passes, waiting, listening, playback, restartSearch, wrapUp, actKind, suspended, initialMemory, box, sessionSubscribe, takes, barTune, trouble, ending, chords, searching, search, midis, runNow, play, silent, pushing, breakdown, checkFirst, away };
  core.set = { setStore, setMemoryStage, setLastTake, setTakes, setLoopKey, setQueue, setPos, setFinished, setSelfGuided, setEnding, setPaused, setAway, setLog, setRunning, setBankedBpm, setFlow, setRun, setBpm, setTarget, setHandTempo, setPhase, setSpot, setFreeRide, setSuggestedSpot, setPushing, setWrapUp, setOutcome, setSpotted, setWaiting, setListenKey, setNudge, setPasses, setPriorBest, setAttemptKey, setSlowed, setBacked, setPassLog, setSettling, setLoopLocked, setTempoLift, setDecay, setSilent, setLearning, setHeardBpm, setPulse, setMissSerial };

  return {
    ...actions,
    store,
    settings,
    running,
    finished,
    selfGuided,
    ending,
    queue,
    pos,
    card,
    box,
    phase,
    paused,
    away,
    waiting,
    bpm,
    target,
    priorBest,
    bankedBpm,
    freeRide,
    suggestedSpot,
    decay,
    missSerial,
    needClean,
    doListen,
    takes,
    lastTake,
    passes,
    passLog,
    settling,
    loopMode,
    loopLocked,
    tempoLift,
    // a decided tempo that has not landed yet: shown a pass ahead
    tempoAhead: phase === "time" && heardBpm !== null && heardBpm !== bpm && !handTempo ? bpm : null,
    learning,
    wrapUp,
    pushing,
    actKind,
    breathing: playback.breathing,
    reentry: playback.reentry,
    slowed,
    backed,
    outcome,
    log,
    spot,
    spotted,
    whole,
    follow,
    chords,
    search,
    searching,
    playback: selfGuided ? { ...playback, lastPass: null, drift: null } : playback,
    beat: playback.beat,
    results,
    shadows,
    heardString,
    shadow: memoryExercise ? null : shadow,
    pulse,
    flow,
    run,
    nudge,
    // Do not flash the previous card's visible page before a hidden review's reset effect runs.
    memoryStage: memoryExercise ? spot ? "page" as const : core.memoryVisit === cardKey ? memoryStage : initialMemory.stage : null,
    memoryReview: initialMemory.review,
    toggleMemoryPage: () => changeMemoryStage(core, memoryStage === "page" ? "landmarks" : "page", true),
    keys,
    active,
    click,
    setClick,
    gapped,
    remaining,
    listeningOff: !listening && !selfGuided,
    /** Time spent playing this session, in ms: sitting in front of it doesn't count. */
    elapsed: () => (running ? core.clock.active : 0),
  };
}

export type SessionApi = ReturnType<typeof useSession>;
