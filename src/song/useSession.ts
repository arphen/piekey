import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { createSupport } from "./support";
import { useFollower } from "../follow/useFollower";
import { useSearch } from "../follow/useSearch";
import { searchSummary, type SearchOptions } from "../follow/search";
import { loadEcho, recordCall, saveEcho } from "./echoStats";
import { loadNeck, recordSet, saveNeck } from "./neckStats";
import { midiOf, pitchOf } from "../listen/pitch";
import { createAttacks } from "../listen/attacks";
import { createStringTracker, getActiveStringModel, type StringEstimate } from "../listen/stringDetect";
import type { InputApi } from "../listen/useInput";
import { midiOfFrequency } from "../pitchDetection";
import type { NoteResult } from "../core/contract";
import { uid } from "../core/uid";
import type { Timeline } from "../tunes/order";
import { usePlayback } from "../tunes/usePlayback";
import { assessTiming } from "../tunes/scoring";
import { latencyMeasured } from "../audio/latency";
import { isTimingTrusted, measuredNoiseFloorMs } from "../listen/timingAudit";
import { mod } from "../musicTheory";
import type { Card, Deck } from "./deck";
import { bassHint, chime, glint, hintNote, hush, lift, padChord, say } from "./cues";
import { createEstimator } from "./estimator";
import { cleanTake, takeShare } from "./judge";
import { noteName } from "./deck";
import { finishTake, record } from "../audio/recorder";
import { keepPracticeWrite } from "../platform/practiceWindow";
import { createEvidence, type EvidenceLog } from "./evidence";
import { applyResult, carryOver, excludeCard, headStart, isExcluded, loadStores, logAttempt, planExtra, planSession, restoreCard, saveStores, seedUnits, today, unlocked as isUnlocked, type AttemptConditions, type CardState, type LoopMode, type Result, type Settings, type Store } from "./leitner";
import { absoluteId, saveCarry } from "./carry";
import { assignNoteKeys, commandMidis } from "./notekeys";
import { createTrouble, spotCard, spotOf, type Spot } from "./spot";
import { meanShare } from "./stats";
import { useChordFollower } from "./useChordFollower";
import { isShared, tuneOf } from "./ids";
import type { SessionSnapshot, VisitSnapshot } from "./resume";
import { growthIndex } from "./planner";
import { familyBest, familyStartBpm } from "./technique";
import { barsHeard, createBreakdown, passageCeiling, updateBars, weakBars, type BarBook } from "./bars";
import { afterPause, effectivePass, enoughBpm, manualTempo, startVisit, stay, visitPass, type VisitConfig, type VisitState } from "./visit";

// Runs a practice session without touching the computer. Each card goes
//   intro → (listen) → (at your own pace) → in time with the band → result
// and the next card comes up by itself. The session reacts to how the playing goes rather than
// telling the player what to do:
//
// At your own pace the cursor waits for every note, and starting over (from the top or a few
// notes back) is followed, not punished: only finished takes count, and a take is clean when
// (nearly) every note landed first time. The tempo the notes come at is measured.
//
// In time, the tempo follows the rules in visit.ts: a clean pass closes part of the gap to the
// player's ceiling (their best on this card, or the song's tempo for new material), a rough pass
// holds, falling apart twice steps down, mostly wrong twice sends the band away until a take at the
// player's own pace is clean again. Missing never ends an exercise: the first passes of a visit
// are orientation, a long fight only suggests moving on, and the player leaves when they want. A
// brand-new phrase starts slow in time (♩40) and, once it holds up, has had enough for today. A
// pass with nothing heard doesn't count; a few of those in a row and the band waits for a note.
//
// A long piece that keeps falling apart in the same bar has that bar taken out (spot.ts): heard
// once, then at the player's own pace with fingering and note names showing, a couple of clean
// times through, and back into the piece.
//
// Silence is answered too: after a few seconds without a note the next one is played quietly,
// later the passage is played again, and after a long while the session rests (and stops
// counting time) until a note wakes it. Losing the audio input pauses it; it resumes on its own.

export type Phase = "intro" | "listen" | "pace" | "time" | "result";
type MemoryStage = "page" | "landmarks" | "hidden";

const INTRO_NEW_MS = 1400;
const INTRO_MS = 800;
const NEXT_TAKE_MS = 650;
const START_TIME_MS = 450;
const RESULT_MS = 1500; // used only when ending ("Finish after this pass")
const SKIPPED_MS = 500;
const WAKE_GUARD_MS = 280; // brief ringout guard before a played note dismisses intro
const MAX_UNCLEAN = 4; // an echo or a set of notes on the neck: finished takes that weren't clean before it is done
const PULSE_NOTES = 4; // notes in a row that must come evenly for the player to have a tempo
const PULSE_SPREAD = 0.35; // how far apart the slowest and fastest of them may be (share of the beat)
const UNDER = 0.88; // the click starts this far under the player's own tempo
const WARM_IN = 0.92; // returning cards start ~8% under prior best so the hands warm in before climbing
const WARM_STEP = 4; // ... and at least this far under it
const MIN_BPM = 40; // every new phrase starts here, in time
const MAX_BPM = 240;
const OPEN_TOP = 1.15; // a tune's material may be pushed this far past the song's tempo; drills are open-ended
const BACK_IN = 0.8; // after going back to the player's own pace the band comes in this far under where it was
const SILENT_PASSES = 3; // then the band waits for you
const HEARD_FRAMES = 6; // frames with a pitch for a pass to count as played
const IDLE_MS = 12000; // without a note for this long, the session's clock stands still
const NUDGE_MS = 8000; // of silence at the player's own pace: the next note, quietly
const NUDGES = 2;
const REPLAY_MS = 12000; // after the last nudge: the passage again
const AWAY_MS = 75000; // of silence: the session rests until a note wakes it
const SOUND_RMS = 0.006; // louder than this is somebody playing
const SPOT_CLEAN = 2; // clean times through a spot before the piece carries on
const MAX_SPOTS = 3; // spots taken out of one exercise in one visit
const SPOT_NUDGE_MS = 3000; // in a spot, the next note sounds this soon: it is there to be shown
const PROMPT_SECS = [4, 3.5, 3, 2.4, 1.8, 1.4]; // by box: seconds a note on the neck may take to be found
const WEAK_BAR = 0.7; // a run-through's bar with fewer of its notes than this is worked on next time
const RUN_CLEAN = 0.9;
const GAP_BARS = 2; // bars with the band, then bars without it (when opt-in gap click is enabled)

const EMPTY: Timeline = { slots: [], targets: [], comp: [], total: 0 };
/** `localStorage["guitar-debug-neck"] = "1"` logs what the detector heard on string cards. */
const neckDebug = () => {
  try {
    return localStorage.getItem("guitar-debug-neck") === "1";
  } catch {
    return false;
  }
};
const NO_VISIT: VisitConfig = { learning: false, climbs: false, ceiling: 80, enough: null, floor: MIN_BPM, top: MAX_BPM, canPace: false, drill: false };
/** A first visit to a phrase of a tune: it is learnt today and consolidates overnight. */
const LEARNING_STEPS = new Set(["new", "review", "join", "section"]);
const MAX_GROWN = 4; // frontier units a tune's plan may grow by in one session
const BAR_START = 0.8; // a bar broken down out of a unit starts this far under the unit's tempo
const BAR_HOLDS = 0.9; // ... and holds once it lands clean at this share of it
const REJOIN = 0.95; // it rejoins the unit just under where the unit was working
// "act" is the contextual key (stay on it, push, keep at it); "next" stays dedicated and unconditional
const KEY_IDS = ["hear", "pace", "time", "next", "act"];
const KEY_IDS_WITH_PREV = ["hear", "pace", "time", "next", "prev", "act"];
const even = (bpm: number) => Math.round(bpm / 2) * 2;

export interface PassEntry {
  share: number;
  settle?: boolean; // orientation: did not penalize or skew profile
  clean?: boolean;
  push?: boolean; // played during a push above tempo: counts for nothing
  reason?: "clean" | "settle" | "timing" | "notes" | "push";
  bpm?: number;
}

/** What the contextual key does right now, if anything. */
export type ActKind = "stay";

export interface Outcome {
  id: string;
  at: number; // position in the session queue
  result: Result;
  from: number; // box before
  to: number;
  bpm: number;
  share: number | null; // notes landed, 0..1
  secs: number; // spent on it, playing
  also: { id: string; from: number; to: number }[]; // relatives it carried up a box
  spots: number; // parts of it that were taken out and worked on
  secret?: string; // what a tune without a name turned out to be
  bars?: { bar: number; share: number }[]; // a run-through, bar by bar
  recordingId?: string;
  conditions?: AttemptConditions;
  priorBest?: number | null; // demonstrated clean peak BPM before this visit
  startBpm?: number; // BPM this visit started at
  newBest?: boolean; // true when this visit beat priorBest (or set the first clean peak)
  unlocked?: string[]; // titles of exercises newly unlocked by reaching Box 2 (or accepting a blocker)
  excluded?: boolean; // true when the player accepted and excluded this piece from future sessions
}

/** Notes landed per printed bar over a card's range. */
function barShares(card: Card, results: readonly NoteResult[]): { bar: number; share: number }[] {
  const by = new Map<number, [number, number]>();
  for (let i = card.first; i <= card.last; i++) {
    const r = results[i];
    if (!r) continue;
    const bar = card.tl.targets[i].bar;
    const t = by.get(bar) ?? [0, 0];
    by.set(bar, [t[0] + 1, t[1] + (r === "hit" ? 1 : 0)]);
  }
  return [...by].sort((a, b) => a[0] - b[0]).map(([bar, [n, hit]]) => ({ bar, share: hit / n }));
}

export interface SessionOptions {
  suspended?: boolean; // a modal owns the shared input; do not wake or advance the session beneath it
  gap?: ReadonlySet<string>; // scale exercises to play in time with gaps in the band whatever their box (a focus on time)
  arrangementFingerprint?: string;
  arrangementFingerprints?: ReadonlyMap<string, string>;
  tempoBounds?: { minBpm: number; targetBpm: number };
  /** Start directly in a running session with this queue on mount (no Ready screen flash). */
  initialQueue?: readonly string[];
}

