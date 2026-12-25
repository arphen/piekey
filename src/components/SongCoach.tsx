import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import { useWakeLock } from "../platform/useWakeLock";
import { flushSync } from "react-dom";
import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { useOutputs } from "../audio/output";
import type { InputApi } from "../listen/useInput";
import { mod } from "../musicTheory";
import { assignNoteKeys, commandMidis, SUMMON_NOTE } from "../song/notekeys";
import type { LeadSheet } from "../tunes/musicxml";
import { type Timeline } from "../tunes/order";
import { useScoreZoom } from "../song/scoreZoom";
import { buildDeck, familiesOnly, findCard, FOCUS_FAMILIES, mixDecks, rhythmSourceId, wholeTuneCard, type Focus } from "../song/deck";
import { goalDeck, loadActiveGoal } from "../song/goals";
import { arrangementIdentity } from "../tunes/arrangement";
import { buildCurriculumCards, isCurriculumStudyId, mergeCurriculumIntoDeck, useCurriculum } from "../song/curriculum";
import { isCustomExerciseId, useCustomExercises } from "../song/customExercises";
import { useGoals } from "../song/useGoals";
import { allStores, isExcluded, loadStore, loadStores, saveMeta, today, type LoopMode } from "../song/leitner";
import { cardSeconds, LENGTH_MINUTES, LENGTHS, loadArc, planBlocks, planCurriculum, saveArc, type SessionPlan } from "../song/planner";
import { buildFreePlayInsights } from "../song/freeAnalysis";
import { carriedIn, loadCarry } from "../song/carry";
import { loadEcho, weakInterval } from "../song/echoStats";
import { loadNeck, slowFrets } from "../song/neckStats";
import { currentInputSetup } from "../audio/setup";
import { allAttempts, buildProfile } from "../song/profile";
import { latencyMeasured } from "../audio/latency";
import { useSession } from "../song/useSession";
import { clearPartialSession, loadPartialSession, resolvePartialSession, savePartialSession, type PartialSession, type SessionSnapshot } from "../song/resume";
import { loadProfile } from "../listen/calibration";
import { Calibrate } from "./Calibrate";
import { Ear } from "./Ear";
import { FreePlay } from "./FreePlay";
import { drawerToneKeys, GuitarPad, ToneTag, toneKeysFor, useNoteKeys, useSummon, useToneKeys, type PadRow } from "./GuitarPad";
import { type LabelMode } from "./Fretboard";
import { claimSpace, isSpaceKey } from "./keyboard";
import { PracticeAtmosphere } from "./PracticeAtmosphere";
import { SessionSummary } from "./SessionSummary";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { settlePracticeWrites } from "../platform/practiceWindow";
import { TunePicker } from "./TunePicker";
import { useSessionSet } from "../song/sessionSet";
import { chooseShape, keepOwnShape, useShapeBook } from "../song/shapeBook";
import { knownLine, placeOwn, variantId } from "../song/scaleShapes";
import { useHeardPass } from "../song/useHeardPass";
import { GuitarToolsRoom } from "../tools/GuitarTools";
import { LooperRoom } from "../looper/LooperRoom";
import { StudioRoom } from "../studio/StudioRoom";
import { SingRoom } from "../sing/SingRoom";
import { isTuned } from "../tools/TuneCheck";
import { PoolRoom, usePoolCalm, usePoolEmit } from "../pool/PoolRoom";
import { computeRoomIntensity, type RoomMoment, type RoomStage } from "../pool/stage";
import "../song/song.css";
import "../song/coach-flow.css";
import { Drawer, Gear } from "./coach/Drawer";
import { Ready } from "./coach/Ready";
import { Running } from "./coach/Running";
import { SCORE_LABEL_MODES, flows, pitchClassesOf, playableShapes, readScoreLabels, saveScoreLabels, type RoomTool, type ScoreLabelMode } from "./coach/shared";

// The practice session, quiet under the shell's header: one exercise at a time, hands on the guitar. The
// guitar runs it: hold a note to begin, play to move on, start over whenever. Single notes the
// exercise doesn't use are keys (hear it again, your pace, in time, next), each shown beside
// what it works; the menu note (D♯5: hold, release, hold) calls the menu. Everything else
// (settings, the card box, the plan) lives behind the gear; keys and a pedal still work.

interface SongCoachProps {
  sheet: LeadSheet;
  tl: Timeline;
  input: InputApi;
  onClose(): void;
  tunes?: { id: string; title: string }[]; // the library, to move to another tune from the guitar
  onTune?(id: string): void | Promise<void>;
  others?: { sheet: LeadSheet; tl: Timeline }[]; // the library's other tunes: their exercises can be mixed into the session
  skipSongs?: ReadonlySet<string>; // unconfirmed thin parts: kept out of learning until confirmed in Library
  skippedTunes?: { id: string; title: string }[]; // active curriculum songs currently held out by skipSongs
  onIncludeSkipped?(ids: readonly string[]): void; // mark skipped songs as confirmed playable (thinOk)
  curriculum?: boolean; // explicit curriculum launch: starts with mix on and shows the full session identity
  mixIds?: readonly string[]; // explicit guest IDs for a tree selection (solo = [], key/custom mix = [...])
  focus?: Focus; // a tutor mode: only that mode's card families
  initialCardId?: string; // an exercise chosen on the overview or a focused mode
  /** Start running `initialCardId` immediately on mount, skipping the Ready lobby. */
  autoStart?: boolean;
  /** Reopen an unfinished exercise directly (paused) after a reload or modal return. */
  autoResume?: boolean;
  /** Behind another tab: no input reaches the room, the session holds still, the pool rests. */
  parked?: boolean;
  /** Lets the host finish and save the session before it replaces the room's music. */
  handle?: MutableRefObject<RoomHandle | null>;
  /** Whether a session is under way, for the Play tab's live mark while parked. */
  onLive?(live: boolean): void;
  /** Which surface inside the room is visible, so the shell's topbar and water stay in sync. */
  onSurface?(surface: RoomSurface): void;
  /** The shell asks the room for its own instruments or free play (a new serial each time), so they never compete with it. */
  request?: RoomRequest;
  /** The last request carried out, kept outside the tune-keyed room so a tune change does not repeat it. */
  served?: MutableRefObject<number>;
}

export type RoomSurface = "practice" | "free" | "looper" | "studio" | "sing" | "tuner" | "metronome";

export interface RoomRequest {
  serial: number;
  kind: "practice" | "looper" | "studio" | "sing" | "tuner" | "metronome" | "free" | "settings";
  tuneId?: string | null;
}

export interface RoomHandle {
  /** End the session (recording what was played) and wait for practice saves. */
  leave(): Promise<void>;
}

/** The room's view of the shared input: frames stop while it is parked behind another tab. */
function useParkedInput(input: InputApi, parked: boolean): InputApi {
  const parkedRef = useRef(parked);
  parkedRef.current = parked;
  const { subscribe } = input;
  const gated = useCallback<InputApi["subscribe"]>((fn) => subscribe((frame) => { if (!parkedRef.current) fn(frame); }), [subscribe]);
  return useMemo(() => ({ ...input, subscribe: gated }), [input, gated]);
}

const IDLE_MS = 2600; // then the corner buttons and the cursor fade

const EMPTY_PLAN: SessionPlan = { ids: [], blocks: [], minutes: 0, why: "", arc: null };
const NO_TUNES: { sheet: LeadSheet; tl: Timeline }[] = [];

/** Prime sound from the opening click; a new microphone permission remains an explicit choice. Fullscreen is the player's own choice (settings). */
export function openPractice(input: InputApi) {
  ensureAudio();
  void Tone.start().catch(() => undefined);
  if (input.status === "idle" || input.status === "error") input.autoStart();
}

/** True once the mouse has been still for a while. */
function useIdle(enabled: boolean): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setIdle(false);
      return;
    }
    let id = window.setTimeout(() => setIdle(true), IDLE_MS);
    const on = () => {
      setIdle(false);
      window.clearTimeout(id);
      id = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    window.addEventListener("mousemove", on);
    window.addEventListener("mousedown", on);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("mousemove", on);
      window.removeEventListener("mousedown", on);
    };
  }, [enabled]);
  return idle;
}

