// A session as it runs: what is behind the exercise on screen, in one object the hook (useSession) keeps. What a
// session does is in plain functions over it, in this folder. `now` is the last render: they read it when they
// run, so none can act on an exercise, a tempo or a phase that is no longer there.

import { type Dispatch, type SetStateAction } from "react";
import { type Store, type AttemptConditions, type CardState, type Settings } from "../leitner";
import { type MemoryStage, type Outcome, type Phase, type SessionOptions, type PassEntry, type ActKind } from "./types";
import { type VisitConfig, type VisitState, startVisit } from "../visit";
import { type BarBook, type Breakdown } from "../bars";
import { type VisitSnapshot } from "../resume";
import { type NoteResult } from "../../core/contract";
import { type StringEstimate } from "../../listen/stringDetect";
import { type Support } from "../support";
import { type Card, type Deck } from "../deck";
import type { useFollower } from "../../follow/useFollower";
import { type InputApi } from "../../listen/useInput";
import { type EvidenceLog } from "../evidence";
import { type Estimator } from "../estimator";
import { type Spot, type Trouble } from "../spot";
import type { usePlayback } from "../../tunes/usePlayback";
import type { useChordFollower } from "../useChordFollower";
import type { useSearch } from "../../follow/useSearch";
import { NO_VISIT } from "./rules";

export type Setter<T> = Dispatch<SetStateAction<T>>;

export interface SessionCore {
  store: Store; // the box, ahead of the screen
  memorySeen: Set<MemoryStage>;
  memoryVisit: string;
  spotFrom: "pace" | "time"; // where the piece carries on after it
  log: Outcome[];
  recorded: { outcomes: number; ms: number; }; // already written to the session history
  timeStarts: number; // in-time loops started for this card
  visitCfg: VisitConfig;
  visit: VisitState;
  backFrom: number | null; // the tempo the band stepped away at
  parking: boolean; // leaving a long fight: it comes back a few exercises later
  grown: Map<string, number>; // frontier units added to the plan this session, per tune
  barBook: BarBook; // the bar picture as this visit leaves it, written with its attempt
  checked: boolean; // the visit's first pass has checked what settled overnight
  unit: { bpm: number; visit: VisitState; cfg: VisitConfig; } | null; // where a unit was, while one bar works alone
  holds: number; // clean passes of a broken-down bar near the unit's tempo
  priorBest: number | null;
  startBpm: number;
  banked: { bpm: number; share: number; conditions: AttemptConditions; } | null;
  cardPreVisit: CardState | undefined;
  visitCommitted: boolean;
  resumeCounted: string; // the exercise (its cardKey) reopened after its clean pass was counted when the session ended
  bestPass: { share: number; bpm: number; conditions?: AttemptConditions; } | null; // the best scored pass, with the tempo it was played at
  memoryHeard: boolean; // the music was played to the player during this memory visit
  pendingRestore: VisitSnapshot | null;
  pendingRestorePaused: boolean;
  runBars: Outcome["bars"]; // the last run-through, bar by bar
  returnTo: Phase | null; // where a "hear it again" goes back to
  lostInput: boolean;
  ownTempo: number | null; // the last steady tempo at the player's own pace
  exposed: boolean;
  interrupted: boolean;
  assessment: AttemptConditions | undefined;
  assessedBpm: number | undefined;
  manualTempoChanged: boolean;
  clock: { active: number; card: number; heard: number; event: number; nudges: number; }; // the session's clock: only time spent playing counts
  visitSnap: Omit<VisitSnapshot, "banked" | "memorySeen" | "exposed" | "cardMs" | "visitState"> | null;
  heard: boolean;
  afterTake: (() => void) | null; // what follows the take just finished
  wrongEar: { key: string; count: number; sounded: boolean; }; // the note missed at the player's own pace: missed twice, it is sounded once
  lastPad: string; // the chord sounding under own-pace playing
  beat: { index: number; at: number; ms: number[]; }; // the notes just played at the player's own pace, to know their tempo
  take: { stop(): Promise<Blob | null>; } | null; // a run-through being recorded; a take left unfinished is not kept
  scored: NoteResult[]; // the notes already fed to the estimate
  live: { paused: boolean; playing: boolean; };
  heardStrings: Map<number, StringEstimate>;
  now: SessionNow;
  set: SessionSetters;
}