/** `tuneIds`: the tune the session belongs to, then any others whose exercises are mixed in. */
export function useSession(deck: Deck, tuneIds: string[], input: InputApi, options: SessionOptions = {}) {
  const suspended = options.suspended === true;
  const suspendedRef = useRef(suspended);
  suspendedRef.current = suspended;
  const sessionSubscribe = useCallback<InputApi["subscribe"]>((receive) => input.subscribe((frame) => {
    if (!suspendedRef.current) receive(frame);
  }), [input.subscribe]);
  const sessionInput = useMemo(() => ({ ...input, subscribe: sessionSubscribe }), [input, sessionSubscribe]);
  const boxes = useRef(tuneIds);
  boxes.current = tuneIds;
  const boxesKey = tuneIds.join("|");
  const saveStore = useCallback((s: Store) => saveStores(boxes.current, s), []);
  const [store, setStore] = useState<Store>(() => seedUnits(deck, loadStores(tuneIds)));
  const storeRef = useRef(store);
  storeRef.current = store;
  const initQueue = options.initialQueue?.length ? [...options.initialQueue] : null;
  const initTempo = (() => {
    const first = initQueue ? deck.cards.find((c) => c.id === initQueue[0]) : undefined;
    if (!first) return 80;
    const restored = store.cards[first.id]?.bpm ?? first.bpm;
    const min = first.tuneId === tuneIds[0] ? options.tempoBounds?.minBpm ?? MIN_BPM : MIN_BPM;
    const max = first.tuneId === tuneIds[0] ? options.tempoBounds?.targetBpm ?? MAX_BPM : MAX_BPM;
    return Math.min(max, Math.max(min, restored));
  })();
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
  const memorySeen = useRef(new Set<MemoryStage>());
  const memoryVisit = useRef("");
  const [spotted, setSpotted] = useState(0); // times that happened, this card
  const spotFrom = useRef<"pace" | "time">("time"); // where the piece carries on after it
  const logRef = useRef<Outcome[]>([]);
  logRef.current = log;
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const posRef = useRef(pos);
  posRef.current = pos;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const outcomeRef = useRef(outcome);
  outcomeRef.current = outcome;
  const runningRef = useRef(running);
  runningRef.current = running;
  const selfGuidedRef = useRef(selfGuided);
  selfGuidedRef.current = selfGuided;
  const recorded = useRef({ outcomes: 0, ms: 0 }); // already written to the session history
  const timeStarts = useRef(0); // in-time loops started for this card
  const visitCfg = useRef<VisitConfig>(NO_VISIT);
  const visit = useRef<VisitState>(startVisit(NO_VISIT, 0));
  const backFrom = useRef<number | null>(null); // the tempo the band stepped away at
  const parking = useRef(false); // leaving a long fight: it comes back a few exercises later
  const grown = useRef(new Map<string, number>()); // frontier units added to the plan this session, per tune
  const barBook = useRef<BarBook>({}); // the bar picture as this visit leaves it, written with its attempt
  const checked = useRef(false); // the visit's first pass has checked what settled overnight
  const unit = useRef<{ bpm: number; visit: VisitState; cfg: VisitConfig } | null>(null); // where a unit was, while one bar works alone
  const holds = useRef(0); // clean passes of a broken-down bar near the unit's tempo
  const priorBestRef = useRef<number | null>(null);
  const startBpmRef = useRef(initTempo);
  const bankedRef = useRef<{ bpm: number; share: number; conditions: AttemptConditions } | null>(null);
  const cardPreVisitRef = useRef<CardState | undefined>(undefined);
  const visitCommittedRef = useRef(false);
  const resumeCounted = useRef(""); // the exercise (its cardKey) reopened after its clean pass was counted when the session ended
  const bestPass = useRef<{ share: number; bpm: number; conditions?: AttemptConditions } | null>(null); // the best scored pass, with the tempo it was played at
  const memoryHeard = useRef(false); // the music was played to the player during this memory visit
  const [attemptKey, setAttemptKey] = useState(0); // a finished exercise played again is a new attempt
  const pendingRestoreRef = useRef<VisitSnapshot | null>(null);
  const pendingRestorePausedRef = useRef(false);
  const runBars = useRef<Outcome["bars"]>(undefined); // the last run-through, bar by bar
  const returnTo = useRef<Phase | null>(null); // where a "hear it again" goes back to
  const lostInput = useRef(false);
  const ownTempo = useRef<number | null>(null); // the last steady tempo at the player's own pace
  const exposed = useRef(false);
  const interrupted = useRef(false);
  const assessment = useRef<AttemptConditions | undefined>();
  const assessedBpm = useRef<number | undefined>();
  const manualTempoChanged = useRef(false);
  // the session's clock: only time spent playing counts
  const clock = useRef({ active: 0, card: 0, heard: initQueue ? performance.now() : 0, event: initQueue ? performance.now() : 0, nudges: 0 });

  useEffect(() => {
    setStore(seedUnits(deck, loadStores(boxes.current)));
  }, [boxesKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // a deck with new unit ids (2-bar units) inherits the progress of the units they replace
  useEffect(() => {
    const seeded = seedUnits(deck, storeRef.current);
    if (seeded !== storeRef.current) {
      storeRef.current = seeded;
      setStore(seeded);
    }
  }, [deck]);

  const byId = useMemo(() => new Map(deck.cards.map((c) => [c.id, c])), [deck]);
  const byIdRef = useRef(byId);
  byIdRef.current = byId;
  const whole: Card | undefined = running && !finished ? byId.get(queue[pos]) : undefined;
  const cardKey = whole ? `${pos}:${whole.id}` : "";
  const spot = spotState && spotState.key === cardKey ? spotState : null;
  // the exercise in front of the player: all of it, or the part taken out
  const card = useMemo(() => (whole && spot ? spotCard(whole, spot) : whole), [whole, spot]);
  const memoryExercise = Boolean(whole?.memory && whole.family === "melody" && whole.view === "score");
  const trouble = useMemo(() => (whole ? createTrouble(whole) : null), [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const breakdown = useMemo(() => (whole ? createBreakdown(whole) : null), [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const barTune = whole && whole.tuneId !== tuneIds[0] ? whole.tuneId : undefined;
  // the bars the picture says were weak last time: the first pass checks whether they still are
  const checkFirst = useMemo(() => (whole ? weakBars(storeRef.current.bars, whole, barTune) : []), [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const state = card ? store.cards[card.id] : undefined;
  const box = state?.box ?? 0; // 0: new
  // a new exercise whose relatives are already under the fingers needs less leading in
  const level = state?.box ?? (card && (store.credit?.[card.id] ?? 0) >= 0.5 ? 2 : 0);
  const settings = store.settings;
  const listening = input.status === "listening" && !input.paused;
  const tempoBounds = card?.tuneId === tuneIds[0] ? options.tempoBounds : undefined;
  const minTempo = tempoBounds?.minBpm ?? MIN_BPM;
  const maxTempo = tempoBounds?.targetBpm ?? MAX_BPM;
  const arrangementFor = (id: string) => options.arrangementFingerprints?.get(id) ?? (id === tuneIds[0] ? options.arrangementFingerprint : undefined);
  const arrangementForRef = useRef(arrangementFor);
  arrangementForRef.current = arrangementFor;
  const deckRef = useRef(deck);
  deckRef.current = deck;
  const cardRef = useRef(card);
  cardRef.current = card;
  const spottedRef = useRef(spotted);
  spottedRef.current = spotted;
  const visitSnapRef = useRef<Omit<VisitSnapshot, "banked" | "memorySeen" | "exposed" | "cardMs" | "visitState"> | null>(null);
  visitSnapRef.current = whole
    ? {
        cardId: whole.id,
        phase,
        bpm,
        target,
        startBpm: startBpmRef.current,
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
        spotFrom: spotFrom.current,
        memoryStage,
      }
    : null;
  const initialMemory = useMemo(() => {
    const day = today();
    const previous = [...(storeRef.current.history ?? [])].reverse().find((attempt) => attempt.id === whole?.id && attempt.result !== "skip");
    const arrangement = whole && arrangementFor(whole.tuneId);
    const review = Boolean(memoryExercise && whole && previous && (previous.result === "clean" || previous.result === "ok")
      && previous.day < day && Boolean(arrangement && previous.arrangementFingerprint === arrangement)
      && (storeRef.current.cards[whole.id]?.due ?? "9999") <= day);
    const practisedToday = (storeRef.current.history ?? []).some((attempt) => attempt.day === day && attempt.result !== "skip" && !isShared(attempt.id) && (tuneOf(attempt.id) ?? boxes.current[0]) === whole?.tuneId);
    // A heard/read card can have been skipped without creating a saved attempt.
    const visitedThisSession = logRef.current.some((attempt) => !isShared(attempt.id) && byId.get(attempt.id)?.tuneId === whole?.tuneId);
    const rehearsed = memoryExercise && (practisedToday || visitedThisSession);
    return { stage: review ? "hidden" as const : "page" as const, review, rehearsed };
  }, [cardKey]); // a visit's starting evidence stays fixed while it runs

  const updateSettings = useCallback(
    (patch: Partial<Settings>) => {
      const n = { ...storeRef.current, settings: { ...storeRef.current.settings, ...patch } };
      storeRef.current = n;
      saveStore(n);
      setStore(n);
    },
    [saveStore],
  );

  /** What the tune is called and its key, kept with its box for views across tunes. */
  const setMeta = useCallback(
    (meta: { title: string; key: string }) => {
      const cur = storeRef.current.meta;
      if (cur?.title === meta.title && cur.key === meta.key) return;
      const n = { ...storeRef.current, meta };
      storeRef.current = n;
      saveStore(n);
      setStore(n);
    },
    [saveStore],
  );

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
  const heardBefore = Boolean(card && (storeRef.current.cards[card.id]?.seen ?? 0) > 0);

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
    const warmStart = !whole.fresh && !memoryExercise && whole.kind !== "improv" && whole.family !== "technique" && (storeRef.current.cards[whole.id]?.box ?? 0) <= 1 ? 0.36 : 0;
    return createSupport(whole.tl.targets.map((t) => t.t), { warmStart });
  }, [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const loopMode: LoopMode = settings.loop ?? "adaptive";
  const setLoopMode = useCallback((loop: LoopMode) => updateSettings({ loop }), [updateSettings]);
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
    if (phase === "pace" || phase === "time") interrupted.current = true;
    stop();
    hush();
  }, [suspended, phase, stop]);

  const conditionsFor = (tempo: AttemptConditions["tempo"]): AttemptConditions => ({
    v: 1, source: selfGuided ? "self" : "measured", confidence: "unknown", tempo,
    support: phase === "time" ? guideMelody || (memoryExercise && memoryHeard.current) || (mix.guide && card?.tl.guide?.length) ? "guide" : mix.shadow ? "adaptive" : "none" : nudge ? "adaptive" : "none",
    notation: card?.view === "score" ? memoryExercise
      ? memorySeen.current.size === 1 && memorySeen.current.has("hidden") ? "hidden"
        : memorySeen.current.size === 1 && memorySeen.current.has("page") ? "visible" : "faded"
      : card.memory ? "faded" : "visible" : undefined,
    exposure: exposed.current || follow.take > 1 ? "repeated" : "first",
    uninterrupted: selfGuided ? undefined : !interrupted.current && follow.take <= 1,
  });

  /** A changed page starts a fresh pass; its earlier help remains part of this visit's evidence. */
  const changeMemoryStage = useCallback((next: MemoryStage, requested = false) => {
    if (!memoryExercise || phase === "result") return;
    memorySeen.current.add(next);
    exposed.current = true;
    if (requested && (phase === "pace" || phase === "time")) interrupted.current = true;
    setMemoryStage(next);
    stop();
    restartFollow();
    restartChords();
    setLastTake(null);
    setTakes({ clean: 0, unclean: 0 });
    if (phase === "time") setLoopKey((value) => value + 1);
    clock.current.event = performance.now();
  }, [memoryExercise, phase, stop, restartFollow, restartChords]);

  // ---------- moving through the session ----------

  /** Call from a click: audio and the input can only start inside one; after that the session runs itself. */
  const begin = useCallback(
    (plan: string[], self = false) => {
      ensureAudio();
      void Tone.start().catch(() => undefined);
      setQueue(plan);
      setPos(0);
      setFinished(false);
      setSelfGuided(self);
      setEnding(false);
      setPaused(false);
      setAway(false);
      lostInput.current = false;
      setLog([]);
      grown.current = new Map();
      recorded.current = { outcomes: 0, ms: 0 };
      const now = performance.now();
      clock.current = { active: 0, card: 0, heard: now, event: now, nudges: 0 };
      setRunning(true);
      if (!self && (input.status === "idle" || input.status === "error")) void input.start();
    },
    [input],
  );

  const start = useCallback(() => begin(planSession(deck, storeRef.current, today())), [begin, deck]);

  /** Persist bar-by-bar mastery immediately so reloading or navigating away never drops heard bars. */
  const persistBars = useCallback(
    (nextBars: BarBook) => {
      if (selfGuidedRef.current) return;
      if (nextBars === (storeRef.current.bars ?? {}) || !Object.keys(nextBars).length) return;
      const n: Store = { ...storeRef.current, bars: nextBars };
      storeRef.current = n;
      saveStore(n);
      setStore(n);
    },
    [saveStore],
  );

  /**
   * Checkpoint a newly proven clean tempo into the card store mid-visit without incrementing box,
   * seen/clean counts, or appending a duplicate history row yet (sync-safe: merge.ts takes max
   * bestCleanBpm and keeps box/seen unchanged until conclude/commitBanked records the visit once).
   */
  const checkpointCleanBpm = useCallback(
    (c: Card, cleanBpm: number) => {
      if (selfGuidedRef.current || !Number.isFinite(cleanBpm) || cleanBpm <= 0) return;
      const before = storeRef.current;
      const cur = before.cards[c.id];
      const pre = cardPreVisitRef.current;
      const farBelow = pre !== undefined && pre.box >= 2 && c.goalBpm - cleanBpm >= 20;
      const step = farBelow ? 6 : 4;
      const nextCardBpm = Math.max(cur?.bpm ?? c.bpm, Math.min(c.goalBpm, cleanBpm + step));
      const nextBest = Math.max(cur?.bestCleanBpm ?? 0, cleanBpm);
      if (cur && cur.bestCleanBpm === nextBest && cur.bpm === nextCardBpm) return;
      const day = today();
      const nextCard: CardState = cur
        ? { ...cur, bpm: nextCardBpm, bestCleanBpm: nextBest }
        : { box: 1, due: day, bpm: nextCardBpm, bestCleanBpm: nextBest, seen: 0, clean: 0, last: "clean" };
      const n: Store = {
        ...before,
        cards: { ...before.cards, [c.id]: nextCard },
        ...(barBook.current !== (before.bars ?? {}) && Object.keys(barBook.current).length ? { bars: barBook.current } : {}),
      };
      storeRef.current = n;
      saveStore(n);
      setStore(n);
    },
    [saveStore],
  );

  /**
   * Permanently bank an already-earned clean pass if the player stops, leaves, or switches away
   * before explicitly advancing past the exercise. Runs at most once per visit.
   */
  const commitBanked = useCallback((): Outcome | null => {
    const c = cardRef.current;
    const banked = bankedRef.current;
    if (!c || !banked || selfGuidedRef.current || visitCommittedRef.current || phaseRef.current === "result") return null;
    const before = storeRef.current;
    const prev = cardPreVisitRef.current;
    const day = today();
    let nextState = applyResult(prev, c, "clean", banked.bpm, day);
    let used = 0;
    if (!prev) {
      const head = headStart(nextState, before.credit?.[c.id] ?? 0, day);
      nextState = head.state;
      used = head.used;
    }
    const from = prev?.box ?? 0;
    const prior = priorBestRef.current;
    const newBest = Boolean(Number.isFinite(banked.bpm) && banked.bpm > 0 && c.goalBpm > c.bpm && (prior === null || banked.bpm > prior));
    const unlocked = from < 2 && nextState.box >= 2
      ? deckRef.current.cards.filter((entry) => entry.needs === c.id && !before.cards[entry.id]).slice(0, 2).map((entry) => entry.title)
      : [];
    const o: Outcome = {
      id: c.id,
      at: posRef.current,
      result: "clean",
      from,
      to: nextState.box,
      bpm: banked.bpm,
      share: banked.share,
      secs: Math.round(clock.current.card / 1000),
      also: [],
      spots: spottedRef.current,
      secret: c.secret,
      conditions: banked.conditions,
      priorBest: prior,
      startBpm: startBpmRef.current,
      newBest,
      ...(unlocked.length ? { unlocked } : {}),
    };
    let n: Store = { ...before, cards: { ...before.cards, [c.id]: nextState } };
    if (barBook.current !== (before.bars ?? {}) && Object.keys(barBook.current).length) n = { ...n, bars: barBook.current };
    if (used) n = { ...n, credit: { ...n.credit, [c.id]: (n.credit?.[c.id] ?? 0) - used } };
    const carried = carryOver(n, deckRef.current, c, day);
    n = carried.store;
    o.also = carried.moved;
    n = logAttempt(n, {
      uid: uid(),
      id: c.id,
      day,
      at: Date.now(),
      timingMeasured: latencyMeasured(),
      goalBpm: c.goalBpm,
      arrangementFingerprint: arrangementForRef.current(c.tuneId),
      result: "clean",
      bpm: banked.bpm,
      share: o.share,
      secs: o.secs,
      from,
      to: o.to,
      ev: evidenceRef.current.done(),
      conditions: banked.conditions,
    });
    storeRef.current = n;
    saveStore(n);
    setStore(n);
    visitCommittedRef.current = true;
    bankedRef.current = null;
    setBankedBpm(null);
    const nextLog = [...logRef.current, o];
    logRef.current = nextLog;
    setLog(nextLog);
    return o;
  }, [saveStore]);

  const finish = useCallback(() => {
    commitBanked();
    stop();
    hush();
    setFinished(true);
    setEnding(false);
    // what this session did not reach comes first next time; a session played through leaves nothing
    {
      const q = queueRef.current;
      const p = posRef.current;
      const doneNow = Boolean(outcomeRef.current && outcomeRef.current.at === p && phaseRef.current === "result");
      const played = new Set(logRef.current.filter((o) => o.result !== "skip").map((o) => o.id));
      if (doneNow && outcomeRef.current) played.add(outcomeRef.current.id);
      const left = q.slice(doneNow ? p + 1 : p).filter((id) => !played.has(id)).flatMap((id) => {
        const c = byIdRef.current.get(id);
        return c && !c.once ? [absoluteId(c)] : [];
      });
      if (q.length) saveCarry(left, today());
    }
    const fresh = logRef.current.slice(recorded.current.outcomes).filter((o) => o.result !== "skip");
    const ms = clock.current.active - recorded.current.ms;
    recorded.current = { outcomes: logRef.current.length, ms: clock.current.active };
    if (!fresh.length) return;
    const entry = {
      uid: uid(),
      date: today(),
      minutes: Math.max(1, Math.round(ms / 60000)),
      cards: fresh.length,
      clean: fresh.filter((o) => o.result === "clean" && o.conditions?.source !== "self").length,
      share: meanShare(fresh) ?? undefined,
    };
    const n = { ...storeRef.current, sessions: [...storeRef.current.sessions, entry].slice(-200) };
    storeRef.current = n;
    saveStore(n);
    setStore(n);
  }, [commitBanked, stop, saveStore]);

  const currentConcluded = Boolean(outcome && outcome.at === pos && phase === "result");
  const resumePos = currentConcluded ? pos + 1 : pos;
  const remaining = running && queue.length > 0 ? Math.max(0, queue.length - resumePos) : 0;

  /** Snapshot of an unfinished session (including operational state of the open exercise) so it can be resumed across exits or reloads. */
  const snapshot = useCallback((includeInactive = false): SessionSnapshot | null => {
    if (!includeInactive && !runningRef.current) return null;
    const q = queueRef.current;
    if (!q.length) return null;
    const p = posRef.current;
    const doneNow = Boolean(outcomeRef.current && outcomeRef.current.at === p && phaseRef.current === "result");
    const nextPos = doneNow ? p + 1 : p;
    if (nextPos >= q.length) return null;
    const liveVisit = visitSnapRef.current;
    const visitSnap: VisitSnapshot | null =
      !doneNow && liveVisit && liveVisit.cardId === q[nextPos]
        ? {
            ...liveVisit,
            passes: [...liveVisit.passes],
            passLog: liveVisit.passLog.slice(-16),
            takes: { ...liveVisit.takes },
            lastTake: liveVisit.lastTake ? { ...liveVisit.lastTake } : null,
            banked: bankedRef.current ? { ...bankedRef.current, conditions: { ...bankedRef.current.conditions } } : null,
            memorySeen: [...memorySeen.current],
            exposed: exposed.current,
            heard: memoryHeard.current,
            committed: visitCommittedRef.current,
            cardMs: Math.round(clock.current.card),
            visitState: { ...visit.current, shares: [...visit.current.shares], push: visit.current.push ? { ...visit.current.push } : null },
            unit: unit.current ? { bpm: unit.current.bpm, visit: { ...unit.current.visit, shares: [...unit.current.visit.shares], push: null } } : null,
          }
        : null;
    if (nextPos === 0 && logRef.current.length === 0 && !visitSnap) return null;
    return {
      queue: [...q],
      pos: nextPos,
      log: [...logRef.current],
      selfGuided: selfGuidedRef.current,
      activeMs: Math.round(clock.current.active),
      recordedOutcomes: recorded.current.outcomes,
      recordedMs: Math.round(recorded.current.ms),
      visit: visitSnap,
    };
  }, []);

  /** Restore a saved partial session right where the player left off, including mid-exercise operational state. */
  const resumeFrom = useCallback(
    (saved: SessionSnapshot, opts?: { paused?: boolean }) => {
      if (!saved.queue.length || saved.pos >= saved.queue.length) return;
      const startPaused = Boolean(opts?.paused);
      if (!startPaused) {
        ensureAudio();
        void Tone.start().catch(() => undefined);
      }
      pendingRestoreRef.current = saved.visit ?? null;
      pendingRestorePausedRef.current = startPaused;
      setQueue([...saved.queue]);
      setPos(saved.pos);
      setFinished(false);
      setSelfGuided(saved.selfGuided);
      setEnding(false);
      setPaused(startPaused);
      setAway(false);
      lostInput.current = false;
      const restoredLog = [...saved.log];
      logRef.current = restoredLog;
      setLog(restoredLog);
      recorded.current = { outcomes: saved.recordedOutcomes, ms: saved.recordedMs };
      const now = performance.now();
      clock.current = { active: saved.activeMs, card: saved.visit?.cardMs ?? 0, heard: now, event: now, nudges: 0 };
      setRunning(true);
      if (!startPaused && !saved.selfGuided && (input.status === "idle" || input.status === "error")) void input.start();
    },
    [input],
  );

  /** Resume an ended-early session from the summary screen, picking up at the next unfinished exercise. */
  const resume = useCallback(() => {
    if (!running || !finished || remaining <= 0) return false;
    ensureAudio();
    void Tone.start().catch(() => undefined);
    const now = performance.now();
    clock.current = { ...clock.current, heard: now, event: now };
    // Stopping mid-exercise already counted its clean pass: carrying on must not count it twice.
    const counted = !currentConcluded && logRef.current.some((o) => o.at === resumePos && o.id === queue[resumePos] && o.result !== "skip");
    resumeCounted.current = counted ? `${resumePos}:${queue[resumePos]}` : "";
    setPos(resumePos);
    setFinished(false);
    setEnding(false);
    setPaused(false);
    setAway(false);
    if (!selfGuided && (input.status === "idle" || input.status === "error")) void input.start();
    return true;
  }, [running, finished, remaining, resumePos, currentConcluded, queue, selfGuided, input]);

  const keepGoing = useCallback((planned?: readonly string[]) => {
    ensureAudio();
    void Tone.start().catch(() => undefined);
    const curStore = storeRef.current;
    let more: string[] = [];
    if (planned?.length) {
      more = planned.filter((id) => byId.has(id) && !isExcluded(curStore.cards[id]));
    }
    if (!more.length) {
      const done = new Set(logRef.current.filter((o) => o.result !== "skip").map((o) => o.id));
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
    clock.current = { ...clock.current, heard: now, event: now };
    setQueue((q) => [...q, ...more]);
    setPos(queue.length);
    setFinished(false);
    setPaused(false);
    setAway(false);
    return true;
  }, [deck, queue, pos, byId]);

  const exit = useCallback((): SessionSnapshot | null => {
    if (running && !finished) finish();
    const saved = running ? snapshot(true) : null;
    stop();
    hush();
    setRunning(false);
    setFinished(false);
    return saved;
  }, [running, finished, finish, snapshot, stop]);

  // a new card (or the same one again later in the queue): reset and introduce it
  const estimator = useMemo(() => createEstimator(card?.family === "scales" || card?.family === "technique" ? "scale" : "melody"), [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // where this visit goes wrong, kept with its attempt
  const evidence = useMemo<EvidenceLog>(() => createEvidence(), [cardKey, attemptKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const evidenceRef = useRef(evidence);
  evidenceRef.current = evidence;
  const bandSpotConfig = (unitBpm: number): VisitConfig => ({ learning: false, climbs: true, ceiling: unitBpm, enough: null, floor: minTempo, top: unitBpm, canPace: true, drill: false, targetAccuracy: storeRef.current.settings.targetAccuracy });
  const feel = () => {
    setFlow(Math.round(estimator.value() * 20) / 20);
    setRun(estimator.run());
  };
  useEffect(() => {
    if (!card) return;
    stop();
    const restoredVisit = pendingRestoreRef.current && pendingRestoreRef.current.cardId === card.id ? pendingRestoreRef.current : null;
    const restoredPaused = restoredVisit ? pendingRestorePausedRef.current : false;
    pendingRestoreRef.current = null;
    pendingRestorePausedRef.current = false;

    const rawState = storeRef.current.cards[card.id];
    const effectivePrev = rawState && rawState.seen > 0 ? rawState : undefined;
    cardPreVisitRef.current = effectivePrev;
    // Already counted when the player left it: more playing can raise its tempo, not count it again.
    visitCommittedRef.current = Boolean(restoredVisit?.committed) || resumeCounted.current === cardKey;
    resumeCounted.current = "";
    bestPass.current = null;
    memoryHeard.current = Boolean(restoredVisit?.heard);

    timeStarts.current = 0;
    bankedRef.current = restoredVisit?.banked ? { ...restoredVisit.banked, conditions: { ...restoredVisit.banked.conditions } } : null;
    backFrom.current = null;
    parking.current = false;
    barBook.current = storeRef.current.bars ?? {};
    checked.current = Boolean(restoredVisit && restoredVisit.passes.length > 0);
    unit.current = null;
    holds.current = 0;
    returnTo.current = null;
    ownTempo.current = null;
    memoryVisit.current = cardKey;
    const stage = restoredVisit ? restoredVisit.memoryStage : initialMemory.stage;
    setMemoryStage(stage);
    memorySeen.current = new Set(
      restoredVisit
        ? restoredVisit.memorySeen.length ? restoredVisit.memorySeen : [stage]
        : memoryExercise ? [initialMemory.stage] : [],
    );
    // A later-day task is still rehearsed if this tune has already been practised today.
    exposed.current = restoredVisit ? restoredVisit.exposed || restoredVisit.passes.length > 0 : initialMemory.rehearsed;
    interrupted.current = Boolean(restoredVisit);
    assessment.current = undefined;
    assessedBpm.current = undefined;
    manualTempoChanged.current = false;
    const now = performance.now();
    clock.current = { ...clock.current, card: restoredVisit?.cardMs ?? 0, event: now, nudges: 0 };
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
    if (restoredSpot && restoredVisit?.spotFrom) spotFrom.current = restoredVisit.spotFrom;
    setSpotted(restoredVisit?.spotted ?? 0);
    if (restoredPaused) setPaused(true);
    const cardState = effectivePrev;
    const prior = rawState?.bestCleanBpm ?? null;
    priorBestRef.current = prior;
    setPriorBest(prior);
    const day = today();
    // a tempo reached today is a known ceiling: a re-climb is quick
    const todayBest = (storeRef.current.history ?? []).reduce((top, a) => (a.id === card.id && a.day === day && a.result === "clean" && a.conditions?.source !== "self" ? Math.max(top, a.bpm) : top), 0);
    const known = Math.max(prior ?? 0, todayBest);
    const climbs = card.goalBpm > card.bpm && !card.run;
    const isLearning = Boolean(card.family === "melody" && card.step && LEARNING_STEPS.has(card.step.kind) && !cardState && !memoryExercise);
    const restored = rawState?.bpm ?? card.bpm;
    const canWarmIn = Boolean(climbs && !memoryExercise && known > 0);
    // a spider permutation met for the first time starts near the family's level, not at its own start
    const family = card.family === "technique" ? familyBest(card.id, storeRef.current.cards) : 0;
    const start = isLearning
      ? MIN_BPM // every new phrase starts slow, in time; a clean first pass moves it up quickly anyway
      : canWarmIn
        ? Math.max(card.bpm, Math.min(known - WARM_STEP, even(known * WARM_IN)))
        : !cardState && family > 0
          ? familyStartBpm(card.id, card.bpm, storeRef.current.cards)
          : restored;
    const tempo = Math.min(maxTempo, Math.max(minTempo, start));
    // a passage never played clean: its real ceiling is its weakest bar, once every bar has held up
    const real = known > 0 || card.family !== "melody" ? null : passageCeiling(storeRef.current.bars, card, card.tuneId !== tuneIds[0] ? card.tuneId : undefined);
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
      targetAccuracy: storeRef.current.settings.targetAccuracy,
    };
    visitCfg.current = cfg;
    if (restoredSpot?.band && restoredVisit?.unit) {
      unit.current = { bpm: restoredVisit.unit.bpm, visit: afterPause({ ...restoredVisit.unit.visit, push: null }), cfg };
      visitCfg.current = bandSpotConfig(restoredVisit.unit.bpm);
    }
    visit.current = restoredVisit?.visitState ? afterPause({ ...restoredVisit.visitState, shares: [...(restoredVisit.visitState.shares ?? [])], push: null }) : startVisit(cfg, performance.now());
    setLearning(isLearning);
    const liveBpm = restoredVisit ? Math.min(maxTempo, Math.max(minTempo, restoredVisit.bpm)) : tempo;
    const liveTarget = restoredVisit ? Math.min(maxTempo, Math.max(liveBpm, restoredVisit.target)) : ceiling;
    startBpmRef.current = restoredVisit?.startBpm ?? tempo;
    setBpm(liveBpm);
    setTarget(liveTarget);
    if (!restoredVisit && storeRef.current.settings.voice) say(card.title);
  }, [cardKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Into the band. A player who came in with a tempo of their own gets a click a little under it
   * (never past the exercise's goal), to settle onto; back from a fall to their own pace, it comes
   * in a little under where it was. From there clean passes close the gap to the ceiling.
   */
  const enterTime = useCallback(() => {
    const own = ownTempo.current;
    const back = backFrom.current;
    backFrom.current = null;
    if (own && card) {
      const start = Math.max(minTempo, Math.min(card.goalBpm, maxTempo, even(own * UNDER)));
      setBpm(back !== null ? Math.min(start, back) : start);
      if (start > target) setTarget(start);
    } else if (back !== null) setBpm(Math.max(minTempo, even(back * BACK_IN)));
    setHandTempo(false);
    setPhase("time");
  }, [target, card, minTempo, maxTempo]);

  const nextPhase = useCallback(
    (from: Phase) => {
      if (!card) return;
      stop();
      const back = returnTo.current;
      returnTo.current = null;
      clock.current.event = performance.now();
      if (from === "listen" && back) {
        // heard again on request: back to where the player was
        if (back === "pace") {
          restartFollow();
          restartChords();
        }
        setPhase(back);
      } else if (from === "intro" && doListen) setPhase("listen");
      else if (selfGuided) enterTime();
      // Once the music has been heard (just now, or on an earlier visit) it is played in time. New
      // notes every time, a part taken out, and music never heard are read through first.
      else if (needClean > 0 && (spot || card.fresh || (from === "intro" && !heardBefore))) setPhase("pace");
      else enterTime();
    },
    [card, doListen, needClean, stop, enterTime, restartFollow, restartChords, selfGuided, spot, heardBefore],
  );

  const conclude = useCallback(
    (result: Result, share: number | null = null, recordingId?: string, override?: { bpm?: number; conditions?: AttemptConditions; keepTempo?: boolean }) => {
      if (!card) return;
      // A finished visible/own-pace pass is still part of learning this memory task.
      // Ending, skipping or taking a spot must not defer its later hidden review.
      if (!selfGuided && memoryExercise && (phase !== "time" || memoryStage !== "hidden" || spot)) result = "skip";
      stop();
      // The result is the whole exercise's: a part that was out goes back in
      setSpot(null);
      unit.current = null;
      const before = storeRef.current;
      const prev = cardPreVisitRef.current;
      const conditions = override?.conditions ?? (selfGuided ? conditionsFor(phase === "time" ? "fixed" : "own-pace") : assessment.current);
      const self = conditions?.source === "self";
      const playedBpm = override?.bpm ?? (self ? bpm : assessedBpm.current ?? bpm);
      const day = today();
      const counted = !self && visitCommittedRef.current
        ? [...logRef.current].reverse().find((entry) => entry.id === card.id && entry.at === pos && entry.result !== "skip")
        : undefined;
      if (counted) {
        // The visit was counted when the player left it (commitBanked). Its result stands; a faster
        // clean pass since then is already kept by checkpointCleanBpm and shown here. The attempt in the
        // history stays as it is: another device may have it already.
        const faster = result === "clean" && playedBpm > counted.bpm;
        const kept: Outcome = {
          ...counted, secs: Math.round(clock.current.card / 1000), spots: spotted,
          ...(faster ? { bpm: playedBpm, share, conditions, newBest: card.goalBpm > card.bpm && (counted.priorBest == null || playedBpm > counted.priorBest) } : {}),
        };
        bankedRef.current = null;
        setBankedBpm(null);
        setFreeRide(false);
        setSuggestedSpot(null);
        setPushing(null);
        setWrapUp(false);
        parking.current = false;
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
      const prior = priorBestRef.current;
      const newBest = Boolean(!self && result === "clean" && Number.isFinite(playedBpm) && playedBpm > 0 && card.goalBpm > card.bpm && (prior === null || playedBpm > prior));
      const unlocked = !self && result === "clean" && from < 2 && nextState.box >= 2
        ? deck.cards.filter((c) => c.needs === card.id && !before.cards[c.id]).slice(0, 2).map((c) => c.title)
        : [];
      const o: Outcome = {
        id: card.id, at: pos, result, from, to: result === "skip" || self ? from : nextState.box, bpm: playedBpm,
        share: self ? null : share, secs: Math.round(clock.current.card / 1000), also: [], spots: spotted,
        secret: result === "clean" || result === "ok" ? card.secret : undefined,
        bars: card.run ? runBars.current : undefined, recordingId, conditions,
        priorBest: prior, startBpm: startBpmRef.current, newBest, ...(unlocked.length ? { unlocked } : {}),
      };
      if (result !== "skip") {
        visitCommittedRef.current = true;
        let n: Store = self ? before : { ...before, cards: { ...before.cards, [card.id]: nextState } };
        if (!self && barBook.current !== (before.bars ?? {}) && Object.keys(barBook.current).length) n = { ...n, bars: barBook.current };
        if (used) n = { ...n, credit: { ...n.credit, [card.id]: (n.credit?.[card.id] ?? 0) - used } };
        if (!self && result === "clean") {
          const carried = carryOver(n, deck, card, day);
          n = carried.store;
          o.also = carried.moved;
        }
        n = logAttempt(n, { uid: uid(), id: card.id, day, at: Date.now(), timingMeasured: self ? undefined : latencyMeasured(), goalBpm: card.goalBpm, arrangementFingerprint: arrangementFor(card.tuneId), result, bpm: playedBpm, share: o.share, secs: o.secs, from, to: o.to, ev: self ? undefined : evidence.done(), conditions });
        storeRef.current = n;
        saveStore(n);
        setStore(n);
        if (!self) chime(result !== "fail");
      }
      bankedRef.current = null;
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
        const after = storeRef.current;
        const count = grown.current.get(card.tuneId) ?? 0;
        const upcoming = new Set(queue.slice(pos + 1));
        const frontier = count < MAX_GROWN ? deck.cards.find((c) => c.family === "melody" && c.tuneId === card.tuneId && c.step && c.step.kind !== "hear" && !c.once && !c.run
          && !after.cards[c.id] && !upcoming.has(c.id) && c.id !== card.id && isUnlocked(c, after)) : undefined;
        if (frontier) {
          grown.current.set(card.tuneId, count + 1);
          setQueue((q) => {
            const at = growthIndex(q, pos, card.tuneId, count, (id) => byId.get(id));
            return [...q.slice(0, at), frontier.id, ...q.slice(at)];
          });
        }
      }
      // Set aside, not failed: a miss, a fall back to the player's own pace, or a long fight left by the
      // player comes round once more this session, a few cards later — never immediately back-to-back.
      const comesBack = result === "fail" || (result !== "clean" && !self && (backed > 0 || parking.current));
      parking.current = false;
      if (comesBack && pos + 1 < queue.length && !queue.slice(pos + 1).includes(card.id) && queue.filter((id) => id === card.id).length < 2)
        setQueue((q) => [...q.slice(0, pos + 4), card.id, ...q.slice(pos + 4)]);
    },
    [card, bpm, saveStore, stop, queue, pos, deck, spotted, evidence, selfGuided, phase, memoryExercise, memoryStage, spot, guideMelody, nudge, follow.take, mix.shadow, options.arrangementFingerprint, options.arrangementFingerprints, tuneIds, backed, learning],
  );

  // ---------- a part taken out ----------

  /** These bars by themselves: heard once, then at the player's own pace until they have come out clean a couple of times. */
  const startSpot = useCallback(
    (sp: Spot, from: "pace" | "time") => {
      stop();
      hush();
      spotFrom.current = from;
      returnTo.current = null;
      setSuggestedSpot(null);
      setSpot({ ...sp, key: cardKey });
      setSpotted((n) => n + 1);
      setTakes({ clean: 0, unclean: 0 });
      setLastTake(null);
      setWaiting(false);
      clock.current.event = performance.now();
      clock.current.nudges = 0;
      setPhase("listen");
      if (memoryExercise) memorySeen.current.add("page");
    },
    [stop, cardKey, memoryExercise],
  );

  /**
   * Breaking down: one bar of a unit alone with the band, lower, by the same gap rule; once it
   * holds it rejoins the unit just under where the unit was working.
   */
  const startBandSpot = useCallback((sp: Spot) => {
    const at = bpm;
    unit.current = { bpm: at, visit: visit.current, cfg: visitCfg.current };
    const cfg = bandSpotConfig(at);
    visitCfg.current = cfg;
    visit.current = { ...startVisit(cfg, performance.now()), graceUntil: 1 };
    holds.current = 0;
    returnTo.current = null;
    spotFrom.current = "time";
    setSuggestedSpot(null);
    setPushing(null);
    setSpot({ ...sp, band: true, key: cardKey });
    setSpotted((n) => n + 1);
    setTakes({ clean: 0, unclean: 0 });
    setLastTake(null);
    setWaiting(false);
    setHandTempo(false);
    setBpm(Math.max(minTempo, even(at * BAR_START)));
    clock.current.event = performance.now();
    setPhase("time");
    setLoopKey((k) => k + 1);
    if (memoryExercise) memorySeen.current.add("page");
  }, [bpm, minTempo, cardKey, memoryExercise]);

  /** A bar working alone gives the unit back its own tempo rules (asking for the whole of it, again). */
  const restoreUnit = () => {
    const back = unit.current;
    unit.current = null;
    if (!back) return;
    visitCfg.current = back.cfg;
    visit.current = afterPause(back.visit);
    setBpm(Math.max(minTempo, even(back.bpm * REJOIN)));
  };

  /** Back into the piece, where it was left. */
  const endSpot = useCallback(() => {
    stop();
    const back = unit.current;
    unit.current = null;
    if (back) {
      // a bar that worked alone rejoins the unit just under where it was working
      visitCfg.current = back.cfg;
      visit.current = afterPause(back.visit);
      setHandTempo(false);
      setBpm(Math.max(minTempo, even(back.bpm * REJOIN)));
      setSpot(null);
      setTakes({ clean: 0, unclean: 0 });
      setLastTake(null);
      clock.current.event = performance.now();
      setPhase("time");
      setLoopKey((k) => k + 1);
      return;
    }
    setSpot(null);
    setTakes({ clean: 0, unclean: 0 });
    setLastTake(null);
    visit.current = afterPause(visit.current);
    clock.current.event = performance.now();
    setPhase(spotFrom.current);
  }, [stop, minTempo]);

  /** By hand: take these bars of the exercise out (slots of its timeline). */
  const spotAt = useCallback(
    (from: number, to: number) => {
      const sp = whole && phase !== "result" ? spotOf(whole, Math.max(whole.from, from), Math.min(whole.to, to)) : null;
      if (sp && phase === "time" && !spot && !selfGuided) startBandSpot({ ...sp, asked: true });
      else if (sp) startSpot({ ...sp, asked: true }, phase === "time" ? "time" : "pace");
    },
    [whole, phase, startSpot, startBandSpot, spot, selfGuided],
  );

  const acceptSpot = useCallback(() => {
    if (!suggestedSpot || phase === "result") return;
    if (phase === "time" && !spot && !selfGuided) startBandSpot({ ...suggestedSpot, asked: true });
    else startSpot({ ...suggestedSpot, asked: true }, phase === "time" ? "time" : "pace");
  }, [suggestedSpot, phase, startSpot, startBandSpot, spot, selfGuided]);

  const dismissSpot = useCallback(() => setSuggestedSpot(null), []);

  // intro → first phase (auto timer, or immediately woken by a fresh played note after a brief ringout guard).
  // Never dismiss `result` on a stray played note: the player needs to read what happened first.
  useEffect(() => {
    if (phase !== "intro" || !card || inactive) return;
    const id = window.setTimeout(() => nextPhase("intro"), box === 0 ? INTRO_NEW_MS : INTRO_MS);
    return () => window.clearTimeout(id);
  }, [phase, card, inactive, box, nextPhase]);

  useEffect(() => {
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
      nextPhase("intro");
    });
  }, [phase, card, inactive, selfGuided, sessionSubscribe, nextPhase]);

  // listen: hear it once
  const heard = useRef(false);
  useEffect(() => {
    if (phase !== "listen" || !card || inactive) return;
    exposed.current = true;
    if (memoryExercise) memoryHeard.current = true;
    heard.current = false;
    void play(card.from, card.to, false);
  }, [phase, card, inactive, play, listenKey]);
  useEffect(() => {
    if (phase !== "listen" || inactive) return;
    if (playback.playing) heard.current = true;
    else if (heard.current) {
      heard.current = false;
      if (card?.once && !returnTo.current) conclude("clean");
      else nextPhase("listen");
    }
  }, [playback.playing, phase, inactive, nextPhase, card, conclude]);

  // at your own pace: count finished takes; starting over mid-take is free
  const afterTake = useRef<(() => void) | null>(null);
  const endingRef = useRef(ending); // read when the take's next action runs: "finish" may be asked for in between
  endingRef.current = ending;
  useEffect(() => {
    if (phase !== "pace" || !card || card.view === "chords" || !follow.done) return;
    assessment.current = conditionsFor("own-pace");
    assessedBpm.current = ownTempo.current ?? bpm;
    exposed.current = true;
    const clean = follow.takeStart === 0 && cleanTake(follow.results);
    const next = clean ? { ...takes, clean: takes.clean + 1 } : { ...takes, unclean: takes.unclean + 1 };
    setTakes(next);
    setLastTake({ ...takeShare(follow.results), clean });
    estimator.take(clean);
    feel();
    if (clean) glint();
    // a take that keeps going wrong in the same bar: that bar comes out. A take begun part-way
    // (the player went back to the hard part) still counts, for the bars it played.
    const abs: NoteResult[] = [];
    follow.results.forEach((r, i) => (abs[card.first + i] = i >= follow.takeStart ? r : null));
    for (let k = 1; k < follow.take; k++) evidence.restart();
    if (follow.takeStart === 0) {
      const heardAt: (number | null)[] = [];
      follow.wrongAt.forEach((m, i) => (heardAt[card.first + i] = m));
      evidence.notes(card.tl.targets.map((t) => t.midi), card.steps, abs, heardAt, card.first, card.last);
    }
    barBook.current = updateBars(barBook.current, barsHeard(card, abs), { bpm: null, day: today(), tune: barTune });
    persistBars(barBook.current);
    const sp = !spot && !clean && spotted < MAX_SPOTS ? trouble?.pass(abs) ?? null : null;
    afterTake.current = () => {
      if (endingRef.current) {
        if (clean) conclude("ok", takeShare(follow.results).hit / Math.max(1, follow.total));
        else finish();
        return;
      }
      // being here at all asks for one clean take; it takes as long as it takes (an echo or a set of
      // notes on the neck is done after a few unclean ones: there is no band to play it with)
      const searching = card.family === "ear" || card.family === "fretboard";
      if (next.clean >= Math.max(1, needClean) || (searching && next.unclean >= MAX_UNCLEAN)) {
        // an echo, or a set of notes found on the neck, is done once played: no band to play it in time with
        if ((card.family === "ear" || card.family === "fretboard") && !spot) {
          const done = next.clean >= Math.max(1, needClean);
          // the neck is known when the notes come quickly: the time allowed shrinks as the box rises
          const slow = card.family === "fretboard" && follow.seconds !== null && follow.seconds / Math.max(1, follow.total) > PROMPT_SECS[Math.min(box, PROMPT_SECS.length - 1)];
          const sh = takeShare(follow.results);
          conclude(done ? (slow ? "ok" : "clean") : "fail", sh.total ? sh.hit / sh.total : null);
        }
        else if (spot?.band) {
          // the bar is clean at the player's own pace: back with the band from the slowest tempo
          visit.current = afterPause(visit.current);
          setHandTempo(false);
          setBpm(minTempo);
          setPhase("time");
        } else (spot ? endSpot : enterTime)();
      }
      // at the player's own pace there is no band to keep going: the bars that keep going wrong come out now
      else if (sp) startSpot(sp, "pace");
      else follow.restart();
    };
    return () => { afterTake.current = null; };
  }, [phase, follow.done]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (phase !== "pace" || !card || card.view !== "chords" || !chords.done) return;
    assessment.current = conditionsFor("own-pace");
    assessedBpm.current = ownTempo.current ?? bpm;
    exposed.current = true;
    setTakes((t) => ({ ...t, clean: t.clean + 1 }));
    glint();
    afterTake.current = () => endingRef.current ? conclude("ok", 1) : enterTime();
    return () => { afterTake.current = null; };
  }, [phase, chords.done]); // eslint-disable-line react-hooks/exhaustive-deps

  // A search found to its last note: counted, never punished. The stats travel with the player.
  useEffect(() => {
    if (phase !== "pace" || !card || !searching || !search.done) return;
    assessment.current = conditionsFor("own-pace");
    assessedBpm.current = bpm;
    exposed.current = true;
    const sum = searchSummary(search);
    // on the neck it is also about speed: the time allowed a note shrinks as the box rises
    const slow = card.family === "fretboard" && sum.ms / Math.max(1, sum.notes) / 1000 > PROMPT_SECS[Math.min(box, PROMPT_SECS.length - 1)];
    const result: Result = sum.clean && !slow ? "clean" : "ok";
    if (card.kind === "onstring" && neckDebug()) {
      // low-string detection, logged for checking by ear before anything changes (plan §3.8)
      console.info("[neck]", { string: card.steps[card.first]?.string, targets: midis, path: search.path, tries: search.tries, found: search.found });
    }
    if (card.family === "ear") saveEcho(recordCall(loadEcho(), { targets: midis, tries: search.tries, found: search.found }));
    else saveNeck(recordSet(loadNeck(), midis.map((_, i) => {
      const step = card.steps[card.first + i];
      return { string: step?.string ?? 0, fret: step?.fret ?? 0, ms: search.found[i], wrong: search.tries[i] };
    })));
    estimator.take(result === "clean");
    feel();
    if (result === "clean") glint();
    afterTake.current = () => conclude(result, sum.notes / Math.max(1, sum.notes + sum.wrong));
    return () => { afterTake.current = null; };
  }, [phase, search.done]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the completed take, but defer its next action while a menu owns the guitar.
  const takeDone = searching ? search.done : card?.view === "chords" ? chords.done : follow.done;
  useEffect(() => {
    if (phase !== "pace" || inactive || !takeDone) return;
    const id = window.setTimeout(() => afterTake.current?.(), NEXT_TAKE_MS);
    return () => window.clearTimeout(id);
  }, [phase, inactive, takeDone]);

  // Gentle ear-memory reinforcement: in own-pace mode on non-ear, non-fresh cards, if the player
  // misses the same note twice (repeated wrong pitch), quietly sound the target pitch once so
  // ear, staff symbol and finger position bind together right away instead of waiting 8s in silence.
  const wrongEarRef = useRef<{ key: string; count: number; sounded: boolean }>({ key: "", count: 0, sounded: false });
  useEffect(() => {
    if (phase !== "pace" || !card || inactive || selfGuided || card.view === "chords" || card.family === "ear" || card.fresh) {
      wrongEarRef.current = { key: "", count: 0, sounded: false };
      return;
    }
    const idx = card.first + follow.index;
    const slotKey = `${cardKey}:${follow.take}:${idx}`;
    if (wrongEarRef.current.key !== slotKey) {
      wrongEarRef.current = { key: slotKey, count: 0, sounded: false };
    }
    if (follow.wrong === null || wrongEarRef.current.sounded) return;
    wrongEarRef.current.count += 1;
    if (wrongEarRef.current.count < 2) return;
    const targetMidi = card.tl.targets[idx]?.midi;
    if (targetMidi === undefined) return;
    wrongEarRef.current.sounded = true;
    const id = window.setTimeout(() => hintNote(targetMidi), 360);
    return () => window.clearTimeout(id);
  }, [phase, card, cardKey, inactive, selfGuided, follow.index, follow.take, follow.wrong]);

  // the harmony under your own-pace playing: a soft chord whenever it changes
  const lastPad = useRef("");
  const paceIndex = card?.view === "chords" ? chords.index : follow.index;
  useEffect(() => {
    if (phase !== "pace" || !card || inactive) {
      lastPad.current = "";
      return;
    }
    const i = card.first + Math.min(paceIndex, card.last - card.first);
    if (card.view === "chords") {
      const ctx = card.context[i];
      const sym = `${i}`;
      if (ctx?.chord && sym !== lastPad.current) bassHint(40 + mod((ctx.chord.bass ?? ctx.chord.root) - 40));
      lastPad.current = sym;
      return;
    }
    const ctx = card.context[i];
    const sym = ctx?.chord?.symbol ?? "";
    if (ctx?.chord && sym !== lastPad.current) {
      const c = ctx.chord;
      const third = c.third ?? 4;
      const low = 52 + mod(c.root + third - 52);
      padChord([40 + mod((c.bass ?? c.root) - 40), low, low + c.fifth - third, low + (c.seventh ?? 12) - third]);
    }
    lastPad.current = sym;
  }, [phase, card, inactive, paceIndex, follow.take]);

  // At their own pace there is no tempo, until the player has one: once the notes come evenly,
  // that tempo is known. It is not clicked back at them (a click that follows the player teaches
  // nothing); it decides where the click starts when the band comes in.
  const beat = useRef<{ index: number; at: number; ms: number[] }>({ index: -1, at: 0, ms: [] });
  const [pulse, setPulse] = useState<number | null>(null);
  useEffect(() => {
    const b = beat.current;
    if (phase !== "pace" || !card || card.view === "chords" || inactive) {
      beat.current = { index: -1, at: 0, ms: [] };
      setPulse(null);
      return;
    }
    const now = performance.now();
    clock.current.event = now;
    clock.current.nudges = 0;
    const i = follow.index - 1; // the note just played
    const t = card.tl.targets;
    const beatsTo = (k: number) => t[card.first + k].t - t[card.first + k - 1].t;
    if (i >= 1 && b.index === i - 1 && beatsTo(i) > 0) b.ms = [...b.ms, (now - b.at) / beatsTo(i)].slice(-PULSE_NOTES);
    else b.ms = [];
    const landed = b.index !== i; // a new note, not this effect running again
    b.index = i;
    b.at = now;
    if (landed && i >= 0 && follow.results[i]) {
      const hit = follow.results[i] === "hit";
      estimator.note(hit);
      feel();
      if (hit) setDecay((d) => Math.max(0, d - 0.11));
      else {
        setDecay((d) => Math.min(0.75, d + 0.10));
        setMissSerial((n) => n + 1);
      }
    }
    const sorted = [...b.ms].sort((x, y) => x - y);
    const mid = sorted[sorted.length >> 1];
    const steady = sorted.length === PULSE_NOTES && (sorted[sorted.length - 1] - sorted[0]) / mid < PULSE_SPREAD && mid > 250 && mid < 2000;
    if (steady) ownTempo.current = Math.round(60000 / mid);
    setPulse(steady ? Math.round(60000 / mid) : null);
  }, [phase, card, inactive, follow.index, follow.take]); // eslint-disable-line react-hooks/exhaustive-deps

  // a run-through is recorded (audio/recorder.ts): a take left unfinished is not kept
  const take = useRef<{ stop(): Promise<Blob | null> } | null>(null);
  const runNow = phase === "time" && Boolean(card?.run) && !inactive;
  useEffect(() => {
    if (!runNow) return;
    const stream = input.stream?.();
    if (!stream) return;
    take.current = record(stream);
    return () => {
      const t = take.current;
      take.current = null;
      void t?.stop();
    };
  }, [runNow, cardKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // in time: loop with the band
  useEffect(() => {
    if (phase !== "time" || !card || inactive || waiting) return;
    const id = window.setTimeout(() => {
      manualTempoChanged.current = false;
      void play(card.from, card.to, true);
    }, timeStarts.current++ === 0 ? START_TIME_MS : 250);
    return () => window.clearTimeout(id);
  }, [phase, card, inactive, waiting, loopKey, play]);

  // each note scored in time feeds the estimate of how it is going and subtle decay/bloom visuals
  const scored = useRef<NoteResult[]>([]);
  useEffect(() => {
    const before = scored.current;
    scored.current = playback.results;
    if (phase !== "time" || selfGuided || suspended) return;
    let fed = false;
    let hits = 0;
    let misses = 0;
    playback.results.forEach((r, i) => {
      if (r && !before[i]) {
        estimator.note(r === "hit");
        if (r === "hit") hits++;
        else misses++;
        fed = true;
      }
    });
    if (fed) {
      feel();
      if (misses > 0) {
        setDecay((d) => Math.min(0.75, d + 0.10 * misses));
        setMissSerial((n) => n + misses);
      } else if (hits > 0) {
        setDecay((d) => Math.max(0, d - 0.10 * hits));
      }
    }
  }, [playback.results]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const p = playback.lastPass;
    if (phase !== "time" || !p || !card || !p.total || suspended) return;
    if (selfGuided) return;
    const stableTempo = p.tempoStable === true && !manualTempoChanged.current;
    manualTempoChanged.current = false;
    assessedBpm.current = p.bpm ?? Math.min(bpm, card.bpm);
    assessment.current = conditionsFor(card.run && stableTempo ? "fixed" : "adaptive");
    if (!stableTempo) assessment.current.uninterrupted = false;
    exposed.current = true;
    if (p.heard < HEARD_FRAMES) {
      // nothing heard: not an attempt. A few of those and the band waits for a note; nothing ends.
      const n = silent + 1;
      setSilent(n);
      if (n >= SILENT_PASSES) {
        stop();
        setWaiting(true);
      }
      return;
    }
    setSilent(0);
    setHeardBpm(assessedBpm.current);
    const score = p.hit / p.total;
    if (card.run) {
      if (card.view === "score" || card.view === "fretboard") evidence.notes(card.tl.targets.map((t) => t.midi), card.steps, p.results, p.wrong, card.first, card.last);
      evidence.timing(p.at.slice(card.first, card.last + 1));
      // a run-through: once, top to bottom, and it is what it was
      const bars = barShares(card, p.results);
      evidence.weak(bars.filter((b) => b.share < WEAK_BAR).map((b) => b.bar));
      runBars.current = bars;
      // the take is kept with what it scored
      const rec = take.current;
      take.current = null;
      const recordingId = `take-${uid()}`;
      void keepPracticeWrite(finishTake({ id: recordingId, tuneId: card.tuneId, cardId: card.id, day: today(), at: Date.now(), bpm: assessedBpm.current, share: score, conditions: assessment.current, arrangementFingerprint: arrangementFor(card.tuneId) }, rec));
      conclude(score >= RUN_CLEAN && stableTempo ? "clean" : score >= card.pass ? "ok" : "fail", score, recordingId, { keepTempo: !stableTempo }); // a tempo changed partway proves no tempo
      return;
    }
    // A setting changed partway through: the next complete pass establishes the new tempo.
    if (!stableTempo) {
      if (ending) {
        if (bankedRef.current) {
          const b = bankedRef.current;
          conclude("clean", b.share, undefined, { bpm: b.bpm, conditions: b.conditions });
        } else finish();
      }
      return;
    }
    const targets = card.tl.targets.slice(card.first, card.last + 1);
    const beatMs = 60000 / assessedBpm.current;
    const spacing = targets.slice(1).reduce((shortest, t, i) => Math.min(shortest, (t.t - targets[i].t) * beatMs || shortest), beatMs);
    const timing = assessTiming(p.at.slice(card.first, card.last + 1), assessedBpm.current, spacing, {
      noiseFloorMs: measuredNoiseFloorMs(),
      trusted: isTimingTrusted(input.timingSource),
    });
    const onTime = (card.view === "chords" && card.kind !== "comping") || card.kind === "improv" || timing.steeringPass;
    const targetAccuracy = storeRef.current.settings.targetAccuracy;
    const passThreshold = effectivePass(card.pass, targetAccuracy);
    const pushPass = pushing !== null;
    if (ending) {
      if (bankedRef.current) {
        const b = !pushPass && score >= passThreshold && onTime && assessedBpm.current >= bankedRef.current.bpm
          ? { bpm: assessedBpm.current, share: score, conditions: assessment.current! }
          : bankedRef.current;
        conclude("clean", b.share, undefined, { bpm: b.bpm, conditions: b.conditions });
      } else if (score >= passThreshold && onTime && !pushPass) conclude("ok", score);
      else finish();
      return;
    }
    // A new phrase that has had enough for today ends after the pass that followed, unless the
    // player chose to stay on it.
    if (wrapUp) {
      const b = bankedRef.current;
      if (b) conclude("clean", b.share, undefined, { bpm: b.bpm, conditions: b.conditions });
      else conclude("ok", score);
      return;
    }

    const step = visitPass(visitCfg.current, visit.current, {
      share: score, pass: passThreshold, onTime, timingMeasured: timing.measured,
      bpm: assessedBpm.current, pending: bpm, now: performance.now(), targetAccuracy,
    });
    visit.current = step.state;
    // noodling: the player isn't attempting it yet; it is not scored at all
    if (step.quality === "noodle") return;

    // the next visit checks first: the whole unit once, then a bar that is still weak goes alone
    if (!checked.current && !spot && !step.push) {
      checked.current = true;
      const weak = !selfGuided && phase === "time" ? breakdown?.check(p.results, checkFirst) ?? null : null;
      if (weak) {
        startBandSpot(weak);
        return;
      }
    }

    // An organic stretch above the clean groove: mistakes never penalize; returns smoothly unless conquered cleanly
    if (step.push) {
      setPassLog((prev) => [...prev, { share: score, push: true, reason: "push", bpm: assessedBpm.current }]);
      if (step.action.kind === "tempo") {
        setPushing(null);
        setHandTempo(false);
        setBpm(step.action.to);
        setTempoLift({ from: assessedBpm.current, to: step.action.to, key: Date.now() });
      }
      return;
    }
    if (pushing !== null && step.state.push === null) setPushing(null);

    // orientation: the first passes of a visit (and after a pause) count for nothing unless clean
    if (step.action.kind === "settle") {
      setPassLog((prev) => [...prev, { share: score, settle: true, reason: "settle", bpm: assessedBpm.current }]);
      setSettling(true);
      setDecay(0.15);
      return;
    }
    setSettling(false);
    if (card.view === "score" || card.view === "fretboard") evidence.notes(card.tl.targets.map((t) => t.midi), card.steps, p.results, p.wrong, card.first, card.last);
    evidence.timing(p.at.slice(card.first, card.last + 1));
    // the bar picture: how each bar landed, its timing once that can be trusted, the tempo it held at
    const timedOk = timing.trusted && timing.fit && timing.limitMs > 0
      ? p.at.map((off) => (off === null || off === undefined ? null : Math.abs(off - timing.fit!.offset) <= timing.limitMs))
      : undefined;
    barBook.current = updateBars(barBook.current, barsHeard(card, p.results, timedOk), { bpm: onTime ? assessedBpm.current : null, day: today(), tune: barTune });
    persistBars(barBook.current);
    // breaking down a short unit: one bar that keeps failing while the rest holds goes alone
    const broken = !spot ? breakdown?.pass(p.results) ?? null : null;
    if (!spot && (!bestPass.current || score > bestPass.current.share || (score === bestPass.current.share && assessedBpm.current > bestPass.current.bpm)))
      bestPass.current = { share: score, bpm: assessedBpm.current, conditions: assessment.current };
    if (broken && step.quality !== "clean") {
      setPasses((prev) => [...prev, score]);
      setPassLog((prev) => [...prev, { share: score, clean: false, reason: "notes", bpm: assessedBpm.current }]);
      startBandSpot(broken);
      return;
    }
    setPasses((prev) => [...prev, score]);
    estimator.pass(score, timing.fit ? Math.max(timing.fit.spread, Math.abs(timing.fit.drift)) : null, beatMs);
    feel();
    const sp = !spot && spotted < MAX_SPOTS && card.kind !== "improv" ? trouble?.pass(p.results) ?? null : null;

    if (step.quality === "clean") {
      setPassLog((prev) => [...prev, { share: score, clean: true, reason: "clean", bpm: assessedBpm.current }]);
      setLoopLocked(true);
      setSuggestedSpot(null);
      setDecay(0);
      // Memory cards step cleanly through page → landmarks → hidden and finish when hidden lands.
      if (memoryExercise && !spot) {
        if (memoryStage !== "hidden") {
          changeMemoryStage(memoryStage === "page" ? "landmarks" : "hidden");
          return;
        }
        conclude("clean", score);
        return;
      }
      // a bar working alone: once it lands clean near the unit's tempo twice, it rejoins the unit
      if (spot?.band && unit.current) {
        if (assessedBpm.current >= unit.current.bpm * BAR_HOLDS - 1e-9 && ++holds.current >= 2) {
          endSpot();
          return;
        }
      } else if (!spot) {
        // Bank the highest clean pass of this visit and checkpoint its tempo permanently immediately.
        if (!bankedRef.current || assessedBpm.current >= bankedRef.current.bpm) {
          bankedRef.current = { bpm: assessedBpm.current, share: score, conditions: assessment.current! };
          setBankedBpm(assessedBpm.current);
          checkpointCleanBpm(card, assessedBpm.current);
        }
        // the day's target reached: the room shifts, but nothing stops
        if (visitCfg.current.climbs && assessedBpm.current >= target) setFreeRide(true);
      }
    } else {
      const timingOnly = score >= passThreshold && !onTime;
      setPassLog((prev) => [...prev, { share: score, clean: false, reason: timingOnly ? "timing" : "notes", bpm: assessedBpm.current }]);
      setDecay((d) => (timingOnly ? Math.max(d, 0.28) : step.quality === "minor" ? Math.max(0.12, d * 0.8) : Math.min(0.85, Math.max(0.36, d + 0.20))));
      setMissSerial((n) => n + 1);
      if (sp) setSuggestedSpot(sp); // a quiet offer; the groove stays alive
    }

    const action = step.action;
    if (action.kind === "tempo") {
      setHandTempo(false);
      setBpm(action.to);
      setTempoLift({ from: assessedBpm.current, to: action.to, key: Date.now() });
      if (action.why === "push") {
        setPushing({ from: assessedBpm.current, to: action.to });
        lift();
      } else if (action.why === "down") {
        setSlowed((n) => n + 1);
      } else {
        lift();
      }
    } else if (action.kind === "pace") {
      // mostly wrong notes: the band steps back until the notes are there again; the card comes
      // round once more later in the session
      backFrom.current = assessedBpm.current;
      stop();
      follow.restart();
      chords.restart();
      setTakes({ clean: 0, unclean: 0 });
      setLastTake(null);
      setBacked((n) => n + 1);
      setPushing(null);
      clock.current.event = performance.now();
      setPhase("pace");
    } else if (action.kind === "enough") {
      setWrapUp(true);
    }
  }, [playback.lastPass]); // eslint-disable-line react-hooks/exhaustive-deps

  // the band waits: any steady note brings it back in
  const subscribe = sessionSubscribe;
  useEffect(() => {
    if (!waiting || inactive) return;
    let run = 0;
    let last: number | null = null;
    return subscribe((f) => {
      const m = midiOf(f);
      run = m !== null && m === last ? run + 1 : m !== null ? 1 : 0;
      last = m;
      if (run >= 4) {
        setSilent(0);
        setWaiting(false);
        visit.current = afterPause(visit.current);
        setLoopKey((k) => k + 1);
      }
    });
  }, [waiting, inactive, subscribe]);

  // result → next card: only auto-advance on an explicit skip or when finishing after this pass.
  // Real exercise outcomes wait until the player chooses to move on so they can actually read them.
  useEffect(() => {
    if (phase !== "result" || inactive) return;
    const autoSkip = outcome?.result === "skip" && !outcome.excluded;
    if (!autoSkip && !ending) return;
    const id = window.setTimeout(
      () => {
        if (ending) finish();
        else if (pos + 1 < queue.length) setPos(pos + 1);
        else finish();
      },
      autoSkip ? SKIPPED_MS : RESULT_MS,
    );
    return () => window.clearTimeout(id);
  }, [phase, inactive, pos, queue.length, finish, outcome, ending]);

  // ---------- reacting to silence, absence and a lost input ----------

  /** The passage once more, then back to where the player was. From the guitar, or by itself after a long silence. */
  const hear = useCallback(() => {
    if (!card || phase === "result") return;
    stop();
    hush();
    setWaiting(false);
    setPaused(false);
    setAway(false);
    clock.current.event = performance.now();
    if (phase === "pace" || phase === "time") returnTo.current = phase;
    if (phase === "listen") setListenKey((k) => k + 1);
    else setPhase("listen");
  }, [card, phase, stop]);

  useEffect(() => {
    if (!running || finished || suspended) return;
    return subscribe((f) => {
      // a pitch, or (strummed chords often have none) simply sound
      if (midiOf(f) !== null || f.rms > SOUND_RMS) clock.current.heard = f.now;
    });
  }, [running, finished, suspended, subscribe]);

  const everySecond = useRef<(now: number, quiet: number) => void>(() => undefined);
  everySecond.current = (now, quiet) => {
    if (!card || inactive) return;
    if (selfGuided) return;
    if (quiet >= AWAY_MS && (phase === "pace" || phase === "time")) {
      stop();
      hush();
      setPaused(true);
      setAway(true);
      return;
    }
    if (phase !== "pace") return;
    if (memoryExercise && !spot && memoryStage !== "page") return; // recall stays quiet until help is requested
    const c = clock.current;
    const still = now - Math.max(c.heard, c.event);
    // an echo is never given away note by note: after a long silence the call is played again
    if (card.family === "ear") {
      if (still >= NUDGE_MS + REPLAY_MS) {
        c.event = now;
        hear();
      }
      return;
    }
    if (c.nudges >= NUDGES) {
      // a whole tune stays where the player left it: the score never jumps back to the top by itself
      if (still >= REPLAY_MS && !card.run && card.step?.kind !== "tune") {
        c.nudges = 0;
        hear();
      }
    } else if (still >= (spot ? SPOT_NUDGE_MS : NUDGE_MS)) {
      c.nudges++;
      exposed.current = true;
      c.event = now;
      setNudge((n) => n + 1);
      const i = card.first + Math.min(paceIndex, card.last - card.first);
      const chord = card.context[i]?.chord;
      if (card.view === "chords") {
        if (chord) bassHint(40 + mod((chord.bass ?? chord.root) - 40));
      } else {
        hintNote(card.tl.targets[i].midi);
        if (spot && settings.voice) say(noteName(card, i));
      }
    }
  };
  const live = useRef({ paused: inactive, playing: playback.playing });
  live.current = { paused: inactive, playing: playback.playing };
  useEffect(() => {
    if (!running || finished) return;
    let last = performance.now();
    const id = window.setInterval(() => {
      const now = performance.now();
      const dt = now - last;
      last = now;
      const c = clock.current;
      const quiet = now - c.heard;
      // playing, or listening to the app play: not sitting in front of it
      if (!live.current.paused && (quiet < IDLE_MS || (live.current.playing && quiet < 3 * IDLE_MS) || (selfGuided && live.current.playing))) {
        c.active += dt;
        c.card += dt;
      }
      everySecond.current(now, quiet);
    }, 1000);
    return () => window.clearInterval(id);
  }, [running, finished, selfGuided]);

  // resting: a steady note wakes the session
  useEffect(() => {
    if (!away || suspended) return;
    let run = 0;
    let last: number | null = null;
    return subscribe((f) => {
      const m = midiOf(f);
      run = m !== null && m === last ? run + 1 : m !== null ? 1 : 0;
      last = m;
      if (run < 4) return;
      clock.current.event = f.now;
      visit.current = afterPause(visit.current);
      setAway(false);
      setPaused(false);
      setLoopKey((k) => k + 1);
    });
  }, [away, suspended, subscribe]);

  // the input went away (unplugged, switched off): hold still, and carry on when it is back
  useEffect(() => {
    if (!running || finished || selfGuided || suspended) return;
    if (!listening && !paused) {
      lostInput.current = true;
      interrupted.current = true;
      stop();
      hush();
      setPaused(true);
    } else if (listening && lostInput.current) {
      lostInput.current = false;
      clock.current.event = performance.now();
      visit.current = afterPause(visit.current);
      setPaused(false);
      setLoopKey((k) => k + 1);
    }
  }, [listening, running, finished, selfGuided, suspended]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- by hand: note keys on the guitar, the pad, keys or a pedal ----------

  const togglePause = useCallback(() => {
    if (!paused) {
      if (phase === "pace" || phase === "time") interrupted.current = true;
      stop();
      hush();
    } else {
      ensureAudio();
      void Tone.start().catch(() => undefined);
      if (!selfGuidedRef.current && (input.status === "idle" || input.status === "error")) void input.start();
      lostInput.current = false;
      clock.current.event = performance.now();
      visit.current = afterPause(visit.current);
      if (phase === "time") setLoopKey((k) => k + 1);
    }
    setAway(false);
    setPaused(!paused);
  }, [paused, stop, phase, input]);

  /** Leaving a visit that was really played: its best pass, at the tempo that pass was played at. */
  const concludePlayed = useCallback(() => {
    parking.current = false;
    // after a reload only the pass log is left to say which tempo belonged to which pass
    const best = bestPass.current ?? passLog.reduce<{ share: number; bpm: number; conditions?: AttemptConditions } | null>(
      (top, p) => (!p.push && !p.settle && p.bpm !== undefined && (!top || p.share > top.share) ? { share: p.share, bpm: p.bpm } : top), null);
    if (best) conclude("ok", best.share, undefined, { bpm: best.bpm, conditions: best.conditions });
    else conclude("ok", Math.max(...passes));
  }, [conclude, passLog, passes]);

  const skip = useCallback(() => {
    if (!card) return;
    setPaused(false);
    setAway(false);
    if (spot && phase !== "result") endSpot();
    else if (card.once && phase === "listen") conclude("clean");
    else if (phase === "intro" || phase === "listen") nextPhase(phase);
    else if (phase === "pace") {
      // An echo, or notes found on the neck: there is no band to go on to
      if (card.family === "ear" || card.family === "fretboard") conclude("skip");
      else {
        stop();
        enterTime();
      }
    } else if (phase === "time") {
      if (bankedRef.current) {
        const b = bankedRef.current;
        conclude("clean", b.share, undefined, { bpm: b.bpm, conditions: b.conditions });
      } else if (!selfGuided && passes.length >= 2) concludePlayed();
      else conclude("skip");
    }
    else if (pos + 1 < queue.length) setPos(pos + 1);
    else finish();
  }, [card, phase, nextPhase, stop, conclude, pos, queue.length, finish, enterTime, spot, endSpot, selfGuided, passes, concludePlayed]);

  /** Step back to the previous exercise in this session, banking any earned clean pass first. */
  const prev = useCallback(() => {
    if (!running || finished || pos <= 0) return;
    commitBanked();
    stop();
    hush();
    setPaused(false);
    setAway(false);
    setWaiting(false);
    setEnding(false);
    setSpot(null);
    setPos((p) => Math.max(0, p - 1));
  }, [running, finished, pos, commitBanked, stop]);

  /** On to the next exercise, from wherever this one is. If a clean pass was already banked in Free Ride, bank it cleanly! */
  const next = useCallback(() => {
    if (!card) return;
    setPaused(false);
    setAway(false);
    hush();
    if (phase !== "result") {
      if (!selfGuided && bankedRef.current) {
        const b = bankedRef.current;
        conclude("clean", b.share, undefined, { bpm: b.bpm, conditions: b.conditions });
        return;
      }
      // leaving a visit that was really played: it stays in its box and, after a long fight, it is
      // set aside to come back a few exercises later. Nothing is a failure.
      if (!selfGuided && phase === "time" && passes.length >= 2) {
        concludePlayed();
        return;
      }
      let recordingId: string | undefined;
      if (selfGuided && card.run) {
        const rec = take.current;
        take.current = null;
        recordingId = `take-${uid()}`;
        void keepPracticeWrite(finishTake({ id: recordingId, tuneId: card.tuneId, cardId: card.id, day: today(), at: Date.now(), bpm, share: null, conditions: conditionsFor(phase === "time" ? "fixed" : "own-pace"), arrangementFingerprint: arrangementFor(card.tuneId) }, rec));
      }
      conclude(selfGuided ? "ok" : "skip", null, recordingId);
    }
    else if (pos + 1 < queue.length) setPos(pos + 1);
    else finish();
  }, [card, phase, conclude, pos, queue.length, finish, selfGuided, bpm, options.arrangementFingerprint, options.arrangementFingerprints, tuneIds, guideMelody, nudge, follow.take, mix.shadow, passes, concludePlayed]);

  /**
   * Explicitly accept this piece as done and exclude it from future sessions/scoring.
   * Unlocks any downstream cards that depended on it without fabricating measured attempts or clean tempos.
   */
  const accept = useCallback(() => {
    if (!whole) return;
    stop();
    hush();
    setPaused(false);
    setAway(false);
    setWaiting(false);
    setSpot(null);
    const before = storeRef.current;
    const prev = before.cards[whole.id];
    const from = prev?.box ?? 0;
    const nextState = excludeCard(prev, whole);
    const unlocked = deck.cards
      .filter((c) => c.needs === whole.id && !before.cards[c.id])
      .slice(0, 2)
      .map((c) => c.title);
    const n: Store = { ...before, cards: { ...before.cards, [whole.id]: nextState } };
    storeRef.current = n;
    saveStore(n);
    setStore(n);
    const o: Outcome = {
      id: whole.id,
      at: pos,
      result: "skip",
      excluded: true,
      from,
      to: from,
      bpm,
      share: null,
      secs: Math.round(clock.current.card / 1000),
      also: [],
      spots: spotted,
      ...(unlocked.length ? { unlocked } : {}),
    };
    bankedRef.current = null;
    setBankedBpm(null);
    setFreeRide(false);
    setSuggestedSpot(null);
    setLog((l) => [...l, o]);
    setOutcome(o);
    setPhase("result");
  }, [whole, stop, deck, pos, bpm, spotted, saveStore]);

  /** Return an excluded exercise back to active scheduling. */
  const restoreExcluded = useCallback(
    (id: string) => {
      const before = storeRef.current;
      const prev = before.cards[id];
      if (!prev?.excluded) return;
      const n: Store = { ...before, cards: { ...before.cards, [id]: restoreCard(prev, today()) } };
      storeRef.current = n;
      saveStore(n);
      setStore(n);
    },
    [saveStore],
  );

  const finishAfterPass = useCallback(() => {
    if (phase === "result" || phase === "intro" || phase === "listen" || selfGuided || waiting || !listening) finish();
    else setEnding(true);
  }, [phase, selfGuided, waiting, listening, finish]);

  const continueWithoutScoring = useCallback(() => {
    setSelfGuided(true);
    setPaused(false);
    setAway(false);
    setWaiting(false);
    lostInput.current = false;
    interrupted.current = true;
    setPasses([]);
    bestPass.current = null;
    setLastTake(null);
    setTakes({ clean: 0, unclean: 0 });
    setFlow(0.5);
    setRun(0);
    setLoopKey((value) => value + 1);
  }, []);

  /**
   * The same exercise in another shape: `to` takes `from`'s place wherever the session has it,
   * and the current visit starts over (a new shape is new music, so it opens at the player's pace).
   */
  const swap = useCallback((from: string, to: string) => {
    if (from === to || !queue.includes(from)) return;
    if (cardRef.current?.id === from) commitBanked(); // the clean pass already earned in the old shape counts
    setPaused(false);
    setAway(false);
    setWaiting(false);
    setSpot(null);
    setQueue((q) => q.map((id) => (id === from ? to : id)));
  }, [queue, commitBanked]);

  /** Straight to one way of working on this exercise. */
  const go = useCallback(
    (to: "pace" | "time") => {
      if (!card || phase === "result") return;
      // already playing in time: the pass carries on rather than jumping back to the top
      if (to === "time" && phase === "time" && playback.playing && !paused && !waiting) return;
      returnTo.current = null;
      stop();
      hush();
      setPaused(false);
      setAway(false);
      setWaiting(false);
      restoreUnit();
      setSpot(null); // asking for the whole of it ends a part taken out
      clock.current.event = performance.now();
      if (to === "pace") {
        restartFollow();
        restartChords();
        setTakes({ clean: 0, unclean: 0 });
        setLastTake(null);
        setPhase("pace");
      } else if (phase === "time") setLoopKey((k) => k + 1);
      else enterTime();
    },
    [card, phase, stop, restartFollow, restartChords, enterTime, playback.playing, paused, waiting],
  );

  const again = useCallback(() => {
    if (!card) return;
    stop();
    if (phase === "result") {
      // The exercise was finished and counted. Playing it again is an attempt of its own, on top of
      // what the first one left, never a rewrite of it.
      const now = storeRef.current.cards[card.id];
      cardPreVisitRef.current = now && now.seen > 0 ? now : undefined;
      visitCommittedRef.current = false;
      priorBestRef.current = now?.bestCleanBpm ?? null;
      setPriorBest(priorBestRef.current);
      startBpmRef.current = bpm;
      clock.current.card = 0;
      setAttemptKey((n) => n + 1);
      setSpotted(0);
      setSlowed(0);
      setBacked(0);
      setOutcome(null);
      bankedRef.current = null;
      setBankedBpm(null);
    }
    bestPass.current = null;
    exposed.current = true;
    interrupted.current = true;
    setPaused(false);
    setAway(false);
    setWaiting(false);
    setTakes({ clean: 0, unclean: 0 });
    setLastTake(null);
    setPasses([]);
    setPassLog([]);
    setSettling(false);
    setLoopLocked(false);
    setTempoLift(null);
    // restarted partway: a clean pass already earned this visit stays banked
    setFreeRide(false);
    setSuggestedSpot(null);
    setPushing(null);
    setWrapUp(false);
    setDecay(0);
    restoreUnit();
    visit.current = startVisit(visitCfg.current, performance.now());
    setSilent(0);
    setSpot(null);
    restartFollow();
    restartChords();
    restartSearch();
    setPhase("intro");
  }, [card, phase, bpm, stop, restartFollow, restartChords, restartSearch]);

  /** By hand: the tempo moves at once (the band doesn't stop), and lowering it anchors the visit ceiling there. */
  const tempo = useCallback((delta: number) => {
    const next = Math.min(maxTempo, Math.max(minTempo, bpm + delta));
    if (phase === "time" && next !== bpm) manualTempoChanged.current = true;
    visit.current = manualTempo(visit.current, next, delta);
    setPushing(null);
    setHandTempo(true);
    setBpm(next);
    setTarget(visit.current.ceiling);
  }, [minTempo, maxTempo, bpm, phase]);

  /** Stay on a new phrase past "enough for today": it becomes open-ended. */
  const stayOn = useCallback(() => {
    if (!wrapUp) return;
    visitCfg.current = stay(visitCfg.current);
    setLearning(false);
    setWrapUp(false);
  }, [wrapUp]);

  // the contextual key: one action at a time, never the dedicated Next
  const actKind: ActKind | null = phase !== "time" || selfGuided ? null : wrapUp ? "stay" : null;
  const act = useCallback(() => {
    if (actKind === "stay") stayOn();
  }, [actKind, stayOn]);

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

  const heardStrings = useRef<Map<number, StringEstimate>>(new Map());
  const heardString = useCallback((midi: number): StringEstimate | null => heardStrings.current.get(midi) ?? null, []);
  const { subscribe: subscribeInput } = input;
  const trackStrings = running && listening && !inactive && !selfGuided && (phase === "pace" || phase === "time") && card?.view !== "chords";

  useEffect(() => {
    heardStrings.current.clear();
  }, [cardKey]);

  useEffect(() => {
    if (!trackStrings) return;
    const tracker = createStringTracker(getActiveStringModel);
    const attacks = createAttacks();
    return subscribeInput((f) => {
      const found = attacks(f);
      const p = pitchOf(f);
      const m = p.frequency !== null ? midiOfFrequency(p.frequency) : null;
      const est = tracker.push(f, m, p.frequency, found.length > 0);
      if (est && est.confidence >= 0.35) heardStrings.current.set(est.midi, est);
    });
  }, [trackStrings, subscribeInput]);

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

  /** "Hear it again" asked for by the player, not the silence: a sign the passage isn't in the ear yet. */
  const askHear = useCallback(() => {
    evidenceRef.current.hear();
    hear();
  }, [hear]);

  return {
    store,
    settings,
    updateSettings,
    setMeta,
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
    acceptSpot,
    dismissSpot,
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
    setLoopMode,
    loopLocked,
    tempoLift,
    // a decided tempo that has not landed yet: shown a pass ahead
    tempoAhead: phase === "time" && heardBpm !== null && heardBpm !== bpm && !handTempo ? bpm : null,
    learning,
    wrapUp,
    pushing,
    actKind,
    act,
    stayOn,
    breathing: playback.breathing,
    reentry: playback.reentry,
    slowed,
    backed,
    outcome,
    log,
    spot,
    spotted,
    spotAt,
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
    memoryStage: memoryExercise ? spot ? "page" as const : memoryVisit.current === cardKey ? memoryStage : initialMemory.stage : null,
    memoryReview: initialMemory.review,
    toggleMemoryPage: () => changeMemoryStage(memoryStage === "page" ? "landmarks" : "page", true),
    keys,
    active,
    click,
    setClick,
    gapped,
    start,
    begin,
    resume,
    resumeFrom,
    remaining,
    snapshot,
    finish,
    finishAfterPass,
    continueWithoutScoring,
    keepGoing,
    exit,
    togglePause,
    skip,
    prev,
    next,
    accept,
    restoreExcluded,
    go,
    swap,
    hear: askHear,
    again,
    tempo,
    listeningOff: !listening && !selfGuided,
    /** Time spent playing this session, in ms: sitting in front of it doesn't count. */
    elapsed: () => (running ? clock.current.active : 0),
  };
}

export type SessionApi = ReturnType<typeof useSession>;
