import { useEffect, useMemo, useState } from "react";
import { LATENCY_CHANGE_EVENT } from "../audio/latency";
import { savedOutput } from "../audio/output";
import { IDLE_BEAT, type BeatSignal } from "../song/pulse";
import { clampToolBpm } from "../tools/timing";
import { type ArrangementBlock } from "./arrangement";
import { requiredPartBars, type PartPlayMode, type SongPartSummary } from "./parts";
import {
  loadMonitorSettings,
  loadPedalboardState,
  loadPrintPedals,
  type MonitorMode,
  type MonitorRuntimeState,
  type MonitorSettings,
  type PedalboardState,
} from "./pedalboard";
import { loadVocalBoardState, type VocalBoardState } from "./vocalboard";
import {
  loadDefaultTighten,
  loadGrooveGain,
  loadInputChannelMode,
  loadLooperOffsetTrim,
  loadLooperRoundTripMs,
  loadMicPlacementMode,
  loadSwitchSensitivity,
  loadSwitchTriggerMode,
  type BarChoice,
  type GrooveStyle,
  type InputChannelMode,
  type MicPlacementMode,
  type StartMode,
  type SwitchTriggerMode,
} from "./presets";
import { classifyInputForSwitch, isWirelessInput, type SwitchSensitivity } from "./switchDetector";
import { REMOTE_MIC_DEVICE_ID } from "../listen/remoteMic";
import { type LooperApi, type LooperPhase, type PendingCutState, type LooperLayer, type CalibrationStatus, type SessionSaveState } from "./looperApi";
import { type InputApi } from "../listen/useInput";
import { createLooperCore } from "./actions/core";
import { ACTIONS } from "./actions/index";
import { bindTo } from "../platform/bind";
import { type LoopSessionSummary, loadLoopLibraryIndex } from "./library";
import { persistActiveSession } from "./actions/autosave";
import { resumeLastSession } from "./actions/sessions";
import { applyRig } from "./actions/rig";
import { clearPoll, clearTailTimers } from "./actions/stage";
import { listenForStrum, listenForSwitch } from "./actions/recording";
import { followPartChange } from "./actions/songParts";

