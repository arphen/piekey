// What the looper is at this moment: the engine, the parts with their sound, the take under way. The hook
// (useLooper) keeps one of these for as long as the room is open; everything the looper does is a plain
// function over it, in this folder. Those read from here when they run, so none can hold on to an old state.

import type { Dispatch, SetStateAction } from "react";
import type { InputApi } from "../../listen/useInput";
import type { BeatSignal } from "../../song/pulse";
import type { ArrangementBlock } from "../arrangement";
import { LooperAudioEngine } from "../engine";
import { measureDriveLatency } from "../fxBlocks";
import type { LoopSessionSummary } from "../library";
import type { CalibrationStatus, LooperLayer, LooperPhase, PendingCutState, SessionSaveState } from "../looperApi";
import type { PartPlayMode, SongPartSummary } from "../parts";
import { LiveGuitarRig, type MonitorMode, type MonitorSettings, type PedalboardState } from "../pedalboard";
import type { BarChoice, GrooveStyle, InputChannelMode, MicPlacementMode, StartMode, SwitchTriggerMode } from "../presets";
import type { SwitchInputKind, SwitchSensitivity } from "../switchDetector";
import { Tuner } from "../tuner";
import type { VocalBoardState } from "../vocalboard";
import type { InternalLayer, InternalPart, RecordingJob, RemovedItem } from "../workspace";

export type Setter<T> = Dispatch<SetStateAction<T>>;

/** Every choice that shapes the next take or what is playing. */
export interface LooperSettings {
  bpm: number;
  beatsPerBar: number;
  barChoice: BarChoice;
  activeBars: number;
  startMode: StartMode;
  groove: GrooveStyle;
  grooveMuted: boolean;
  grooveGain: number;
  autoFadeClick: boolean;
  autoAlign: boolean;
  defaultTighten: number;
  offsetTrimMs: number;
  switchTrigger: boolean;
  switchSensitivity: SwitchSensitivity;
  inputChannel: InputChannelMode;
  onGuitarActive: boolean;
  wirelessInput: boolean;
  monitorSettings: MonitorSettings;
  pedalboard: PedalboardState;
  vocalboard: VocalBoardState;
  printPedals: boolean;
  arrangementMode: boolean;
  blocks: ArrangementBlock[];
  soloBlockId: string | null;
}

export interface LooperCore {
  engine: LooperAudioEngine;
  rig: LiveGuitarRig;
  tuner: Tuner;
  tuning: Set<Promise<void>>;
  activeSessionId: string | null;
  sessionCreatedAt: number;
  sessionName: string;
  sessionStarred: boolean;
  dirtyAudioIds: Set<string>;
  saveTimer: number | null;
  sessionLoadGen: number;
  actionGen: number;
  hydrating: boolean;
  engineLayersSynced: boolean;
  parts: InternalPart[];
  partSerial: number;
  activePartId: string;
  queuedPartId: string | null;
  queuedRecordNew: boolean;
  partPlayMode: PartPlayMode;
  chainRepeatIndex: number;
  scheduledSwapTime: number;
  drumsPlaying: boolean;
  layers: InternalLayer[];
  layerSerial: number;
  job: RecordingJob | null;
  pollTimer: number | null;
  tailTimers: Set<number>;
  armedStrumSince: number;
  lastSwitchActionAt: number;
  lastPlayFlipAt: number;
  lastKeydownAt: number;
  phoneTapFrames: number[];
  calibCleanup: (() => void) | null;
  settings: LooperSettings;
  saving: Promise<boolean> | null;
  unsavedWarned: boolean;
  leaveTurn: number;
  alive: boolean;
  removed: RemovedItem[];
  autoResumeAttempted: boolean;
  now: LooperNow;
  set: LooperSetters;
}

/** The rest of what was rendered last. */
export interface LooperNow {
  input: InputApi;
  phase: LooperPhase;
  soloId: string | null;
  effectiveMonitorMode: MonitorMode;
  switchInputKind: SwitchInputKind;
  activeLiveRig: "guitar" | "vocal";
  active: boolean;
  inputReady: boolean;
  pedalboard: PedalboardState;
  vocalboard: VocalBoardState;
  effectiveMonitorSettings: MonitorSettings;
  bpm: number;
  inputChannel: InputChannelMode;
  monitorOutputId: string;
  pendingCut: PendingCutState | null;
  partPlayMode: PartPlayMode;
  parts: SongPartSummary[];
  queuedPartId: string | null;
}

