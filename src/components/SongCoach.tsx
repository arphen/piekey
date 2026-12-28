// The practice session, quiet under the shell's header: one exercise at a time, hands on the guitar. The
// guitar runs it: hold a note to begin, play to move on, start over whenever. Single notes the
// exercise doesn't use are keys (hear it again, your pace, in time, next), each shown beside
// what it works; the menu note (D♯5: hold, release, hold) calls the menu. Everything else
// (settings, the card box, the plan) lives behind the gear; keys and a pedal still work.
//
// This file puts the room together. Its parts are in coach/: which exercises there are (useRoomDeck), what a
// session consists of (roomPlan, useRoomPlan), what can lie over an exercise and hold it still (useRoomPanels),
// the guitar and the keyboard as controls (useGuitarKeys, padPages, useRoomKeys), and the screens themselves.

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { useOutputs } from "../audio/output";
import { loadProfile } from "../listen/calibration";
import type { InputApi } from "../listen/useInput";
import { LooperRoom } from "../looper/LooperRoom";
import { settlePracticeWrites } from "../platform/practiceWindow";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { useWakeLock } from "../platform/useWakeLock";
import { PoolRoom, usePoolCalm } from "../pool/PoolRoom";
import { SingRoom } from "../sing/SingRoom";
import { wholeTuneCard, type Focus } from "../song/deck";
import { saveMeta, type LoopMode } from "../song/leitner";
import { saveArc } from "../song/planner";
import { loadPartialSession, resolvePartialSession } from "../song/resume";
import { useScoreZoom } from "../song/scoreZoom";
import { useSession } from "../song/useSession";
import { StudioRoom } from "../studio/StudioRoom";
import { GuitarToolsRoom } from "../tools/GuitarTools";
import { isTuned } from "../tools/TuneCheck";
import { Calibrate } from "./Calibrate";
import { Drawer, Gear } from "./coach/Drawer";
import { firePad, padPage } from "./coach/padPages";
import { Ready } from "./coach/Ready";
import { gapsIn, oneExercise, planDirect, startWith } from "./coach/roomPlan";
import { Running } from "./coach/Running";
import { type RoomTool } from "./coach/shared";
import { useCalibrationCheck } from "./coach/useCalibrationCheck";
import { useFullscreen } from "./coach/useFullscreen";
import { useGuitarKeys } from "./coach/useGuitarKeys";
import { useIdle } from "./coach/useIdle";
import { usePoolEvents } from "./coach/usePoolEvents";
import { useDeckRenewal, useRoomDeck, type RoomTune } from "./coach/useRoomDeck";
import { useRoomKeys } from "./coach/useRoomKeys";
import { useRoomLabels } from "./coach/useRoomLabels";
import { useHeldSession, useRoomPanels } from "./coach/useRoomPanels";
import { useRoomPlan, type RoomScope } from "./coach/useRoomPlan";
import { useRoomStage } from "./coach/useRoomStage";
import { useSavedSession, type RoomCourse } from "./coach/useSavedSession";
import { useShapes } from "./coach/useShapes";
import { useShellLink, type ShellLinkProps } from "./coach/useShellLink";
import { Ear } from "./Ear";
import { FreePlay } from "./FreePlay";
import { GuitarPad, ToneTag } from "./GuitarPad";
import { PracticeAtmosphere } from "./PracticeAtmosphere";
import { SessionSummary } from "./SessionSummary";
import { TunePicker } from "./TunePicker";
import "../song/song.css";
import "../song/coach-flow.css";

export type { RoomHandle, RoomRequest, RoomSurface } from "./coach/useShellLink";

interface SongCoachProps extends RoomTune, ShellLinkProps {
  input: InputApi;
  onClose(): void;
  tunes?: { id: string; title: string }[]; // the library, to move to another tune from the guitar
  onTune?(id: string): void | Promise<void>;
  others?: RoomTune[]; // the library's other tunes: their exercises can be mixed into the session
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
}

const NO_TUNES: RoomTune[] = [];
const LOOP_MODES: LoopMode[] = ["adaptive", "turnaround", "continuous"];