/** The looper room's state and buttons. What the buttons do is in `actions/`; here is what is shown, and what keeps the engine in step with it. */
export function useLooper(input: InputApi, initialBpm = 92, active = true): LooperApi {
  const [core] = useState(createLooperCore);
  const [actions] = useState(() => bindTo(core, ACTIONS));

  const [phase, setPhase] = useState<LooperPhase>("empty");
  const [bpm, setBpmState] = useState(() => clampToolBpm(initialBpm));
  const [beatsPerBar, setBeatsPerBarState] = useState(4);
  // Default to Dynamic ("free"): switch flip starts 1-bar count-in, records indefinitely until you flip to end!
  const [barChoice, setBarChoiceState] = useState<BarChoice>("free");
  const [activeBars, setActiveBars] = useState(4);
  const [startMode, setStartMode] = useState<StartMode>("count-in");
  const [groove, setGrooveState] = useState<GrooveStyle>("drums");
  const [grooveMuted, setGrooveMuted] = useState(false);
  const [grooveGain, setGrooveGainState] = useState<number>(loadGrooveGain);
  const [drumsPlaying, setDrumsPlaying] = useState(false);
  const [autoFadeClick, setAutoFadeClick] = useState(true);
  // Default Auto-Align OFF so recordings play back 100% pure, faithful, and instant (opt-in anytime).
  const [autoAlign, setAutoAlign] = useState(false);
  const [defaultTighten, setDefaultTightenState] = useState(loadDefaultTighten);
  const [offsetTrimMs, setOffsetTrimState] = useState(loadLooperOffsetTrim);
  const [monitorSettings, setMonitorSettingsState] = useState<MonitorSettings>(loadMonitorSettings);
  const [monitorRuntimeState, setMonitorRuntimeState] = useState<MonitorRuntimeState>("off");
  const [micMonitorConfirmed, setMicMonitorConfirmed] = useState(false);
  const [monitorOutputId, setMonitorOutputIdState] = useState<string>(savedOutput);
  const [pedalboard, setPedalboardState] = useState<PedalboardState>(loadPedalboardState);
  const [vocalboard, setVocalboardState] = useState<VocalBoardState>(loadVocalBoardState);
  const [printPedals, setPrintPedalsState] = useState<boolean>(loadPrintPedals);

  // Pickup-switch trigger, input channel, mic placement & pending cut state
  const [switchTriggerMode, setSwitchTriggerModeState] = useState<SwitchTriggerMode>(loadSwitchTriggerMode);
  const [switchSensitivity, setSwitchSensitivityState] = useState<SwitchSensitivity>(loadSwitchSensitivity);
  const [inputChannel, setInputChannelState] = useState<InputChannelMode>(loadInputChannelMode);
  const [micPlacementMode, setMicPlacementModeState] = useState<MicPlacementMode>(loadMicPlacementMode);
  const [switchFlashSerial, setSwitchFlashSerial] = useState(0);
  const [pendingCut, setPendingCut] = useState<PendingCutState | null>(null);

  const activeDeviceLabel = useMemo(() => {
    const byId = input.deviceId ? input.devices.find((d) => d.id === input.deviceId)?.label : undefined;
    if (byId) return byId;
    const trackLabel = input.stream?.()?.getAudioTracks?.()?.[0]?.label;
    if (trackLabel) return trackLabel;
    return input.devices[0]?.label ?? "";
  }, [input]);

  const switchInputKind = useMemo(() => classifyInputForSwitch(activeDeviceLabel), [activeDeviceLabel]);
  const wirelessInput = useMemo(
    () => input.deviceId === REMOTE_MIC_DEVICE_ID || isWirelessInput(activeDeviceLabel),
    [input.deviceId, activeDeviceLabel],
  );
  // In "auto" mode (default), flat-on-guitar acoustic conditioning activates automatically for wireless/phone mics.
  const onGuitarActive = micPlacementMode === "on-guitar" || (micPlacementMode === "auto" && wirelessInput);
  // In "auto" mode (default), pickup-switch detection is active on audio interfaces and auto-paused on laptop/room mics.
  const switchTrigger =
    switchTriggerMode === "on" || (switchTriggerMode === "auto" && switchInputKind === "interface");
  // Prevent sudden speaker feedback if a user who saved Monitor=Live on their Scarlett later opens cold on MacBook speakers.
  const monitorPausedForMic =
    switchInputKind === "mic" && !micMonitorConfirmed && monitorSettings.mode !== "off";
  const effectiveMonitorMode: MonitorMode = monitorPausedForMic ? "off" : monitorSettings.mode;
  const effectiveMonitorSettings = useMemo<MonitorSettings>(
    () => ({ ...monitorSettings, mode: effectiveMonitorMode }),
    [monitorSettings, effectiveMonitorMode],
  );
  const activeLiveRig: "guitar" | "vocal" =
    monitorSettings.rigTarget === "guitar"
      ? "guitar"
      : monitorSettings.rigTarget === "vocal"
        ? "vocal"
        : inputChannel === "ch2"
          ? "vocal"
          : "guitar";
  const monitor = effectiveMonitorMode !== "off";

  // Multi-track layers, Multi-Part Song Sections & Song Block Arrangement
  const [soloId, setSoloId] = useState<string | null>(null);
  const [layers, setLayers] = useState<LooperLayer[]>([]);
  const [parts, setParts] = useState<SongPartSummary[]>([
    { id: "part-1", label: "A", name: "Verse", bars: 4, repeats: 1, groove: true, layerCount: 0, layerNames: [], hasAudio: false },
  ]);
  const [activePartId, setActivePartIdState] = useState<string>("part-1");
  const [queuedPartId, setQueuedPartIdState] = useState<string | null>(null);
  const [queuedRecordNew, setQueuedRecordNewState] = useState(false);
  const [partPlayMode, setPartPlayModeState] = useState<PartPlayMode>("loop-part");
  const [chainRepeatIndex, setChainRepeatIndex] = useState(0);
  const [arrangementMode, setArrangementModeState] = useState(false);
  const [blocks, setBlocks] = useState<ArrangementBlock[]>([]);
  const [soloBlockId, setSoloBlockId] = useState<string | null>(null);

  const [statusNote, setStatusNote] = useState(
    "Start drums to jam, or press Space to record Part A.",
  );
  const [error, setError] = useState("");
  const [beat, setBeat] = useState<BeatSignal>(IDLE_BEAT);
  const [calibration, setCalibration] = useState<CalibrationStatus | null>(null);
  const [calibRevision, setCalibRevision] = useState(0);

  // Local Loop Library state (index loads synchronously from localStorage; audio hydrates from IndexedDB).
  const [librarySessions, setLibrarySessions] = useState<LoopSessionSummary[]>(() => loadLoopLibraryIndex());
  const [activeSessionId, setActiveSessionIdState] = useState<string | null>(null);
  const [sessionName, setSessionNameState] = useState<string>("");
  const [sessionStarred, setSessionStarredState] = useState<boolean>(false);
  const [sessionSaveState, setSessionSaveState] = useState<SessionSaveState>("idle");
  const [restorableName, setRestorableName] = useState<string | null>(null);
  const inputReady = input.status === "listening" && !input.paused;

  // What the functions in actions/ read, as of this render
  core.settings = {
    bpm,
    beatsPerBar,
    barChoice,
    activeBars,
    startMode,
    groove,
    grooveMuted,
    grooveGain,
    autoFadeClick,
    autoAlign,
    defaultTighten,
    offsetTrimMs,
    switchTrigger,
    switchSensitivity,
    inputChannel,
    onGuitarActive,
    wirelessInput,
    monitorSettings,
    pedalboard,
    vocalboard,
    printPedals,
    arrangementMode,
    blocks,
    soloBlockId,
  };
  core.now = { input, phase, soloId, effectiveMonitorMode, switchInputKind, activeLiveRig, active, inputReady, pedalboard, vocalboard, effectiveMonitorSettings, bpm, inputChannel, monitorOutputId, pendingCut, partPlayMode, parts, queuedPartId };
  core.set = { setRestorableName, setLayers, setParts, setActiveSessionIdState, setSessionNameState, setSessionStarredState, setSessionSaveState, setLibrarySessions, setError, setDrumsPlaying, setPendingCut, setBeat, setActivePartIdState, setQueuedPartIdState, setQueuedRecordNewState, setPartPlayModeState, setChainRepeatIndex, setBpmState, setBeatsPerBarState, setBarChoiceState, setActiveBars, setGrooveState, setGrooveMuted, setGrooveGainState, setSoloId, setBlocks, setArrangementModeState, setSoloBlockId, setPhase, setStatusNote, setCalibration, setOffsetTrimState, setCalibRevision, setAutoFadeClick, setAutoAlign, setDefaultTightenState, setMicMonitorConfirmed, setMonitorSettingsState, setMonitorOutputIdState, setPedalboardState, setVocalboardState, setPrintPedalsState, setSwitchTriggerModeState, setSwitchSensitivityState, setInputChannelState, setMicPlacementModeState, setSwitchFlashSerial };

  // Keep engine groove settings synced.
  useEffect(() => {
    core.engine.setGroove(groove, grooveMuted, grooveGain);
  }, [core, groove, grooveMuted, grooveGain]);

  // Keep engine switch detection gate, sensitivity & capture channel synced.
  useEffect(() => {
    core.engine.setSwitchDetectionEnabled(switchTrigger);
  }, [core, switchTrigger]);

  useEffect(() => {
    core.engine.setSwitchSensitivity(switchSensitivity);
  }, [core, switchSensitivity]);

  useEffect(() => {
    core.engine.setInputChannelMode(inputChannel);
  }, [core, inputChannel]);

  useEffect(() => {
    core.engine.setWirelessInput(wirelessInput);
    core.engine.setInputBoost(input.deviceId === REMOTE_MIC_DEVICE_ID ? 2.8 : 1);
    setCalibRevision((r) => r + 1);
  }, [core, wirelessInput, input.deviceId]);

  useEffect(() => {
    const refresh = () => setCalibRevision((r) => r + 1);
    window.addEventListener(LATENCY_CHANGE_EVENT, refresh);
    return () => window.removeEventListener(LATENCY_CHANGE_EVENT, refresh);
  }, []);

  // Suppress accidental mechanical keyboard clicks from triggering switch detection while typing.
  useEffect(() => {
    const onKey = () => {
      core.lastKeydownAt = performance.now();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [core]);

  // Keep engine arrangement mode & blocks synced.
  useEffect(() => {
    core.engine.setArrangement({
      enabled: arrangementMode,
      blocks,
      soloBlockId,
    });
  }, [core, arrangementMode, blocks, soloBlockId]);

  // Keep engine beat notifications bridged to PracticeAtmosphere / PoolRoom.
  useEffect(() => {
    const engine = core.engine;
    let serial = 0;
    engine.setBeatListener(({ index, counting, countOut }) => {
      serial++;
      setBeat({
        active: true,
        serial,
        index,
        beats: core.settings.beatsPerBar,
        counting: counting || countOut,
      });
    });
    return () => engine.setBeatListener(null);
  }, [core]);

  // Attach shared microphone stream automatically when listening.
  useEffect(() => {
    const engine = core.engine;
    if (active && inputReady) {
      const stream = input.stream?.() ?? null;
      if (stream) {
        void engine.attachInputStream(stream).then((ok) => {
          if (ok) setCalibRevision((r) => r + 1);
        });
      }
    } else if (!active) {
      if (core.saveTimer !== null) {
        window.clearTimeout(core.saveTimer);
        core.saveTimer = null;
        void persistActiveSession(core);
      }
      core.actionGen++;
      clearPoll(core);
      clearTailTimers(core);
      core.calibCleanup?.();
      core.calibCleanup = null;
      if (core.job?.openingLayerId) engine.removeLayer(core.job.openingLayerId);
      core.job = null;
      engine.endCaptureRetention();
      engine.setCountOutBoundary(null);
      engine.stopTransport();
      engine.setMonitor(false);
      core.drumsPlaying = false;
      setDrumsPlaying(false);
      setPhase(core.layers.length > 0 ? "stopped" : "empty");
    }
  }, [core, active, inputReady, input]);
  useEffect(() => resumeLastSession(core), [core, active]);

  // Subscribe to live monitor AudioContext state changes (active / standby / suspended / off).
  useEffect(() => {
    const rig = core.rig;
    rig.setStateListener(setMonitorRuntimeState);
    return () => rig.setStateListener(null);
  }, [core]);

  // Drive ultra-low-latency live headphone monitor (Guitar FX & Vocal FX) on dedicated interactive AudioContext.
  useEffect(() => applyRig(core), [core, active,
    inputReady,
    input,
    effectiveMonitorMode,
    effectiveMonitorSettings,
    phase,
    pedalboard,
    vocalboard,
    bpm,
    inputChannel,
    monitorOutputId,
  ]);

  // Full cleanup on unmount (flushing any pending auto-save immediately).
  useEffect(() => {
    core.alive = true;
    return () => {
      core.alive = false;
      core.actionGen++;
      if (core.saveTimer !== null) {
        window.clearTimeout(core.saveTimer);
        core.saveTimer = null;
        void persistActiveSession(core);
      }
      clearPoll(core);
      clearTailTimers(core);
      core.calibCleanup?.();
      core.tuner.dispose();
      core.rig.dispose();
      core.engine.dispose();
    };
  }, [core]);

  // Listen for first strum when in "armed-strum" phase!
  useEffect(() => listenForStrum(core), [core, phase]);

  // Wire live guitar pickup-switch impulses into hands-free count-in / dynamic last-bar cut / overdub / double-flip stop!
  useEffect(() => listenForSwitch(core), [core]);

  // Sample-accurate Beat 1 watcher for live Song Part switches (+ New Part / pad click / Chain A -> B)!
  useEffect(() => followPartChange(core), [core, phase, queuedPartId, partPlayMode, parts]);

  // Receive loop transport controls & placement toggle from Piekey's wireless phone microphone screen.
  const remoteMic = input.remoteMic;
  useEffect(() => {
    if (!active || !remoteMic) return;
    const unsubCmd = remoteMic.subscribeLooperCommand((action) => {
      if (core.settings.onGuitarActive) {
        // The WebRTC Opus audio of a finger tap on the phone arrives ~25 ms after its DataChannel message.
        const tapFrame = core.engine.currentFrame + Math.round(0.025 * core.engine.sampleRate);
        core.phoneTapFrames = [...core.phoneTapFrames.slice(-23), tapFrame];
      }
      if (action === "pedal") actions.pedalPress();
      else if (action === "stop") actions.togglePlayStop();
      else if (action === "undo") actions.undoLayer();
      else if (action === "retake") actions.retake();
      else if (action === "drums") actions.toggleDrums();
    });
    const unsubPlacement = remoteMic.subscribePlacement((onGuitar) => {
      actions.setMicPlacementMode(onGuitar ? "on-guitar" : "room");
    });
    return () => {
      unsubCmd();
      unsubPlacement();
    };
  }, [active, remoteMic, core, actions]);

  const roundTripMs = useMemo(() => {
    void calibRevision;
    void wirelessInput;
    return Math.max(0, (core.engine?.estimatedRoundTripMs() ?? 75) + offsetTrimMs);
  }, [core, offsetTrimMs, calibRevision, wirelessInput]);

  const latencyCalibrated = useMemo(() => {
    void calibRevision;
    return loadLooperRoundTripMs() !== null;
  }, [calibRevision]);

  return {
    ...actions,
    phase,
    bpm,
    beatsPerBar,
    barChoice,
    activeBars,
    totalBeats: activeBars * beatsPerBar,
    startMode,
    groove,
    grooveMuted,
    grooveGain,
    drumsPlaying,
    autoFadeClick,
    autoAlign,
    defaultTighten,
    monitor,
    monitorMode: effectiveMonitorMode,
    monitorSettings: effectiveMonitorSettings,
    monitorRuntimeState,
    monitorPausedForMic,
    activeLiveRig,
    pedalboard,
    vocalboard,
    printPedals,
    roundTripMs,
    offsetTrimMs,
    latencyCalibrated,
    wirelessInput,
    micPlacementMode,
    onGuitarActive,
    switchTrigger,
    switchTriggerMode,
    switchInputKind,
    switchSensitivity,
    inputChannel,
    switchFlashSerial,
    pendingCut,
    layers,
    soloId,
    parts,
    activePartId,
    queuedPartId,
    queuedRecordNew,
    partPlayMode,
    chainRepeatIndex,
    hasAnyLayers: parts.some((p) => p.hasAudio),
    arrangementMode,
    blocks,
    soloBlockId,
    canUndo: layers.length > 0,
    restorableName,
    baseLoopBars: layers.length > 0 ? requiredPartBars(layers, activeBars) : activeBars,
    canShrinkBars: layers.length > 0 && activeBars > requiredPartBars(layers, activeBars),
    statusNote,
    error,
    beat,
    calibration,
    librarySessions,
    activeSessionId,
    sessionName,
    sessionStarred,
    sessionSaveState,
    setStartMode,
  };
}