/** What puts it on screen. */
export interface LooperSetters {
  setRestorableName: Setter<string | null>;
  setLayers: Setter<LooperLayer[]>;
  setParts: Setter<SongPartSummary[]>;
  setActiveSessionIdState: Setter<string | null>;
  setSessionNameState: Setter<string>;
  setSessionStarredState: Setter<boolean>;
  setSessionSaveState: Setter<SessionSaveState>;
  setLibrarySessions: Setter<LoopSessionSummary[]>;
  setError: Setter<string>;
  setDrumsPlaying: Setter<boolean>;
  setPendingCut: Setter<PendingCutState | null>;
  setBeat: Setter<BeatSignal>;
  setActivePartIdState: Setter<string>;
  setQueuedPartIdState: Setter<string | null>;
  setQueuedRecordNewState: Setter<boolean>;
  setPartPlayModeState: Setter<PartPlayMode>;
  setChainRepeatIndex: Setter<number>;
  setBpmState: Setter<number>;
  setBeatsPerBarState: Setter<number>;
  setBarChoiceState: Setter<BarChoice>;
  setActiveBars: Setter<number>;
  setGrooveState: Setter<GrooveStyle>;
  setGrooveMuted: Setter<boolean>;
  setGrooveGainState: Setter<number>;
  setSoloId: Setter<string | null>;
  setBlocks: Setter<ArrangementBlock[]>;
  setArrangementModeState: Setter<boolean>;
  setSoloBlockId: Setter<string | null>;
  setPhase: Setter<LooperPhase>;
  setStatusNote: Setter<string>;
  setCalibration: Setter<CalibrationStatus | null>;
  setOffsetTrimState: Setter<number>;
  setCalibRevision: Setter<number>;
  setAutoFadeClick: Setter<boolean>;
  setAutoAlign: Setter<boolean>;
  setDefaultTightenState: Setter<number>;
  setMicMonitorConfirmed: Setter<boolean>;
  setMonitorSettingsState: Setter<MonitorSettings>;
  setMonitorOutputIdState: Setter<string>;
  setPedalboardState: Setter<PedalboardState>;
  setVocalboardState: Setter<VocalBoardState>;
  setPrintPedalsState: Setter<boolean>;
  setSwitchTriggerModeState: Setter<SwitchTriggerMode>;
  setSwitchSensitivityState: Setter<SwitchSensitivity>;
  setInputChannelState: Setter<InputChannelMode>;
  setMicPlacementModeState: Setter<MicPlacementMode>;
  setSwitchFlashSerial: Setter<number>;
}

export function createLooperCore(): LooperCore {
  void measureDriveLatency(); // before the first take needs it
  return {
    engine: new LooperAudioEngine(),
    rig: new LiveGuitarRig(),
    tuner: new Tuner(),
    tuning: new Set(),
    activeSessionId: null,
    sessionCreatedAt: Date.now(),
    sessionName: "",
    sessionStarred: false,
    dirtyAudioIds: new Set(),
    saveTimer: null,
    sessionLoadGen: 0,
    actionGen: 0,
    hydrating: false,
    engineLayersSynced: true,
    parts: [{ id: "part-1", label: "A", name: "Verse", bars: 4, repeats: 1, groove: true, barHistory: [], layers: [] }],
    partSerial: 2,
    activePartId: "part-1",
    queuedPartId: null,
    queuedRecordNew: false,
    partPlayMode: "loop-part",
    chainRepeatIndex: 0,
    scheduledSwapTime: -1,
    drumsPlaying: false,
    layers: [],
    layerSerial: 1,
    job: null,
    pollTimer: null,
    tailTimers: new Set(),
    armedStrumSince: 0,
    lastSwitchActionAt: 0,
    lastPlayFlipAt: 0,
    lastKeydownAt: 0,
    phoneTapFrames: [],
    calibCleanup: null,
    settings: {} as LooperSettings, // these three are set while rendering, before anything can ask for them
    now: {} as LooperNow,
    set: {} as LooperSetters,
    saving: null,
    unsavedWarned: false,
    leaveTurn: 0,
    alive: true,
    removed: [],
    autoResumeAttempted: false,
  };
}
