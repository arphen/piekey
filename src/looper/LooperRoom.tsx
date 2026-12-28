import { useCallback, useEffect, useRef, useState } from "react";
import { useOutputs } from "../audio/output";
import { Glyph } from "../components/Glyph";
import { GuitarPad, SummonVisual, useSummon, type PadRow } from "../components/GuitarPad";
import { InputBar } from "../components/InputBar";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { EffectsPanel, type FxRigTab } from "./EffectsPanel";
import { useLooper } from "./useLooper";
import { useLooperReadouts } from "./useLooperReadouts";
import { useLooperKeys } from "./useLooperKeys";
import { LoopSettingsBar } from "./LoopSettingsBar";
import { MonitorRail } from "./MonitorRail";
import { SetupDrawer } from "./SetupDrawer";
import { LoopLibraryPanel } from "./LoopLibraryPanel";
import { LoopTracks } from "./LoopTracks";
import { LoopDial } from "./LoopDial";
import { SongPartsBay } from "./SongPartsBay";
import "../song/song.css";
import "../tools/tools.css";
import "./looper.css";

interface LooperRoomProps {
  input: InputApi;
  onClose(): void;
  initialBpm?: number;
}

/** Standalone Looper wrapped in Piekey's exclusive practice window & pool boundary. */
export function LooperView(props: LooperRoomProps) {
  return (
    <PracticeWindowBoundary onExit={props.onClose}>
      <PoolRoom input={props.input}>
        <LooperRoom {...props} />
      </PoolRoom>
    </PracticeWindowBoundary>
  );
}