/** What was rendered last. */
export interface SessionNow {
  tuneIds: string[];
  selfGuided: boolean;
  phase: Phase;
  guideMelody: boolean;
  memoryExercise: boolean;
  mix: { guide: boolean; shadow: Support | null };
  card: Card | undefined;
  nudge: number;
  follow: ReturnType<typeof useFollower>;
  stop: () => void;
  restartFollow: () => void;
  restartChords: () => void;
  input: InputApi;
  deck: Deck;
  pos: number;
  spotted: number;
  options: SessionOptions;
  evidence: EvidenceLog;
  queue: string[];
  outcome: Outcome | null;
  byId: Map<string, Card>;
  running: boolean;
  finished: boolean;
  remaining: number;
  currentConcluded: boolean;
  resumePos: number;
  minTempo: number;
  estimator: Estimator;
  maxTempo: number;
  target: number;
  doListen: boolean;
  needClean: number;
  spot: (Spot & { key: string; }) | null;
  heardBefore: boolean;
  memoryStage: MemoryStage;
  bpm: number;
  learning: boolean;
  backed: number;
  cardKey: string;
  whole: Card | undefined;
  suggestedSpot: Spot | null;
  inactive: boolean;
  paceIndex: number;
  settings: Settings;
  paused: boolean;
  passLog: PassEntry[];
  passes: number[];
  waiting: boolean;
  listening: boolean;
  playback: ReturnType<typeof usePlayback>;
  restartSearch: () => void;
  wrapUp: boolean;
  actKind: ActKind | null;
  suspended: boolean;
  initialMemory: { stage: MemoryStage; review: boolean; rehearsed: boolean };
  box: number;
  sessionSubscribe: InputApi["subscribe"];
  takes: { clean: number; unclean: number; };
  barTune: string | undefined;
  trouble: Trouble | null;
  ending: boolean;
  chords: ReturnType<typeof useChordFollower>;
  searching: boolean;
  search: ReturnType<typeof useSearch>;
  midis: number[];
  runNow: boolean;
  play: ReturnType<typeof usePlayback>["play"];
  silent: number;
  pushing: { from: number; to: number; } | null;
  breakdown: Breakdown | null;
  checkFirst: number[];
  away: boolean;
}

/** What puts it on screen. */
export interface SessionSetters {
  setStore: Setter<Store>;
  setMemoryStage: Setter<MemoryStage>;
  setLastTake: Setter<{ hit: number; total: number; clean: boolean; } | null>;
  setTakes: Setter<{ clean: number; unclean: number; }>;
  setLoopKey: Setter<number>;
  setQueue: Setter<string[]>;
  setPos: Setter<number>;
  setFinished: Setter<boolean>;
  setSelfGuided: Setter<boolean>;
  setEnding: Setter<boolean>;
  setPaused: Setter<boolean>;
  setAway: Setter<boolean>;
  setLog: Setter<Outcome[]>;
  setRunning: Setter<boolean>;
  setBankedBpm: Setter<number | null>;
  setFlow: Setter<number>;
  setRun: Setter<number>;
  setBpm: Setter<number>;
  setTarget: Setter<number>;
  setHandTempo: Setter<boolean>;
  setPhase: Setter<Phase>;
  setSpot: Setter<(Spot & { key: string; }) | null>;
  setFreeRide: Setter<boolean>;
  setSuggestedSpot: Setter<Spot | null>;
  setPushing: Setter<{ from: number; to: number; } | null>;
  setWrapUp: Setter<boolean>;
  setOutcome: Setter<Outcome | null>;
  setSpotted: Setter<number>;
  setWaiting: Setter<boolean>;
  setListenKey: Setter<number>;
  setNudge: Setter<number>;
  setPasses: Setter<number[]>;
  setPriorBest: Setter<number | null>;
  setAttemptKey: Setter<number>;
  setSlowed: Setter<number>;
  setBacked: Setter<number>;
  setPassLog: Setter<PassEntry[]>;
  setSettling: Setter<boolean>;
  setLoopLocked: Setter<boolean>;
  setTempoLift: Setter<{ from: number; to: number; key: number; } | null>;
  setDecay: Setter<number>;
  setSilent: Setter<number>;
  setLearning: Setter<boolean>;
  setHeardBpm: Setter<number | null>;
  setPulse: Setter<number | null>;
  setMissSerial: Setter<number>;
}

/** `tempo`: of the first exercise. `startsAt`: now for a session that starts at once, else 0. */
export function createSessionCore(store: Store, tempo: number, startsAt: number): SessionCore {
  return {
    store,
    memorySeen: new Set<MemoryStage>(),
    memoryVisit: "",
    spotFrom: "time",
    log: [],
    recorded: { outcomes: 0, ms: 0 },
    timeStarts: 0,
    visitCfg: NO_VISIT,
    visit: startVisit(NO_VISIT, 0),
    backFrom: null,
    parking: false,
    grown: new Map<string, number>(),
    barBook: {},
    checked: false,
    unit: null,
    holds: 0,
    priorBest: null,
    startBpm: tempo,
    banked: null,
    cardPreVisit: undefined,
    visitCommitted: false,
    resumeCounted: "",
    bestPass: null,
    memoryHeard: false,
    pendingRestore: null,
    pendingRestorePaused: false,
    runBars: undefined,
    returnTo: null,
    lostInput: false,
    ownTempo: null,
    exposed: false,
    interrupted: false,
    assessment: undefined,
    assessedBpm: undefined,
    manualTempoChanged: false,
    clock: { active: 0, card: 0, heard: startsAt, event: startsAt, nudges: 0 },
    visitSnap: null,
    heard: false,
    afterTake: null,
    wrongEar: { key: "", count: 0, sounded: false },
    lastPad: "",
    beat: { index: -1, at: 0, ms: [] },
    take: null,
    scored: [],
    live: { paused: false, playing: false },
    heardStrings: new Map(),
    now: {} as SessionNow, // both are set while rendering, before anything can ask for them
    set: {} as SessionSetters,
  };
}