/** How often each exercise of a tune has been played: decides what its reading exercises bring next. */
const seenIn = (tuneId: string) => Object.fromEntries(Object.entries(loadStore(tuneId).cards).map(([id, st]) => [id, st.seen]));

export function SongCoach(props: SongCoachProps) {
  const input = useParkedInput(props.input, Boolean(props.parked));
  const served = useRef(0);
  // The pool sits outside the keyed room so its water keeps moving when the tune changes.
  return <PracticeWindowBoundary onExit={props.onClose}><PoolRoom input={input} parked={props.parked}><SongCoachRoom key={props.sheet.id} {...props} input={input} served={served} /></PoolRoom></PracticeWindowBoundary>;
}

/** The practice room must remain inside a stable PracticeWindowBoundary while changing tunes. */
export function SongCoachRoom({ sheet, tl, input, onClose, onTune, others = NO_TUNES, skipSongs, skippedTunes, onIncludeSkipped, curriculum: curriculumLaunch = false, mixIds, focus: launchFocus = "all", initialCardId, autoStart = false, autoResume = false, parked = false, handle, onLive, onSurface, request, served: servedRef }: SongCoachProps) {
  // a curriculum room can be narrowed to "just technique" from Ready (the session scope, F)
  const [scope, setScope] = useState<"full" | "technique">("full");
  const focus: Focus = launchFocus === "all" && scope === "technique" ? "technique" : launchFocus;
  const explicitMix = mixIds !== undefined;
  const [windowP, setWindowP] = useState<number | null>(() => loadStore(sheet.id).settings.window);
  const [mix, setMix] = useState(() => (explicitMix ? mixIds.length > 0 : curriculumLaunch ? true : loadStore(sheet.id).settings.mix !== false)); // the other tunes' exercises too
  // reading exercises bring new notes whenever this changes: every day, and after every session
  const [round, setRound] = useState(() => `${today()}:${loadStore(sheet.id).sessions.length}`);
  const shapeBook = useShapeBook();
  const curriculum = useCurriculum();
  const customExercises = useCustomExercises();
  const isCurriculumHost = isCurriculumStudyId(sheet.id);
  // the curriculum is the switch for foundations; a technique-only room plays them all when none is chosen
  const foundationKey = curriculum.foundationIds.join("|");
  const foundations = useMemo(() => (focus === "technique" && !foundationKey ? undefined : foundationKey ? foundationKey.split("|") : []), [focus, foundationKey]);
  // echo calls adapt to the player's level, read again whenever the deck's new notes come round
  const echo = useMemo(() => {
    const stats = loadEcho();
    return { level: stats.level, weak: weakInterval(stats) };
  }, [round]); // eslint-disable-line react-hooks/exhaustive-deps
  // the frets the player is slow to find on each string come back more often
  const slowFretsByString = useMemo(() => {
    const stats = loadNeck();
    return Object.fromEntries([0, 1, 2, 3, 4, 5].map((string) => [string, slowFrets(stats, string)]));
  }, [round]); // eslint-disable-line react-hooks/exhaustive-deps
  const rawOwn = useMemo(() => buildDeck(sheet, tl, { window: windowP ?? undefined, round, seen: seenIn(sheet.id), rhythmFrom: rhythmSourceId(initialCardId), passageFrom: initialCardId, shapes: shapeBook, foundations, echo, slowFrets: slowFretsByString }), [sheet, tl, windowP, round, initialCardId, shapeBook, foundations, echo, slowFretsByString]);
  const goals = useGoals();
  const activeGoal = useMemo(() => (isCurriculumHost ? null : loadActiveGoal(sheet, rawOwn)), [isCurriculumHost, sheet, rawOwn, goals]);
  const own = useMemo(() => goalDeck(rawOwn, activeGoal), [rawOwn, activeGoal]);
  const arrangementFingerprint = useMemo(() => arrangementIdentity(sheet).fingerprint, [sheet]);
  const focused = useMemo(() => (focus === "all" ? own : familiesOnly(own, FOCUS_FAMILIES[focus])), [focus, own]);
  // the songs chosen for the session; a change made while a session runs applies to the next one
  const roomIds = useMemo(() => [sheet.id, ...others.map((o) => o.sheet.id)], [sheet.id, others]);
  const sessionSet = useSessionSet(roomIds);
  const setKey = sessionSet.ids.join("\u0000");
  const [mixKey, setMixKey] = useState(() => (explicitMix ? mixIds.join("\u0000") : setKey));
  const mixable = useMemo(() => {
    const chosen = new Set(mixKey ? mixKey.split("\u0000") : []);
    return others.filter((o) => chosen.has(o.sheet.id));
  }, [others, mixKey]);
  const guests = useMemo(
    () =>
      isCurriculumHost || (!explicitMix && focus !== "all")
        ? []
        : mix
          ? mixable.map((o) => {
              const built = buildDeck(o.sheet, o.tl, { window: loadStore(o.sheet.id).settings.window ?? undefined, round, seen: seenIn(o.sheet.id), shapes: shapeBook, foundations, echo });
              return { tuneId: o.sheet.id, sheet: o.sheet, deck: focus === "all" ? built : familiesOnly(built, FOCUS_FAMILIES[focus]) };
            })
          : [],
    [isCurriculumHost, explicitMix, focus, mix, mixable, round, shapeBook, foundations, echo],
  );
  const mixedDeck = useMemo(() => mixDecks(focused, guests), [focused, guests]);
  const includeCurriculum = isCurriculumHost || (!explicitMix && focus === "all" && mix);
  const curriculumCards = useMemo(
    () =>
      includeCurriculum
        ? buildCurriculumCards(curriculum, customExercises, shapeBook, isCustomExerciseId(initialCardId) ? initialCardId : undefined)
        : [],
    [includeCurriculum, curriculum, customExercises, shapeBook, initialCardId],
  );
  const deck = useMemo(
    () => (curriculumCards.length ? mergeCurriculumIntoDeck(mixedDeck, curriculumCards, isCurriculumHost) : mixedDeck),
    [mixedDeck, curriculumCards, isCurriculumHost],
  );
  const tuneIds = useMemo(() => [sheet.id, ...guests.map((g) => g.tuneId)], [sheet.id, guests]);
  const sheets = useMemo(() => new Map<string, LeadSheet>([[sheet.id, sheet], ...guests.map((g) => [g.tuneId, g.sheet] as [string, LeadSheet])]), [sheet, guests]);
  const arrangementFingerprints = useMemo(() => new Map([...sheets].map(([id, score]) => [id, arrangementIdentity(score).fingerprint])), [sheets]);
  const [direct] = useState(() => {
    if (!autoStart || !initialCardId) return null;
    const card = findCard(deck.cards, initialCardId);
    if (!card) return null;
    const soloLaunch = Boolean(card.once || card.run || card.step?.kind === "tune" || card.followedBy || card.id.startsWith("mel:passage:"));
    if (soloLaunch) {
      const ids = [card.id, ...(card.followedBy ? [card.followedBy] : [])];
      return {
        ids,
        blocks: [{ role: "focus" as const, cards: ids, minutes: 2 }],
        why: card.followedBy ? "Rhythm, then the phrase" : "",
      };
    }
    const initialStore = loadStores(tuneIds);
    const day = today();
    const profile = buildProfile(allAttempts(allStores()), day, latencyMeasured());
    const freeInsights = buildFreePlayInsights(day);
    const lengthPref = initialStore.settings.length ?? "normal";
    const planned = focus === "all"
      ? planCurriculum(deck, initialStore, day, { tuneId: sheet.id, short: lengthPref === "short", carry: carriedIn(deck, loadCarry()), profile, arc: loadArc(), goal: activeGoal, scaleIds: curriculum.scaleIds, skipSongs, freeInsights })
      : planBlocks(deck, initialStore, day, { minutes: LENGTH_MINUTES[lengthPref], tuneId: sheet.id, profile, arc: loadArc(), goal: activeGoal, freeInsights });
    const rest = planned.ids.filter((id) => id !== card.id);
    if (!rest.length) {
      for (const id of deck.intro) {
        if (id === card.id || isExcluded(initialStore.cards[id])) continue;
        const c = deck.cards.find((entry) => entry.id === id);
        if (!c || c.once) continue;
        rest.push(id);
        if (rest.length >= 3) break;
      }
    }
    const ids = [card.id, ...rest];
    const blocks: SessionPlan["blocks"] = rest.length
      ? [
          { role: "focus" as const, cards: [card.id], minutes: 2 },
          ...planned.blocks.map((b) => ({ ...b, cards: b.cards.filter((id) => id !== card.id) })).filter((b) => b.cards.length),
        ]
      : [{ role: "focus" as const, cards: [card.id], minutes: 2 }];
    return { ids, blocks, why: planned.why };
  });
  const [gapIds, setGapIds] = useState<ReadonlySet<string>>(() => new Set()); // a focus on time: these play with gaps in the band
  const [sessionBlocks, setSessionBlocks] = useState<SessionPlan["blocks"]>(() => direct?.blocks ?? []);
  const outputs = useOutputs();
  const [labels, setLabelsState] = useState<LabelMode>(() => {
    try { return localStorage.getItem("guitar-fret-labels") === "degrees" ? "degrees" : "names"; } catch { return "names"; }
  });
  const setLabels = useCallback((next: LabelMode | ((prev: LabelMode) => LabelMode)) => {
    setLabelsState((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      try { localStorage.setItem("guitar-fret-labels", value); } catch { /* ignore */ }
      return value;
    });
  }, []);
  const [scoreLabels, setScoreLabelsState] = useState<ScoreLabelMode>(readScoreLabels);
  const setScoreLabels = useCallback((mode: ScoreLabelMode) => {
    saveScoreLabels(mode);
    setScoreLabelsState(mode);
  }, []);
  const cycleScoreLabels = useCallback(() => {
    setScoreLabelsState((cur) => {
      const next = SCORE_LABEL_MODES[(SCORE_LABEL_MODES.indexOf(cur) + 1) % SCORE_LABEL_MODES.length];
      saveScoreLabels(next);
      return next;
    });
  }, []);
  const [menu, setMenu] = useState(false);
  const [free, setFree] = useState(false); // free play: nothing asked, a click that follows the player
  const [freeInstruments, setFreeInstruments] = useState(false);
  const freeEscape = useRef<(() => boolean) | null>(null); // closes what is open inside free play
  const [tuned, setTuned] = useState(isTuned);
  const [choosingTune, setChoosingTune] = useState(false);
  const [tools, setTools] = useState<RoomTool | null>(null);
  const [full, setFull] = useState(() => Boolean(document.fullscreenElement));
  const [pad, setPad] = useState<number | null>(null); // the guitar's own menu: which page is up
  const [calib, setCalib] = useState(() => !loadProfile() && input.status !== "idle" && input.status !== "error");
  const checkedSetups = useRef(new Set<string>());
  const skippedPendingSetup = useRef(false);
  const idle = useIdle(!parked && !menu && !choosingTune && !tools && !freeInstruments);
  const pausedByMenu = useRef(false);
  const pausedByChooser = useRef(false);
  const pausedByTools = useRef(false);
  const switchStopped = useRef(false);
  const themeSources = useMemo(() => [{ id: sheet.id, title: sheet.title, tl }, ...others.map((other) => ({ id: other.sheet.id, title: other.sheet.title, tl: other.tl }))], [sheet.id, sheet.title, tl, others]);
  const session = useSession(deck, tuneIds, input, { gap: gapIds, arrangementFingerprint, arrangementFingerprints, tempoBounds: activeGoal?.tempo, suspended: parked || choosingTune || Boolean(tools) || free || menu || pad !== null || calib, initialQueue: direct?.ids });
  // Decoration only: the pool hears clean passes, streaks and exercise moves; nothing comes back.
  // Tracked synchronously via ref so landing a note never triggers a second full room re-render.
  usePoolCalm(menu || calib);
  const emitPool = usePoolEmit();
  const pooled = useRef<{ outcome: unknown; pos: number | null; hits: number; run: number; serial: number; notifiedOutcome: unknown; notifiedRun: number }>({
    outcome: session.outcome,
    pos: null,
    hits: 0,
    run: 0,
    serial: 0,
    notifiedOutcome: session.outcome,
    notifiedRun: 0,
  });
  const currentHits = useMemo(
    () => (session.results ?? []).filter((r) => r === "hit").length,
    [session.results],
  );
  if (currentHits > pooled.current.hits) pooled.current.serial++;
  pooled.current.hits = currentHits;
  if (session.run > pooled.current.run) pooled.current.serial++;
  pooled.current.run = session.run;
  if (session.outcome !== pooled.current.outcome) {
    pooled.current.outcome = session.outcome;
    if (session.outcome?.result === "clean") pooled.current.serial++;
  }
  const hitSerial = pooled.current.serial;
  const lastHealHit = useRef(hitSerial);
  useEffect(() => {
    if (hitSerial > lastHealHit.current) {
      if (session.decay > 0) emitPool({ kind: "heal", strength: 0.55 });
    }
    lastHealHit.current = hitSerial;
  }, [hitSerial, session.decay, emitPool]);
  const lastMissPooled = useRef(session.missSerial);
  useEffect(() => {
    if (session.missSerial > lastMissPooled.current) {
      emitPool({ kind: "decay", strength: 0.42, tone: "miss" });
    }
    lastMissPooled.current = session.missSerial;
  }, [session.missSerial, emitPool]);
  useEffect(() => {
    if (session.run > pooled.current.notifiedRun && session.run >= 12 && session.run % 12 === 0) {
      emitPool({ kind: "bloom", strength: 0.42, at: "focus" });
    }
    pooled.current.notifiedRun = session.run;
  }, [session.run, emitPool]);
  useEffect(() => {
    if (session.outcome === pooled.current.notifiedOutcome) return;
    pooled.current.notifiedOutcome = session.outcome;
    if (session.outcome?.result === "clean") {
      emitPool({ kind: "bloom", strength: session.outcome.newBest ? 1 : 0.85, at: "focus" });
    } else if (session.outcome?.result === "fail") {
      emitPool({ kind: "decay", strength: 0.78, tone: "miss" });
    }
  }, [session.outcome, emitPool]);
  const lastLiftKey = useRef(0);
  useEffect(() => {
    if (session.tempoLift && session.tempoLift.key !== lastLiftKey.current) {
      lastLiftKey.current = session.tempoLift.key;
      emitPool({ kind: "bloom", strength: 0.55, at: "focus" });
    }
  }, [session.tempoLift, emitPool]);
  const lastPassLen = useRef(0);
  useEffect(() => {
    const passLog = session.passLog ?? [];
    const len = passLog.length;
    if (len > lastPassLen.current) {
      const latest = passLog[len - 1];
      if (latest && !latest.clean && !latest.settle) {
        emitPool({ kind: "decay", strength: latest.reason === "timing" ? 0.45 : 0.72, tone: latest.reason === "timing" ? "drift" : "miss" });
      }
    }
    lastPassLen.current = len;
  }, [session.passLog, emitPool]);
  useEffect(() => {
    if (pooled.current.pos !== null && pooled.current.pos !== session.pos) {
      emitPool({ kind: "sweep", direction: session.pos > pooled.current.pos ? 1 : -1 });
    }
    pooled.current.pos = session.pos;
  }, [session.pos, emitPool]);

  useEffect(() => {
    const on = () => setFull(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  useWakeLock(!parked);

  // the tune's name and key travel with its box, for the map across tunes
  const { setMeta } = session;
  const homeKey = deck.harmony.home.id;
  useEffect(() => setMeta({ title: sheet.title, key: homeKey }), [setMeta, sheet.title, homeKey]);
  useEffect(() => guests.forEach((g) => saveMeta(g.tuneId, { title: g.sheet.title, key: g.deck.harmony.home.id })), [guests]);

  const { store, running, finished } = session;
  const [chosenCard, setChosenCard] = useState(() => (direct ? undefined : initialCardId));
  const [partialRev, setPartialRev] = useState(0);
  const partial = useMemo<PartialSession | null>(
    () => (!running && !chosenCard ? resolvePartialSession(loadPartialSession(sheet.id, focus), deck) : null),
    [running, chosenCard, sheet.id, focus, deck, partialRev],
  );
  const persistPartial = useCallback(
    (snap: SessionSnapshot | null | undefined, clearWhenEmpty = false) => {
      if (snap) {
        savePartialSession({
          v: 1,
          tuneId: sheet.id,
          focus,
          savedAt: Date.now(),
          day: today(),
          ...snap,
          blocks: sessionBlocks,
          gapIds: [...gapIds],
        });
      } else if (clearWhenEmpty) {
        clearPartialSession(sheet.id, focus);
      }
    },
    [sheet.id, focus, sessionBlocks, gapIds],
  );
  const persistRef = useRef({ running, session, persistPartial });
  persistRef.current = { running, session, persistPartial };
  useEffect(() => {
    if (!running) return;
    const snap = session.snapshot?.();
    if (snap) persistPartial(snap);
    // Nothing left to carry on with: finished, or the last exercise has its result
    else if (finished || (session.phase === "result" && session.pos >= session.queue.length - 1)) clearPartialSession(sheet.id, focus);
  }, [running, finished, session.pos, session.queue, session.log, session.phase, session.selfGuided, session.bpm, session.bankedBpm, session.passes?.length, session.passLog?.length, session.paused, session.memoryStage, session.spot, menu, calib, tools, free, parked, sheet.id, focus, persistPartial]); // eslint-disable-line react-hooks/exhaustive-deps
  // When reopening the app/room with an exercise that was left open, restore it directly (paused)
  // so the current exercise stays open across reloads and Devices/Ear/Triads visits.
  const autoResumed = useRef(false);
  useEffect(() => {
    if (!autoResume || autoResumed.current || running || direct) return;
    const saved = resolvePartialSession(loadPartialSession(sheet.id, focus), deck);
    if (!saved) return;
    autoResumed.current = true;
    setGapIds(new Set(saved.gapIds));
    setSessionBlocks(saved.blocks);
    setChosenCard(undefined);
    session.resumeFrom?.(saved, { paused: true });
  }, [autoResume, running, direct, sheet.id, focus, deck]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onSave = () => {
      const p = persistRef.current;
      if (!p.running) return;
      const snap = p.session.snapshot?.();
      if (snap) p.persistPartial(snap);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onSave();
    };
    window.addEventListener("pagehide", onSave, true); // before the practice window lets go of this room (PracticeWindowBoundary)
    window.addEventListener("beforeunload", onSave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onSave, true);
      window.removeEventListener("beforeunload", onSave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
  const inputSetup = currentInputSetup();
  const setupKey = inputSetup ? `${inputSetup.deviceId}:${inputSetup.sampleRate}` : null;
  useEffect(() => {
    if (running || choosingTune || tools || input.status !== "listening" || input.paused || !setupKey || checkedSetups.current.has(setupKey)) return;
    checkedSetups.current.add(setupKey);
    if (skippedPendingSetup.current) {
      skippedPendingSetup.current = false;
      return;
    }
    if (!loadProfile()) setCalib(true);
  }, [running, choosingTune, tools, input.status, input.paused, setupKey]);
  // the player across every box, and the session planned from it: warm-up, focus, review, music
  const length = store.settings.length ?? "normal";
  const unavailablePassage = Boolean(chosenCard?.startsWith("mel:passage:") && !deck.cards.some((card) => card.id === chosenCard));
  // Only Ready and the settings show it: while an exercise runs, reading every tune's store after each
  // note's save would be work nobody sees.
  const planHeld = running && !finished && !menu;
  const lastPlan = useRef<SessionPlan>(EMPTY_PLAN);
  const shaped = useMemo<SessionPlan>(() => {
    if (planHeld) return lastPlan.current;
    const chosen = findCard(deck.cards, chosenCard);
    if (chosen) {
      const ids = [chosen.id, ...(chosen.followedBy ? [chosen.followedBy] : [])];
      const minutes = Math.max(1, Math.ceil(ids.length * cardSeconds(store)[chosen.family] / 60));
      return { ids, blocks: [{ role: "focus", cards: ids, minutes }], minutes, why: chosen.followedBy ? "Rhythm, then the phrase" : "Selected exercise", arc: null };
    }
    if (unavailablePassage) return { ids: [], blocks: [], minutes: 0, why: "This passage is unavailable in the current arrangement. Choose it again in Songs.", arc: null };
    const day = today();
    const profile = buildProfile(allAttempts(allStores()), day, latencyMeasured());
    const freeInsights = buildFreePlayInsights(day);
    // the whole curriculum: every selected item is played and the length follows from it
    if (focus === "all") return planCurriculum(deck, store, day, { tuneId: sheet.id, short: length === "short", carry: carriedIn(deck, loadCarry()), profile, arc: loadArc(), goal: activeGoal, scaleIds: curriculum.scaleIds, skipSongs, freeInsights });
    return planBlocks(deck, store, day, { minutes: scope === "technique" ? LENGTH_MINUTES.normal : LENGTH_MINUTES[length], tuneId: sheet.id, profile, arc: loadArc(), goal: activeGoal, freeInsights });
  }, [planHeld, chosenCard, deck, planHeld ? null : store, length, sheet.id, activeGoal, unavailablePassage, focus, scope, curriculum.scaleIds, skipSongs]); // eslint-disable-line react-hooks/exhaustive-deps -- the store only matters while the plan is on screen
  lastPlan.current = shaped;
  const plan = shaped.ids;
  const nextRound = useMemo<SessionPlan | null>(() => {
    if (!finished || (session.remaining ?? 0) > 0) return null;
    const day = today();
    const profile = buildProfile(allAttempts(allStores()), day, latencyMeasured());
    const freeInsights = buildFreePlayInsights(day);
    const playedIds = new Set((session.log ?? []).filter((o) => o.result !== "skip").map((o) => o.id));
    const lastId = session.queue?.[session.pos];
    if (lastId) playedIds.add(lastId);
    if (focus === "all") {
      const opts = { tuneId: sheet.id, short: length === "short", profile, arc: loadArc(), goal: activeGoal, scaleIds: curriculum.scaleIds, skipSongs, freeInsights };
      const fresh = planCurriculum(deck, store, day, { ...opts, avoid: playedIds });
      return fresh.ids.length ? fresh : planCurriculum(deck, store, day, opts);
    }
    const minutes = scope === "technique" ? LENGTH_MINUTES.normal : LENGTH_MINUTES[length];
    const fresh = planBlocks(deck, store, day, { minutes, tuneId: sheet.id, profile, arc: loadArc(), goal: activeGoal, exclude: playedIds, freeInsights });
    return fresh.ids.length ? fresh : planBlocks(deck, store, day, { minutes, tuneId: sheet.id, profile, arc: loadArc(), goal: activeGoal, freeInsights });
  }, [finished, session.remaining, session.log, session.queue, session.pos, focus, deck, store, length, scope, sheet.id, activeGoal, curriculum.scaleIds, skipSongs]);
  const carryOnSession = () => {
    if ((session.remaining ?? 0) > 0) return Boolean(session.resume?.());
    if (nextRound?.ids.length) {
      saveArc(nextRound.arc);
      const onTime = nextRound.arc && ["rushing", "dragging", "unsteady"].includes(nextRound.arc.cls);
      setGapIds(new Set(onTime ? nextRound.blocks.find((b) => b.role === "focus")?.cards ?? [] : []));
      setSessionBlocks(nextRound.blocks);
      return session.keepGoing(nextRound.ids);
    }
    return session.keepGoing();
  };
  // the session's scope: everything selected → short on time → just technique; a focused mode keeps its minutes
  const scoped = launchFocus === "all";
  const cycleLength = () => {
    if (live) return;
    if (!scoped) session.updateSettings({ length: LENGTHS[(LENGTHS.indexOf(length) + 1) % LENGTHS.length] });
    else if (scope === "technique") {
      setScope("full");
      session.updateSettings({ length: "normal" });
    } else if (length === "short" && !isCurriculumHost) setScope("technique");
    else session.updateSettings({ length: length === "short" ? "normal" : "short" });
  };
  const lengthLabel = !scoped ? `Length · ${LENGTH_MINUTES[length as keyof typeof LENGTH_MINUTES]} min` : scope === "technique" ? "Session · just technique" : length === "short" ? "Session · short on time" : "Session · everything selected";

  const close = () => {
    const wasRunning = running;
    const saved = session.exit();
    if (wasRunning) persistPartial(saved, true);
    setPartialRev((n) => n + 1);
    onClose();
  };
  const resumePartial = () => {
    if (calib || menu || free || choosingTune || tools || !partial) return;
    setGapIds(new Set(partial.gapIds));
    setSessionBlocks(partial.blocks);
    session.resumeFrom(partial);
    setChosenCard(undefined);
  };
  const discardPartial = () => {
    clearPartialSession(sheet.id, focus);
    setPartialRev((n) => n + 1);
  };
  const beginNow = (self = false) => {
    if (calib || menu || free || choosingTune || tools || !plan.length) return;
    clearPartialSession(sheet.id, focus);
    saveArc(shaped.arc);
    const onTime = shaped.arc && ["rushing", "dragging", "unsteady"].includes(shaped.arc.cls);
    setGapIds(new Set(onTime ? shaped.blocks.find((b) => b.role === "focus")?.cards ?? [] : []));
    setSessionBlocks(shaped.blocks);
    if (self) session.begin(plan, true);
    else session.begin(plan);
    setChosenCard(undefined);
  };
  const beginFromCard = (cardId: string) => {
    if (calib || menu || free || choosingTune || tools) return;
    clearPartialSession(sheet.id, focus);
    const rest = plan.filter((id) => id !== cardId);
    const ordered = [cardId, ...rest];
    saveArc(shaped.arc);
    const onTime = shaped.arc && ["rushing", "dragging", "unsteady"].includes(shaped.arc.cls);
    setGapIds(new Set(onTime ? shaped.blocks.find((b) => b.role === "focus")?.cards ?? [] : []));
    setSessionBlocks(rest.length ? [{ role: "focus", cards: [cardId], minutes: 2 }, ...shaped.blocks.map((b) => ({ ...b, cards: b.cards.filter((id) => id !== cardId) })).filter((b) => b.cards.length)] : [{ role: "focus", cards: [cardId], minutes: 2 }]);
    session.begin(ordered);
    setChosenCard(undefined);
  };
  const beginCard = (cardId: string) => {
    if (calib || menu || free || choosingTune || tools) return;
    clearPartialSession(sheet.id, focus);
    setGapIds(new Set());
    setSessionBlocks([{ role: "focus", cards: [cardId], minutes: 2 }]);
    session.begin([cardId]);
    setChosenCard(undefined);
  };
  const wholeCard = useMemo(() => wholeTuneCard(own), [own]);
  const hearCard = useMemo(() => own.cards.find((c) => c.once && c.step?.kind === "hear"), [own]);
  const toggleFull = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
    else document.documentElement.requestFullscreen?.().catch(() => undefined);
  };
  // the session holds still while the settings are open
  const openMenu = () => {
    if (tools) return;
    if (running && !finished && !session.paused) {
      session.togglePause();
      pausedByMenu.current = true;
    }
    setMenu(true);
  };
  /** Go on with a session held for the menu, the pad or calibration. With free play still open it stays held. */
  const releaseMenuPause = () => {
    if (free) return;
    if (pausedByMenu.current && session.paused) session.togglePause();
    pausedByMenu.current = false;
  };
  const closeMenu = () => {
    setMenu(false);
    releaseMenuPause();
  };

  // the pad: called from the guitar with the menu note, worked with the six strings
  const openPad = () => {
    if (tools) return;
    if (!session.paused) {
      session.togglePause();
      pausedByMenu.current = true;
    }
    setPad(0);
  };
  const closePad = (resume = true) => {
    setPad(null);
    if (resume && pausedByMenu.current && session.paused) session.togglePause();
    pausedByMenu.current = false;
  };
  const inExercise = running && !finished && !free;
  const live = running && !finished;
  const sessions = store.sessions.length;
  useEffect(() => {
    if (!live) setRound(`${today()}:${sessions}`);
  }, [live, sessions]);
  useEffect(() => {
    if (!live && !explicitMix) setMixKey(setKey); // a branch or a single song asked for stays what was asked for
  }, [live, setKey, explicitMix]);
  // between sessions only: the exercise in front of the player may be one of the other tunes'
  const toggleMix = () => {
    if (live || !mixable.length) return;
    session.updateSettings({ mix: !mix });
    setMix(!mix);
  };

  // free play: the session (if one is on) holds still until the player comes back
  const openFree = () => {
    if (running && !finished && !session.paused) {
      session.togglePause();
      pausedByMenu.current = true;
    }
    setPad(null);
    setMenu(false);
    setFree(true);
  };
  const closeFree = () => {
    setFree(false);
    if (pausedByMenu.current && session.paused) session.togglePause();
    pausedByMenu.current = false;
  };
  const openTunePicker = () => {
    if (!onTune) return;
    if (running && !finished && !session.paused) {
      session.togglePause();
      pausedByChooser.current = true;
    } else {
      pausedByChooser.current = pausedByMenu.current;
    }
    pausedByMenu.current = false;
    switchStopped.current = false;
    setPad(null);
    setMenu(false);
    setChoosingTune(true);
  };
  const closeTunePicker = () => {
    setChoosingTune(false);
    if (!switchStopped.current && pausedByChooser.current && session.paused) {
      if (free) pausedByMenu.current = true;
      else session.togglePause();
    }
    pausedByChooser.current = false;
  };
  const chooseTune = async (id: string) => {
    if (!onTune || id === sheet.id || !themeSources.some((source) => source.id === id)) return;
    if (!switchStopped.current) {
      if (free) flushSync(() => setFree(false)); // commit free-play's saved visit before draining practice writes
      const wasRunning = running;
      const saved = session.exit();
      if (wasRunning) persistPartial(saved, true);
      switchStopped.current = true;
      pausedByChooser.current = false;
    }
    await settlePracticeWrites();
    await onTune(id);
  };
  const openTools = (tool: RoomTool) => {
    if (choosingTune || calib) return;
    if (tools) {
      setTools(tool);
      return;
    }
    if (running && !finished && !session.paused) {
      session.togglePause();
      pausedByTools.current = true;
    } else pausedByTools.current = pausedByMenu.current;
    pausedByMenu.current = false;
    setPad(null);
    setMenu(false);
    setTools(tool);
  };
  const closeTools = () => {
    setTools(null);
    if (pausedByTools.current && session.paused) {
      if (free) pausedByMenu.current = true;
      else session.togglePause();
    }
    pausedByTools.current = false;
  };
  /** From free play straight into the exercise that matches what was being played. */
  const practise = (id: string) => {
    setFree(false);
    pausedByMenu.current = false;
    if (running && !finished) session.finish();
    clearPartialSession(sheet.id, focus);
    setGapIds(new Set()); // nothing of the session before it carries over
    setSessionBlocks([{ role: "focus", cards: [id], minutes: 2 }]);
    session.begin([id]);
  };

  const cardNow = session.card;
  const wholeTune = Boolean(cardNow?.run || cardNow?.step?.kind === "tune");
  const improvising = cardNow?.kind === "improv";
  // not while the menu note is part of what is being played
  const menuNoteInMusic = useRef(false);
  menuNoteInMusic.current = Boolean(cardNow && session.active >= 0 && [session.active, session.active - 1].some((i) => {
    const t = cardNow.tl.targets[i];
    if (!t) return false;
    if (t.chord) return [...t.chord.voicing, ...t.chord.required].some((m) => mod(m) === mod(SUMMON_NOTE));
    if (t.any) return t.any.some((pc) => mod(pc) === mod(SUMMON_NOTE));
    return cardNow.exact ? t.midi === SUMMON_NOTE : mod(t.midi) === mod(SUMMON_NOTE);
  }));
  const summonRing = useSummon(input, inExercise && pad === null && !menu && !calib && !choosingTune && !tools, openPad, menuNoteInMusic);

  // note keys: one note each, held for a moment, and the session does that
  const noteKeys = session.keys;
  // Shapes: where on the neck a scale exercise is played. Chosen from the card or the guitar menu,
  // or played: a whole pass of the scale that is not the score is offered as a shape of its own.
  const shapes = useMemo(() => (cardNow ? playableShapes(cardNow, shapeBook) : []), [cardNow, shapeBook]);
  const pickShape = (shapeId: string) => {
    if (!cardNow?.base || cardNow.spot) return;
    chooseShape(cardNow.base, shapeId);
    session.swap(cardNow.id, variantId(cardNow.base, shapeId));
  };
  const cycleShape = () => {
    if (shapes.length < 2 || !cardNow) return;
    const at = shapes.findIndex((o) => o.id === (cardNow.shape ?? ""));
    pickShape(shapes[(at + 1) % shapes.length].id);
  };
  const cardScale = cardNow?.family === "scales" ? cardNow.context[cardNow.first]?.scale ?? null : null;
  const capturing = Boolean(cardScale && cardNow?.kind === "run" && !cardNow.spot) && inExercise && pad === null && !menu && !calib && !choosingTune && !tools && !session.paused && (session.phase === "pace" || session.phase === "time");
  const keyIgnore = useMemo(() => new Set(Object.values(noteKeys).filter((m): m is number => m !== null)), [noteKeys]);
  const heardPass = useHeardPass(input, capturing, cardScale?.pcs ?? null, keyIgnore, `${session.pos}:${cardNow?.id ?? ""}`);
  const offer = useMemo(() => {
    if (!heardPass || !cardNow || !cardScale) return null;
    const lines = [cardNow.tl.targets.slice(cardNow.first, cardNow.last + 1).map((t) => t.midi), ...(shapeBook.own[cardScale.id] ?? []).map((o) => o.notes)];
    return knownLine(heardPass, lines) ? null : heardPass;
  }, [heardPass, cardNow, cardScale, shapeBook]);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const shownOffer = offer && dismissed !== offer.join(",") ? offer : null;
  const keepKey = useMemo(() => (shownOffer && cardNow ? assignNoteKeys(["keep"], [...commandMidis(cardNow), ...keyIgnore], { keep: [78, 73, 47] }).keep : null), [shownOffer, cardNow, keyIgnore]);
  const keepOffer = () => {
    if (!shownOffer || !cardNow?.base || !cardScale) return;
    const id = keepOwnShape(cardScale.id, shownOffer, placeOwn(shownOffer, cardNow.p), today());
    chooseShape(cardNow.base, id);
    session.swap(cardNow.id, variantId(cardNow.base, id));
  };
  // Guard the Result screen briefly before guitar note keys arm so a trailing note never advances by mistake.
  const [resultArmed, setResultArmed] = useState(false);
  useEffect(() => {
    if (session.phase !== "result") {
      setResultArmed(false);
      return;
    }
    const id = window.setTimeout(() => setResultArmed(true), 1500);
    return () => window.clearTimeout(id);
  }, [session.phase, session.outcome]);

  // A whole-tune run and improvisation reserve every played note for the music.
  const onResult = session.phase === "result";
  const noteKeysEnabled = inExercise && pad === null && !menu && !calib && !choosingTune && !tools && !session.paused && !wholeTune && !improvising && (!onResult || resultArmed);
  const held = useNoteKeys(
    input,
    noteKeysEnabled,
    onResult
      ? [null, null, null, noteKeys.next, null, null, null]
      : [noteKeys.hear, noteKeys.pace, noteKeys.time, noteKeys.next, keepKey, noteKeys.prev ?? null, session.actKind ? noteKeys.act ?? null : null],
    (key) => {
      if (key === 0) session.hear();
      else if (key === 1) session.go("pace");
      else if (key === 2) session.go("time");
      else if (key === 4) keepOffer();
      else if (key === 5) session.prev?.();
      else if (key === 6) session.act();
      else session.next(); // Next stays dedicated and unconditional: leaving is always one note away
    },
    false,
    onResult ? 800 : undefined,
  );

  // tone keys: the gear and the listening circle answer to a double tap of a note this card doesn't play
  const openCalib = () => {
    if (inExercise && !session.paused) {
      session.togglePause();
      pausedByMenu.current = true;
    }
    setPad(null);
    setMenu(false); // from Settings: the session stays held until the guitar has been heard
    setCalib(true);
  };
  const keyPcs = Object.values(noteKeys)
    .filter((m): m is number => m !== null)
    .map((m) => mod(m));
  const usedPcs = cardNow ? [...pitchClassesOf(cardNow), ...keyPcs] : [];
  const toneKeys = toneKeysFor(usedPcs, 2);
  // the drawer's switches: click, melody under me, spoken names. Full screen is left out because
  // browsers only grant it from a real click or key press, never from a note coming in.
  const switchTones = drawerToneKeys(usedPcs, 6, toneKeys);
  // between exercises single notes are the keys, so double taps only work the open drawer there;
  // whole tunes and improvisation reserve every note for the music, and the pad has its own notes
  const tonesLive = !calib && !free && !choosingTune && !tools && pad === null && ((inExercise && !wholeTune && !improvising) || menu);
  const tapped = useToneKeys(input, tonesLive, [...toneKeys, ...switchTones], (key) => {
    if (key === 0) (menu ? closeMenu : openMenu)();
    else if (key === 1) {
      if (!menu) openCalib();
    } else if (menu) {
      if (key === 2) session.setClick((c) => !c);
      else if (key === 3) session.updateSettings({ guide: !session.settings.guide });
      else if (key === 4) session.updateSettings({ voice: !session.settings.voice });
    }
  });
  const endCalib = () => {
    const opened = currentInputSetup();
    if (opened) checkedSetups.current.add(`${opened.deviceId}:${opened.sampleRate}`);
    else skippedPendingSetup.current = true;
    setCalib(false);
    releaseMenuPause();
  };
  /** The bar being played, by itself; in a part already taken out, back into the piece. */
  const barAlone = () => {
    const c = session.whole;
    if (!c) return;
    if (session.spot) return session.skip();
    const slot = c.tl.targets[Math.max(c.first, Math.min(c.last, session.active))]?.slot ?? c.from;
    session.spotAt(slot, slot);
  };
  const memoryPageControl = Boolean(session.memoryStage && !session.spot);
  // score size moves closer or wider: Z / X, +/- buttons, pinch on flow, or Settings
  const flowing = Boolean(cardNow && flows(cardNow));
  const hasScore = Boolean(cardNow && cardNow.family !== "ear" && (cardNow.view === "score" || cardNow.view === "fretboard"));
  const scoreZoom = useScoreZoom(session.box);
  const LOOP_MODES: LoopMode[] = ["adaptive", "turnaround", "continuous"];
  const cycleLoopMode = () => session.setLoopMode(LOOP_MODES[(LOOP_MODES.indexOf(session.loopMode) + 1) % LOOP_MODES.length]);
  const padPages: { title: string; rows: PadRow[]; fire: (() => void)[] }[] = [
    {
      title: `${session.card?.title ?? ""} · ♩ ${session.bpm}`,
      rows: [{ label: "Return to playing" }, { label: "Restart exercise" }, { label: memoryPageControl ? session.memoryStage === "page" ? "Use landmarks" : "Reveal page" : "Hear again" }, { label: "Slower", value: "−4 bpm" }, { label: "Faster", value: "+4 bpm" }, { label: "Session controls" }],
      fire: [() => closePad(), () => (session.again(), closePad()), () => {
        if (memoryPageControl) { session.toggleMemoryPage(); closePad(); }
        else { closePad(false); session.hear(); }
      }, () => session.tempo(-4), () => session.tempo(4), () => setPad(1)],
    },
    {
      title: "Session",
      rows: [
        { label: "Exercise controls" },
        { label: session.selfGuided ? "Done practising" : "Next exercise" },
        { label: "Click", value: session.click ? "on" : "off" },
        { label: "Loop", value: session.loopMode },
        !session.spot && shapes.length > 1 ? { label: "Shape", value: shapes.find((o) => o.id === (cardNow?.shape ?? ""))?.label ?? "Default" } : { label: session.spot ? "Return to the piece" : "Practise this bar" },
        { label: "Sound & setup" },
      ],
      fire: [
        () => setPad(0),
        () => (closePad(false), session.next()),
        () => session.setClick((c) => !c),
        cycleLoopMode,
        () => (!session.spot && shapes.length > 1 ? cycleShape() : (closePad(false), barAlone())),
        () => setPad(2),
      ],
    },
    {
      title: "Sound & setup",
      rows: [
        { label: "Tune & session" },
        { label: "Sound output", value: outputs.supported ? outputs.label : "system output" },
        { label: "Free play" },
        { label: "Settings" },
        { label: "Calibrate guitar" },
        { label: session.ending ? "Finishing after this pass" : "Finish after this pass" },
      ],
      fire: [
        () => setPad(3),
        outputs.cycle,
        openFree,
        () => (setPad(null), openMenu()), // the exercise is already held still by the pad
        () => (setPad(null), setCalib(true)), // stays paused until the guitar has been heard
        () => (closePad(), session.finishAfterPass()),
      ],
    },
    {
      title: "Tune & session",
      rows: [{ label: "Sound & setup" }, { label: onTune ? "Choose tune" : "" }, { label: session.pos > 0 ? "Previous exercise" : "Session controls" }, { label: "Tuner" }, { label: "Metronome" }, flowing ? { label: "Score", value: scoreZoom.name } : !session.spot && cardNow && !cardNow.once ? { label: "Accept & exclude" } : { label: "Return to playing" }],
      fire: [() => setPad(2), openTunePicker, () => (session.pos > 0 ? (closePad(false), session.prev?.()) : setPad(1)), () => openTools("tuner"), () => openTools("metronome"), () => (flowing ? scoreZoom.cycle() : !session.spot && cardNow && !cardNow.once ? (closePad(false), session.accept?.()) : closePad())],
    },
  ];

  // keys: all optional. Space pauses, arrows (or a page-turner pedal) skip and go again, −/+ tempo, S settings
  const act = { session, menu, pad, calib, free, freeInstruments, choosingTune, tools, endCalib, close, beginNow, resumePartial, carryOnSession, partial, persistPartial, openMenu, closeMenu, openPad, closePad, openFree, closeFree, openTools, closeTools, inExercise, barAlone, flowing, hasScore, scoreZoom, cycleScoreLabels, parked, running, finished };
  const actRef = useRef(act);
  actRef.current = act;

  // Parked behind another tab: the room's own instruments close (they make sound), a running
  // session holds still, and only the pause parking took is released on return. Pauses owned by
  // the instruments pass to parking, so coming back resumes exactly what was playing.
  const pausedByPark = useRef(false);
  useEffect(() => {
    const a = actRef.current;
    if (parked) {
      if (a.tools) {
        if (pausedByTools.current) pausedByPark.current = true;
        pausedByTools.current = false;
        setTools(null);
      }
      if (a.free) {
        if (pausedByMenu.current) pausedByPark.current = true;
        pausedByMenu.current = false;
        setFree(false);
      }
      if (a.running && !a.finished && !a.session.paused) {
        a.session.togglePause();
        pausedByPark.current = true;
      }
    } else if (pausedByPark.current) {
      pausedByPark.current = false;
      if (a.session.paused) a.session.togglePause();
    }
  }, [parked]);
  useEffect(() => { onLive?.(live); }, [live, onLive]);
  const surface: RoomSurface = tools ?? (free ? "free" : "practice");
  useEffect(() => { onSurface?.(surface); }, [surface, onSurface]);
  // a request from the shell, carried out once the room is in view
  const ownServed = useRef(0);
  const served = servedRef ?? ownServed;
  useEffect(() => {
    if (!request || parked || served.current === request.serial) return;
    served.current = request.serial;
    const a = actRef.current;
    if (request.kind === "settings") {
      if (a.tools) { a.closeTools(); window.setTimeout(() => { if (!actRef.current.menu) actRef.current.openMenu(); }, 0); }
      else if (!a.menu) a.openMenu();
    } else if (request.kind === "practice") {
      if (a.tools) a.closeTools();
      if (a.free) a.closeFree();
    } else if (request.kind === "free") {
      if (a.tools) {
        setTools(null);
        if (pausedByTools.current) pausedByMenu.current = true;
        pausedByTools.current = false;
      }
      if (!a.free) a.openFree();
    } else {
      if (a.free) setFree(false);
      if (a.tools !== request.kind) a.openTools(request.kind);
    }
  }, [request, parked, served]);
  useEffect(() => () => onLive?.(false), [onLive]);
  useEffect(() => {
    if (!handle) return;
    handle.current = {
      async leave() {
        const a = actRef.current;
        if (a.free) flushSync(() => setFree(false)); // commit free-play's saved visit before draining practice writes
        const saved = a.session.exit();
        if (a.running) a.persistPartial(saved, true);
        await settlePracticeWrites();
      },
    };
    return () => { handle.current = null; };
  }, [handle]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const a = actRef.current;
      if (a.parked) return;
      const s = a.session;
      const el = e.target as HTMLElement | null;
      const k = e.key;
      if (a.choosingTune || a.tools || a.freeInstruments) return;
      if (a.calib) {
        if (k === "Escape") { e.preventDefault(); a.endCalib(); }
        return;
      }
      if (a.free) {
        if (k === "Escape") { e.preventDefault(); if (!freeEscape.current?.()) a.closeFree(); }
        return;
      }
      // Space owns pause/resume (and Ready/Result/Summary carry-on) outside overlays and text fields,
      // even when a button, range slider, select or fretboard cell still holds focus.
      if (a.pad === null && !a.menu && isSpaceKey(e)) {
        if (!claimSpace(e)) return;
        if (!s.running) {
          if (a.partial) a.resumePartial();
          else a.beginNow();
        } else if (s.finished) {
          a.carryOnSession();
        } else if (s.phase === "result") {
          s.next();
        } else {
          s.togglePause();
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (el && ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName)) return;
      if (el?.tagName === "BUTTON" && k === "Enter") return;
      if (k === "Escape") {
        if (a.pad !== null) a.closePad();
        else if (a.menu) a.closeMenu();
        else if (!document.fullscreenElement) a.close();
        else return;
      } else if (k === "m" && !a.menu && a.inExercise) {
        if (a.pad !== null) a.closePad();
        else a.openPad();
      } else if (a.pad !== null) return;
      else if (k === "s" || k === ",") {
        if (a.menu) a.closeMenu();
        else a.openMenu();
      } else if (a.menu) return;
      else if (k === "f") a.openFree();
      else if (!s.running) {
        if (k === "Enter") {
          if (a.partial) a.resumePartial();
          else a.beginNow();
        } else return;
      } else if (s.finished) {
        if (k === "Enter") {
          a.carryOnSession();
        } else return;
      } else if (s.phase === "result" && k === "Enter") s.next();
      else if (k === "ArrowRight" || k === "PageDown") s.skip();
      else if (k === "ArrowLeft" || k === "PageUp") s.again();
      else if (k === "h") s.hear();
      else if (k === "b") a.barAlone();
      else if (k === "p") s.prev?.();
      else if (k === "n") s.next();
      else if (k === "-" || k === "_") s.tempo(-4);
      else if (k === "+" || k === "=") s.tempo(4);
      else if (k === "c") s.setClick((c) => !c);
      else if (k === "g") s.updateSettings({ guide: !s.settings.guide });
      else if (k === "l") {
        if (s.card?.view === "score") a.cycleScoreLabels();
        else setLabels((l) => (l === "names" ? "degrees" : "names"));
      }
      else if ((k === "z" || k === "x") && a.hasScore) a.scoreZoom.step(k === "z" ? 1 : -1);
      else return;
      e.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const fam = session.card?.family;
  const between = !menu && !calib && !choosingTune && !tools; // the screens between exercises listen for their own keys

  // One-way decorative visual stage, intensity, and medium-gesture moments for AbyssalWater & PoolHost.
  const roomStage: RoomStage =
    !inExercise || session.phase === "intro" || session.phase === "listen"
      ? "idle"
      : session.pushing
        ? "push"
        : session.freeRide || session.wrapUp
          ? "cleared"
          : session.settling || session.phase === "pace"
            ? "settling"
            : session.slowed || session.backed || session.decay >= 0.35
              ? "struggling"
              : "climbing";
  const roomIntensity = inExercise
    ? computeRoomIntensity({ bpm: session.bpm, bestBpm: session.priorBest, targetBpm: session.target, flow: session.flow, stage: roomStage })
    : 0;
  const momentRef = useRef<{ serial: number; freeRide: boolean; pushing: boolean; passLen: number; cardKey: string | null; current: RoomMoment | null }>({
    serial: 0, freeRide: false, pushing: false, passLen: 0, cardKey: null, current: null,
  });
  const passLog = session.passLog ?? [];
  const cardKey = session.card ? `${session.card.tuneId}:${session.card.id}` : null;
  if (momentRef.current.cardKey !== cardKey) {
    momentRef.current = { serial: momentRef.current.serial, freeRide: Boolean(session.freeRide), pushing: Boolean(session.pushing), passLen: passLog.length, cardKey, current: null };
  } else {
    if (Boolean(session.pushing) !== momentRef.current.pushing) {
      // the push gets its own burst, the return a clear, calm look: "now it feels easy"
      momentRef.current.serial++;
      momentRef.current.current = { kind: session.pushing ? "push-start" : "push-return", serial: momentRef.current.serial };
    } else if (session.freeRide && !momentRef.current.freeRide) {
      momentRef.current.serial++;
      momentRef.current.current = { kind: "cleared", serial: momentRef.current.serial };
    } else if (passLog.length > momentRef.current.passLen) {
      const latest = passLog[passLog.length - 1];
      if (latest?.clean) {
        momentRef.current.serial++;
        const isBest = session.priorBest !== null && session.priorBest !== undefined && latest.bpm !== undefined && latest.bpm > session.priorBest;
        momentRef.current.current = { kind: isBest ? "new-best" : "clean-pass", serial: momentRef.current.serial };
      }
    }
    momentRef.current.freeRide = Boolean(session.freeRide);
    momentRef.current.pushing = Boolean(session.pushing);
    momentRef.current.passLen = passLog.length;
  }

  return (
    <div
      className={`ss ${idle ? "is-idle" : ""} ${fam ? `fam-${fam}` : ""} ${pad !== null && inExercise ? "has-pad" : ""} ${inExercise ? "is-exercise" : ""} ${parked ? "is-parked" : ""}`}
      style={{ "--flow": inExercise ? session.flow : 0.5 } as CSSProperties}
      role="dialog"
      aria-label="practice session"
    >
      {!parked && !free && !choosingTune && !tools ? (
        <PracticeAtmosphere
          input={input}
          warmth={Math.min(1, session.elapsed() / 45000)}
          flow={inExercise ? session.flow : 0}
          decay={inExercise ? session.decay : 0}
          missSerial={inExercise ? session.missSerial : 0}
          hitSerial={hitSerial}
          playing={inExercise && (session.phase === "pace" || session.phase === "time") && !session.paused && !session.away && !session.listeningOff && pad === null && !menu && !calib}
          beat={inExercise && !session.paused && pad === null && !menu && !calib ? session.beat : undefined}
          bpm={session.bpm}
          stage={roomStage}
          intensity={roomIntensity}
          moment={momentRef.current.current}
        />
      ) : null}
      <div style={{ display: choosingTune || tools ? "none" : "contents" }} aria-hidden={choosingTune || Boolean(tools) || undefined}>
      {free ? (
        <FreePlay input={input} deck={deck} onClose={closeFree} onPractise={practise} active={!choosingTune && !tools && !calib} onChooseTune={onTune ? openTunePicker : undefined} onToolsChange={setFreeInstruments} escape={freeEscape} />
      ) : !running ? (
        <Ready
          deck={deck}
          session={session}
          sheet={sheet}
          input={input}
          plan={plan}
          shaped={shaped}
          length={lengthLabel}
          onLength={cycleLength}
          partial={partial}
          onResume={resumePartial}
          onDiscardPartial={discardPartial}
          onBegin={() => beginNow()}
          onSelfBegin={() => beginNow(true)}
          onStartFromCard={beginFromCard}
          onStartCard={beginCard}
          wholeCardId={wholeCard?.id}
          hearCardId={hearCard?.id}
          windowP={windowP}
          onWindow={(p) => (setWindowP(p), session.updateSettings({ window: p }))}
          onFree={openFree}
          onSettings={openMenu}
          onChooseTune={onTune ? openTunePicker : undefined}
          onTools={openTools}
          keysOn={between}
          tuned={tuned}
          onTuned={() => setTuned(true)}
          onRetune={() => setTuned(false)}
          curriculum={curriculumLaunch}
          activeSongs={isCurriculumHost ? [] : [{ id: sheet.id, title: sheet.title, key: sheet.keySignature }, ...guests.map((g) => ({ id: g.tuneId, title: g.sheet.title, key: g.sheet.keySignature }))]}
          skippedTunes={skippedTunes}
          onIncludeSkipped={onIncludeSkipped}
          guests={mixable.map((o) => o.sheet.title)}
          mix={mix}
          focus={focus}
          unavailablePassage={unavailablePassage}
          onMix={toggleMix}
        />
      ) : finished ? (
        <SessionSummary
          deck={deck}
          session={session}
          input={input}
          title={sheet.title}
          onChooseTune={onTune ? openTunePicker : undefined}
          onFree={openFree}
          onSettings={openMenu}
          enabled={between}
          ear={<Ear input={input} size="small" />}
          nextPlan={nextRound}
          onCarryOn={carryOnSession}
        />
      ) : (
        <Running
          deck={deck}
          session={session}
          sheet={sheets.get(session.card?.tuneId ?? "") ?? sheet}
          input={input}
          labels={labels}
          scoreLabels={scoreLabels}
          onCycleScoreLabels={cycleScoreLabels}
          ring={summonRing}
          earTag={<ToneTag pc={tonesLive && !menu ? toneKeys[1] : null} lit={tapped === 1} />}
          held={held}
          blocks={sessionBlocks}
          onGuitarMenu={openPad}
          onTools={openTools}
          shapes={shapes}
          onShape={pickShape}
          offer={shownOffer}
          keepKey={keepKey}
          onKeep={keepOffer}
          onDismiss={() => shownOffer && setDismissed(shownOffer.join(","))}
        />
      )}
      {!freeInstruments ? <div className="ss-chrome">
        <button type="button" className="ss-icon" onClick={openMenu} aria-label="settings" title="Settings (S)">
          <Gear />
          <ToneTag pc={tonesLive ? toneKeys[0] : null} lit={tapped === 0} />
        </button>
      </div> : null}
      {pad !== null && inExercise ? <GuitarPad input={input} title={padPages[pad].title} rows={padPages[pad].rows} onFire={(i) => padPages[pad].fire[i]()} /> : null}
      {calib ? <Calibrate input={input} onDone={endCalib} /> : null}
      {menu ? (
        <Drawer
          deck={deck}
          session={session}
          input={input}
          outputs={outputs}
          plan={plan}
          windowP={windowP}
          onWindow={(p) => (setWindowP(p), session.updateSettings({ window: p }))}
          labels={labels}
          onLabels={setLabels}
          scoreLabels={scoreLabels}
          onScoreLabels={setScoreLabels}
          full={full}
          onFull={toggleFull}
          tones={switchTones}
          tapped={tapped}
          onClose={closeMenu}
          onCalibrate={openCalib}
          mix={mixable.length ? mix : null}
          onMix={toggleMix}
        />
      ) : null}
      </div>
      {choosingTune ? <TunePicker input={input} sources={themeSources} currentTuneId={sheet.id} session={sessionSet} onCancel={closeTunePicker} onChoose={chooseTune} /> : null}
      {tools === "looper" ? (
        <LooperRoom input={input} initialBpm={session.bpm} onClose={closeTools} />
      ) : tools === "studio" ? (
        <StudioRoom input={input} initialBpm={session.bpm} onClose={closeTools} />
      ) : tools === "sing" ? (
        <SingRoom input={input} initialTuneId={request?.kind === "sing" && request.tuneId ? request.tuneId : sheet.id} onClose={closeTools} />
      ) : tools ? (
        <GuitarToolsRoom input={input} initialTool={tools} initialBpm={session.bpm} onToolChange={setTools} onClose={closeTools} />
      ) : null}
    </div>
  );
}