/** The room's view of the shared input: frames stop while it is parked behind another tab. */
function useParkedInput(input: InputApi, parked: boolean): InputApi {
  const parkedRef = useRef(parked);
  parkedRef.current = parked;
  const { subscribe } = input;
  const gated = useCallback<InputApi["subscribe"]>((fn) => subscribe((frame) => { if (!parkedRef.current) fn(frame); }), [subscribe]);
  return useMemo(() => ({ ...input, subscribe: gated }), [input, gated]);
}

export function SongCoach(props: SongCoachProps) {
  const input = useParkedInput(props.input, Boolean(props.parked));
  const served = useRef(0);
  // The pool sits outside the keyed room so its water keeps moving when the tune changes.
  return <PracticeWindowBoundary onExit={props.onClose}><PoolRoom input={input} parked={props.parked}><SongCoachRoom key={props.sheet.id} {...props} input={input} served={served} /></PoolRoom></PracticeWindowBoundary>;
}

/** The practice room must remain inside a stable PracticeWindowBoundary while changing tunes. */
export function SongCoachRoom({ sheet, tl, input, onClose, onTune, others = NO_TUNES, skipSongs, skippedTunes, onIncludeSkipped, curriculum: curriculumLaunch = false, mixIds, focus: launchFocus = "all", initialCardId, autoStart = false, autoResume = false, parked = false, ...shell }: SongCoachProps) {
  // a curriculum room can be narrowed to "just technique" from Ready (the session scope, F)
  const [scope, setScope] = useState<RoomScope>("full");
  const focus: Focus = launchFocus === "all" && scope === "technique" ? "technique" : launchFocus;
  const room = useRoomDeck({ sheet, tl, others, mixIds, curriculumLaunch, focus, initialCardId });
  const { deck, own, goal, guests, mixable, mix, windowP } = room;
  const ownServed = useRef(0);
  const served = shell.served ?? ownServed;
  const pendingCover = Boolean(shell.request && !parked && served.current !== shell.request.serial && shell.request.kind !== "practice");
  const panels = useRoomPanels({ parked, pendingCover, calibrate: !loadProfile() && input.status !== "idle" && input.status !== "error" });
  const { menu, pad, calib, free, choosingTune, tool } = panels;

  const [direct] = useState(() => (autoStart ? planDirect({ deck, tuneId: sheet.id, focus, techniqueOnly: false, goal, scaleIds: room.scaleIds, skipSongs }, initialCardId, room.tuneIds) : null));
  const [course, setCourse] = useState<RoomCourse>(() => ({ blocks: direct?.blocks ?? [], gapIds: new Set() }));
  const session = useSession(deck, room.tuneIds, input, { gap: course.gapIds, arrangementFingerprint: room.fingerprints.get(sheet.id), arrangementFingerprints: room.fingerprints, tempoBounds: goal?.tempo, suspended: panels.suspended, initialQueue: direct?.ids });
  useHeldSession(session, panels);
  const { running, finished } = session;
  const live = running && !finished;
  const inExercise = live && !free;
  useDeckRenewal(room, live, session.store.sessions.length);

  const [chosenCard, setChosenCard] = useState(() => (direct ? undefined : initialCardId));
  const { plan, next, unavailable, cycleLength, lengthLabel } = useRoomPlan({ session, room, tuneId: sheet.id, focus, scope, setScope, focusedLaunch: launchFocus !== "all", chosenCard, visible: !live || menu, skipSongs });
  const saved = useSavedSession({ session, deck, tuneId: sheet.id, focus, course, chosen: Boolean(chosenCard), panels: [menu, calib, tool, free, parked, panels.suspended].join() });

  // ---------- starting ----------

  const begin = (ids: string[], next: RoomCourse, self = false) => {
    saved.forget();
    setCourse(next);
    if (self) session.begin(ids, true);
    else session.begin(ids);
    setChosenCard(undefined);
  };
  const beginPlan = (self = false) => {
    if (panels.covered || !plan.ids.length) return;
    saveArc(plan.arc);
    begin(plan.ids, { blocks: plan.blocks, gapIds: gapsIn(plan) }, self);
  };
  /** The planned session, with this exercise first. */
  const beginFrom = (id: string) => {
    if (panels.covered) return;
    saveArc(plan.arc);
    begin([id, ...plan.ids.filter((other) => other !== id)], { blocks: startWith(id, plan.blocks), gapIds: gapsIn(plan) });
  };
  const beginOnly = (id: string) => begin([id], { blocks: oneExercise([id]), gapIds: new Set() });
  /** From free play straight into the exercise that matches what was being played. */
  const practise = (id: string) => {
    panels.closeFree();
    if (live) session.finish();
    beginOnly(id);
  };
  const resume = (partial: NonNullable<typeof saved.partial>, options?: { paused: boolean }) => {
    setCourse({ blocks: partial.blocks, gapIds: new Set(partial.gapIds) });
    session.resumeFrom(partial, options);
    setChosenCard(undefined);
  };
  const resumeSaved = () => {
    if (saved.partial && !panels.covered) resume(saved.partial);
  };
  const carryOn = () => {
    if ((session.remaining ?? 0) > 0) return Boolean(session.resume?.());
    if (!next?.ids.length) return session.keepGoing();
    saveArc(next.arc);
    setCourse({ blocks: next.blocks, gapIds: gapsIn(next) });
    return session.keepGoing(next.ids);
  };
  // An exercise that was left open is there again after a reload or a visit to Devices, Ear or Triads: paused.
  const autoResumed = useRef(false);
  useEffect(() => {
    if (!autoResume || autoResumed.current || running || direct) return;
    const left = resolvePartialSession(loadPartialSession(sheet.id, focus), deck);
    if (!left) return;
    autoResumed.current = true;
    resume(left, { paused: true });
  }, [autoResume, running, direct, sheet.id, focus, deck]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- leaving, and changing the tune ----------

  const leaveSession = () => {
    saved.leave(); // first, so that closing free play does not wake the session it held
    if (free) flushSync(panels.closeFree); // commit free-play's saved visit before draining practice writes
  };
  const leave = async () => {
    leaveSession();
    await settlePracticeWrites();
  };
  const close = () => {
    saved.leave();
    onClose();
  };
  const tuneSources = useMemo(() => [{ sheet, tl }, ...others].map((tune) => ({ id: tune.sheet.id, title: tune.sheet.title, tl: tune.tl })), [sheet, tl, others]);
  const left = useRef(false); // a tune that would not open can be tried again: the session has ended by then
  const openChooser = onTune ? () => {
    left.current = false;
    panels.openChooser();
  } : undefined;
  const chooseTune = async (id: string) => {
    if (!onTune || id === sheet.id || !tuneSources.some((source) => source.id === id)) return;
    if (!left.current) leaveSession();
    left.current = true;
    await settlePracticeWrites();
    await onTune(id);
  };
  const openTool = (next: RoomTool) => {
    if (!choosingTune && !calib) panels.openTool(next);
  };
  useShellLink({ ...shell, served, parked, live, panels, leave });

  // ---------- playing ----------

  // the tune's name and key travel with its box, for the map across tunes
  const { setMeta } = session;
  const homeKey = deck.harmony.home.id;
  useEffect(() => setMeta({ title: sheet.title, key: homeKey }), [setMeta, sheet.title, homeKey]);
  useEffect(() => guests.forEach((g) => saveMeta(g.tuneId, { title: g.sheet.title, key: g.deck.harmony.home.id })), [guests]);

  /** The bar being played, by itself; in a part already taken out, back into the piece. */
  const barAlone = () => {
    const card = session.whole;
    if (!card) return;
    if (session.spot) return session.skip();
    const slot = card.tl.targets[Math.max(card.first, Math.min(card.last, session.active))]?.slot ?? card.from;
    session.spotAt(slot, slot);
  };
  const cycleLoopMode = () => session.setLoopMode(LOOP_MODES[(LOOP_MODES.indexOf(session.loopMode) + 1) % LOOP_MODES.length]);
  const changeWindow = (p: number | null) => {
    room.setWindowP(p);
    session.updateSettings({ window: p });
  };
  // between sessions only: the exercise in front of the player may be one of the other tunes'
  const toggleMix = () => {
    if (live || !mixable.length) return;
    session.updateSettings({ mix: !mix });
    room.setMix(!mix);
  };

  const { card } = session;
  const outputs = useOutputs();
  const labels = useRoomLabels();
  const zoom = useScoreZoom(session.box); // Z / X, the +/− buttons, a pinch on the flowing score, or Settings
  const hasScore = Boolean(card && card.family !== "ear" && (card.view === "score" || card.view === "fretboard"));
  const endCheck = useCalibrationCheck(input, !running && !choosingTune && !tool, panels.askCalib);
  const endCalib = () => {
    endCheck();
    panels.closeCalib();
  };
  const shapes = useShapes(input, session, room.shapeBook, inExercise && !panels.covered);
  const guitar = useGuitarKeys({ input, session, panels, shapes, inExercise });
  const page = pad !== null && inExercise ? padPage(pad, { session, panels, shapes, outputs, zoom, cycleLoopMode, barAlone, openTool, chooseTune: openChooser }) : null;

  const [freeInstruments, setFreeInstruments] = useState(false);
  const freeEscape = useRef<(() => boolean) | null>(null); // closes what is open inside free play
  useRoomKeys({
    session, panels, parked, freeInstruments, inExercise, close, endCalib, barAlone, carryOn,
    escapeFree: () => freeEscape.current?.() ?? false,
    zoom: hasScore ? zoom : null,
    start: () => (saved.partial ? resumeSaved() : beginPlan()),
    cycleScoreLabels: labels.cycleScoreLabels,
    toggleLabels: labels.toggleLabels,
  });

  // ---------- the look of it ----------

  const [tuned, setTuned] = useState(isTuned);
  const fullscreen = useFullscreen();
  const idle = useIdle(!parked && !menu && !choosingTune && !tool && !freeInstruments);
  useWakeLock(!parked);
  usePoolCalm(menu || calib);
  const hitSerial = usePoolEvents(session);
  const { stage, intensity, moment } = useRoomStage(session, inExercise);
  const moving = inExercise && !session.paused && !panels.covered;
  const onlyTools = choosingTune || tool !== null; // they take the whole room; what is under them stays mounted
  const activeSongs = room.isCurriculumHost ? [] : [{ id: sheet.id, title: sheet.title, key: sheet.keySignature }, ...guests.map((g) => ({ id: g.tuneId, title: g.sheet.title, key: g.sheet.keySignature }))];

  return (
    <div
      className={`ss ${idle ? "is-idle" : ""} ${card ? `fam-${card.family}` : ""} ${page ? "has-pad" : ""} ${inExercise ? "is-exercise" : ""} ${parked ? "is-parked" : ""}`}
      style={{ "--flow": inExercise ? session.flow : 0.5 } as CSSProperties}
      role="dialog"
      aria-label="practice session"
    >
      {!parked && !free && !onlyTools ? (
        <PracticeAtmosphere
          input={input}
          warmth={Math.min(1, session.elapsed() / 45000)}
          flow={inExercise ? session.flow : 0}
          decay={inExercise ? session.decay : 0}
          missSerial={inExercise ? session.missSerial : 0}
          hitSerial={hitSerial}
          playing={moving && (session.phase === "pace" || session.phase === "time") && !session.away && !session.listeningOff}
          beat={moving ? session.beat : undefined}
          bpm={session.bpm}
          stage={stage}
          intensity={intensity}
          moment={moment}
        />
      ) : null}
      <div style={{ display: onlyTools ? "none" : "contents" }} aria-hidden={onlyTools || undefined}>
        {free ? (
          <FreePlay input={input} deck={deck} onClose={panels.closeFree} onPractise={practise} active={!onlyTools && !calib} onChooseTune={openChooser} onToolsChange={setFreeInstruments} escape={freeEscape} />
        ) : !running ? (
          <Ready
            deck={deck}
            session={session}
            sheet={sheet}
            input={input}
            plan={plan.ids}
            shaped={plan}
            length={lengthLabel}
            onLength={cycleLength}
            partial={saved.partial}
            onResume={resumeSaved}
            onDiscardPartial={saved.forget}
            onBegin={() => beginPlan()}
            onSelfBegin={() => beginPlan(true)}
            onStartFromCard={beginFrom}
            onStartCard={(id) => { if (!panels.covered) beginOnly(id); }}
            wholeCardId={wholeTuneCard(own)?.id}
            hearCardId={own.cards.find((c) => c.once && c.step?.kind === "hear")?.id}
            windowP={windowP}
            onWindow={changeWindow}
            onFree={panels.openFree}
            onSettings={panels.openMenu}
            onChooseTune={openChooser}
            onTools={openTool}
            keysOn={!panels.busy}
            tuned={tuned}
            onTuned={() => setTuned(true)}
            onRetune={() => setTuned(false)}
            curriculum={curriculumLaunch}
            activeSongs={activeSongs}
            skippedTunes={skippedTunes}
            onIncludeSkipped={onIncludeSkipped}
            guests={mixable.map((o) => o.sheet.title)}
            mix={mix}
            focus={focus}
            unavailablePassage={unavailable}
            onMix={toggleMix}
          />
        ) : finished ? (
          <SessionSummary
            deck={deck}
            session={session}
            input={input}
            title={sheet.title}
            onChooseTune={openChooser}
            onFree={panels.openFree}
            onSettings={panels.openMenu}
            enabled={!panels.busy}
            ear={<Ear input={input} size="small" />}
            nextPlan={next}
            onCarryOn={carryOn}
          />
        ) : (
          <Running
            deck={deck}
            session={session}
            sheet={room.sheets.get(card?.tuneId ?? "") ?? sheet}
            input={input}
            labels={labels.labels}
            scoreLabels={labels.scoreLabels}
            onCycleScoreLabels={labels.cycleScoreLabels}
            ring={guitar.ring}
            earTag={<ToneTag pc={guitar.earTone} lit={guitar.tapped === 1} />}
            held={guitar.held}
            blocks={course.blocks}
            onGuitarMenu={panels.openPad}
            onTools={openTool}
            shapes={shapes.shapes}
            onShape={shapes.pick}
            offer={shapes.offer}
            keepKey={shapes.keepKey}
            onKeep={shapes.keep}
            onDismiss={shapes.dismiss}
          />
        )}
        {!freeInstruments ? <div className="ss-chrome">
          <button type="button" className="ss-icon" onClick={panels.openMenu} aria-label="settings" title="Settings (S)">
            <Gear />
            <ToneTag pc={guitar.gearTone} lit={guitar.tapped === 0} />
          </button>
        </div> : null}
        {page ? <GuitarPad input={input} title={page.title} rows={page.rows} onFire={(string) => firePad(page.rows[string], panels)} /> : null}
        {calib ? <Calibrate input={input} onDone={endCalib} /> : null}
        {menu ? (
          <Drawer
            deck={deck}
            session={session}
            input={input}
            outputs={outputs}
            plan={plan.ids}
            windowP={windowP}
            onWindow={changeWindow}
            labels={labels.labels}
            onLabels={labels.setLabels}
            scoreLabels={labels.scoreLabels}
            onScoreLabels={labels.setScoreLabels}
            full={fullscreen.full}
            onFull={fullscreen.toggle}
            tones={guitar.switchTones}
            tapped={guitar.tapped}
            onClose={panels.closeMenu}
            onCalibrate={panels.openCalib}
            mix={mixable.length ? mix : null}
            onMix={toggleMix}
          />
        ) : null}
      </div>
      {choosingTune ? <TunePicker input={input} sources={tuneSources} currentTuneId={sheet.id} session={room.sessionSet} onCancel={panels.closeChooser} onChoose={chooseTune} /> : null}
      {tool === "looper" ? (
        <LooperRoom input={input} initialBpm={session.bpm} onClose={panels.closeTool} />
      ) : tool === "studio" ? (
        <StudioRoom input={input} initialBpm={session.bpm} onClose={panels.closeTool} />
      ) : tool === "sing" ? (
        <SingRoom input={input} initialTuneId={shell.request?.kind === "sing" && shell.request.tuneId ? shell.request.tuneId : sheet.id} onClose={panels.closeTool} />
      ) : tool ? (
        <GuitarToolsRoom input={input} initialTool={tool} initialBpm={session.bpm} onToolChange={panels.openTool} onClose={panels.closeTool} />
      ) : null}
    </div>
  );
}