/** Looper instrument room — can mount standalone (`LooperView`) or inside `SongCoach`. */
export function LooperRoom({ input, onClose, initialBpm = 92 }: LooperRoomProps) {
  const looper = useLooper(input, initialBpm, true);
  const outputs = useOutputs();
  const render = useRoomRender();
  const [pad, setPad] = useState<0 | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  // Show Guitar FX rack immediately on entry so players can dial tone + drums before looping!
  const [pedalsOpen, setPedalsOpen] = useState(true);
  const [rigTab, setRigTab] = useState<FxRigTab>("guitar");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [switchLedLit, setSwitchLedLit] = useState(false);
  const roomRef = useRef<HTMLElement>(null);

  const selectRigTab = useCallback(
    (tab: FxRigTab) => {
      // Pressing the lit rig key folds the pedals away; the other key swaps rigs
      if (pedalsOpen && rigTab === tab) {
        setPedalsOpen(false); // only the view: the rig stays as it was, "auto" included
        return;
      }
      setPedalsOpen(true);
      setRigTab(tab);
      if (looper.monitorSettings.rigTarget !== tab) {
        looper.updateMonitor({ rigTarget: tab });
      }
    },
    [looper, pedalsOpen, rigTab],
  );

  const { quickMeterRef, registerCursor, strumRingRef, arcRef, needleRef, dialReadoutRef } = useLooperReadouts(looper);

  const { setMonitorOutputId } = looper;
  useEffect(() => { setMonitorOutputId(outputs.id); }, [outputs.id, setMonitorOutputId]);

  useEffect(() => {
    if (looper.switchFlashSerial === 0) return;
    setSwitchLedLit(true);
    const id = window.setTimeout(() => setSwitchLedLit(false), 420);
    return () => window.clearTimeout(id);
  }, [looper.switchFlashSerial]);

  const ring = useSummon(input, pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing", () => setPad(0));

  const chooseOutput = useCallback(
    (id: string) => {
      looper.setMonitorOutputId(id);
      void outputs.choose(id);
    },
    [looper, outputs],
  );

  useLooperKeys({ pad, syncOpen, pedalsOpen, libraryOpen, rigTab, onClose, looper, setPad, setLibraryOpen, setSyncOpen });

  const barsLocked = looper.layers.length > 0 || looper.phase === "recording" || looper.phase === "count-in";
  const drumsActiveNow =
    looper.drumsPlaying || (looper.phase !== "empty" && looper.phase !== "stopped" && looper.phase !== "calibrating" && looper.groove !== "off" && !looper.grooveMuted);

  // An open take is closed by Space; a fixed-length first take closes itself, so there Space cancels it.
  const openTake = looper.phase === "recording" && Boolean(looper.getTakeProgress()?.dynamic);
  const primaryLabel = (() => {
    if (looper.pendingCut) return `Bar ${looper.pendingCut.targetBars}…`;
    switch (looper.phase) {
      case "empty":
        return looper.startMode === "on-strum" ? "Arm" : "Rec";
      case "armed-strum":
        return "Armed…";
      case "count-in":
        return "Count…";
      case "recording":
        return openTake ? "Loop" : "Cancel";
      case "playing":
        return "Overdub";
      case "armed-overdub":
        return "Cancel";
      case "overdubbing":
        return "Lock";
      case "stopped":
        return "Play";
      case "calibrating":
        return "Sync…";
    }
  })();

  const activePartLabel = looper.parts.find((p) => p.id === looper.activePartId)?.label ?? "A";
  const remoteMic = input.remoteMic;
  useEffect(() => {
    if (!remoteMic) return;
    remoteMic.publishLooperState({
      open: true,
      phase: looper.phase,
      primaryLabel,
      drumsPlaying: drumsActiveNow,
      layerCount: looper.layers.length,
      bpm: looper.bpm,
      beatsPerBar: looper.beatsPerBar,
      activeBars: looper.activeBars,
      beatIndex: looper.beat.active ? looper.beat.index : -1,
      counting: looper.beat.counting,
      pendingCutBars: looper.pendingCut?.targetBars ?? null,
      partLabel: activePartLabel,
      onGuitar: looper.onGuitarActive,
    });
  }, [
    remoteMic,
    looper.phase,
    primaryLabel,
    drumsActiveNow,
    looper.layers.length,
    looper.bpm,
    looper.beatsPerBar,
    looper.activeBars,
    looper.beat.active,
    looper.beat.index,
    looper.beat.counting,
    looper.pendingCut?.targetBars,
    activePartLabel,
    looper.onGuitarActive,
  ]);
  useEffect(() => () => { remoteMic?.publishLooperState(null); }, [remoteMic]);

  const listening = input.status === "listening" && !input.paused;
  const inputText = input.status === "starting"
    ? "Opening…"
    : input.paused
      ? "Paused"
      : listening
        ? looper.activeLiveRig === "vocal" ? "Mic live" : "Guitar live"
        : input.status === "error"
          ? "Reconnect"
          : "Input off";

  const padRows: PadRow[] = [
    { label: "Back to looper" },
    { label: primaryLabel, value: "Space" },
    { label: looper.phase === "playing" ? "Pause loop" : "Play loop", value: "S" },
    { label: "Undo last layer", value: looper.canUndo ? `${looper.layers.length}` : "none" },
    { label: "Drums", value: drumsActiveNow ? looper.groove : "off" },
    { label: "New Song Part", value: "N" },
    { label: "Return to practice" },
  ];
  const padFire = [
    () => setPad(null),
    () => { looper.pedalPress(); setPad(null); },
    () => { looper.togglePlayStop(); setPad(null); },
    () => { looper.undoLayer(); setPad(null); },
    () => { looper.toggleDrums(); setPad(null); },
    () => { looper.startNewPart(); setPad(null); },
    onClose,
  ];

  return (
    <main
      ref={roomRef}
      tabIndex={-1}
      className={`ss guitar-tools instrument-room looper-room is-looper phase-${looper.phase} ${looper.pendingCut ? "is-count-out" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="Guitar looper"
    >
      <PracticeAtmosphere
        input={input}
        warmth={looper.phase === "playing" ? 0.9 : looper.phase === "recording" || looper.phase === "overdubbing" ? 0.72 : 0.35}
        flow={looper.phase === "playing" ? 0.85 : undefined}
        playing={listening && pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing"}
        beat={looper.beat}
        bpm={looper.bpm}
      />

      <div className="guitar-tools-flow looper-flow" aria-hidden={pad !== null || undefined} style={{ visibility: pad !== null ? "hidden" : undefined }}>
        {/* 1. Single-Row Hardware Clock, Drums & Bars Strip */}
        <LoopSettingsBar syncOpen={syncOpen} looper={looper} setSyncOpen={setSyncOpen} drumsActiveNow={drumsActiveNow} barsLocked={barsLocked} libraryOpen={libraryOpen} setLibraryOpen={setLibraryOpen} />

        {/* 2. Main Hardware Deck: [Left I/O Rail] | [Center Workbench: Tracks + Guitar FX] | [Right Looper Turret] */}
        <section className="lp-deck-grid" aria-label="Looper control console">
          {/* LEFT VERTICAL I/O & RIG RAIL */}
          <MonitorRail looper={looper} quickMeterRef={quickMeterRef} pedalsOpen={pedalsOpen} rigTab={rigTab} selectRigTab={selectRigTab} />

          {/* CENTER MAIN WORKBENCH: Drawers + Tracks + Default-Open Guitar FX */}
          <div className="lp-workbench">
            {/* Compact Setup & I/O Drawer (only when gear icon is open) */}
            {syncOpen ? (
              <SetupDrawer looper={looper} setSyncOpen={setSyncOpen} outputs={outputs} chooseOutput={chooseOutput} switchLedLit={switchLedLit} barsLocked={barsLocked} />
            ) : null}

            {/* Local Loop Library Drawer */}
            {libraryOpen ? (
              <LoopLibraryPanel
                sessions={looper.librarySessions}
                activeSessionId={looper.activeSessionId}
                sessionName={looper.sessionName}
                sessionStarred={looper.sessionStarred}
                sessionSaveState={looper.sessionSaveState}
                hasAnyLayers={looper.hasAnyLayers}
                busyRecording={
                  looper.phase === "recording" ||
                  looper.phase === "overdubbing" ||
                  looper.phase === "count-in" ||
                  looper.phase === "armed-overdub" ||
                  looper.phase === "calibrating"
                }
                bpm={looper.bpm}
                beatsPerBar={looper.beatsPerBar}
                partCount={looper.parts.filter((p) => p.hasAudio).length || looper.parts.length}
                layerCount={looper.parts.reduce((sum, p) => sum + p.layerCount, 0)}
                onRenameCurrent={looper.renameCurrentSession}
                onSaveNow={looper.saveCurrentSessionNow}
                onSaveCopy={looper.saveSessionCopy}
                onNewSession={looper.newSession}
                onLoadSession={looper.loadSavedSession}
                onRenameSession={looper.renameSavedSession}
                onToggleStar={looper.toggleStarSavedSession}
                onDuplicateSession={looper.duplicateSavedSession}
                onDeleteSession={looper.deleteSavedSession}
                onClose={() => setLibraryOpen(false)}
              />
            ) : null}

            {/* Recorded Tracks Mixer Strip (sits right at top of workbench once you record!) */}
            {looper.layers.length > 0 ? (
              <LoopTracks looper={looper} setLibraryOpen={setLibraryOpen} registerCursor={registerCursor} />
            ) : null}

            {/* Always-Ready Guitar-First FX Pedalboard (Guitar only by default; Vocal 1 click away) */}
            {pedalsOpen ? (
              <EffectsPanel
                rig={rigTab}
                guitar={looper.pedalboard}
                vocal={looper.vocalboard}
                monitor={looper.monitorSettings}
                runtime={looper.monitorRuntimeState}
                pausedForMic={looper.monitorPausedForMic}
                liveRig={looper.activeLiveRig}
                printPedals={looper.printPedals}
                getMeters={looper.getMonitorMeters}
                onMonitor={looper.updateMonitor}
                onWake={looper.wakeMonitor}
                onGuitar={looper.updatePedalboard}
                onGuitarPreset={looper.applyPedalPreset}
                onResetGuitar={looper.resetPedalboard}
                onVocal={looper.updateVocalboard}
                onVocalPreset={looper.applyVocalPreset}
                onResetVocal={looper.resetVocalboard}
                onTogglePrint={looper.togglePrintPedals}
              />
            ) : null}
          </div>

          {/* RIGHT HARDWARE TURRET: Circular Phase Dial + Transport Footswitches + Song Parts */}
          <aside className="lp-turret">
            <LoopDial looper={looper} primaryLabel={primaryLabel} strumRingRef={strumRingRef} arcRef={arcRef} needleRef={needleRef} dialReadoutRef={dialReadoutRef} openTake={openTake} drumsActiveNow={drumsActiveNow} listening={listening} input={input} />

            {/* Song Parts Scene Launcher */}
            <SongPartsBay
              parts={looper.parts}
              activePartId={looper.activePartId}
              queuedPartId={looper.queuedPartId}
              queuedRecordNew={looper.queuedRecordNew}
              partPlayMode={looper.partPlayMode}
              chainRepeatIndex={looper.chainRepeatIndex}
              phase={looper.phase}
              onSelectPart={looper.selectPart}
              onStartNewPart={looper.startNewPart}
              onUpdatePart={looper.updatePart}
              onRemovePart={looper.removePart}
              onSetPlayMode={looper.setPartPlayMode}
            />
          </aside>
        </section>

        {/* Compact Shared Footer */}
        <footer className="guitar-tools-foot" data-pool="calm">
          <button type="button" className="guitar-tools-guitar" onClick={() => setPad(0)} aria-label="Open guitar looper controls">
            <svg viewBox="0 0 42 42" aria-hidden="true">
              <circle cx="21" cy="21" r="17" />
              <circle ref={ring} className="guitar-tools-summon" cx="21" cy="21" r="17" pathLength="1" />
              <path d="M14 16h14M14 21h14M14 26h14" />
            </svg>
            <SummonVisual compact />
          </button>
          <div className="guitar-tools-room-options">
            <span className={`guitar-tools-input-state ${listening ? "is-listening" : ""}`} role="img" aria-label={inputText} title={inputText}><i /></span>
            <button type="button" className="lp-key" aria-pressed={render.mode !== "still"} aria-label={`Room: ${render.value}`} title={`Room: ${render.value}`} onClick={render.cycle}>
              <Glyph name="spark" size={14} />
            </button>
          </div>
          <div className="guitar-tools-input">
            {input.paused ? (
              <button type="button" className="guitar-tools-resume" onClick={() => void input.start()}>Resume</button>
            ) : (
              <InputBar input={input} prominent={!listening} />
            )}
          </div>
        </footer>
      </div>

      {pad !== null ? (
        <GuitarPad
          input={input}
          title={`Looper · ${looper.bpm} bpm`}
          rows={padRows}
          onFire={(i) => padFire[i]()}
        />
      ) : null}
    </main>
  );
}
