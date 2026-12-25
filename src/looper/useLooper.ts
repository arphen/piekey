import { downloadBlob } from "../platform/download";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Tone from "tone";
import { savedOutput } from "../audio/output";
import { clickBuffer, OneShots } from "../audio/samples";
import { createBus } from "../audio/volume";
import type { InputApi } from "../listen/useInput";
import { IDLE_BEAT, type BeatSignal } from "../song/pulse";
import { clampToolBpm } from "../tools/timing";
import {
  addLayerToArrangement,
  buildAutoArrangement,
  clampBlockRepeats,
  createBlock,
  duplicateArrangementBlock,
  moveArrangementBlock,
  removeArrangementBlock,
  removeLayerFromArrangement,
  toggleLayerInBlock,
  type ArrangementBlock,
} from "./arrangement";
import {
  defaultAutotuneSettings,
  type AutotuneSettings,
} from "./autotune";
import {
  alignFreeLoop,
  blendDryWet,
  cleanRawLoopTake,
  computeWaveformPeaks,
  earlyPickSamples,
  estimatePocketShift,
  fitLooperRoundTripMs,
  tightenLoopGroove,
  wrapLoopBuffer,
  type TightenMarker,
  type WaveformBucket,
} from "./dsp";
import { detectLoopTransients } from "./onsets";
import { Tuner } from "./tuner";
import { LooperAudioEngine, type ExportPartSection, type LayerPlaybackConfig, type TransportPhase } from "./engine";
import {
  defaultLoopSessionName,
  deleteLoopSession,
  duplicateLoopSession,
  listLoopSessions,
  loadActiveLoopSessionId,
  loadLoopLibraryIndex,
  loadLoopSession,
  newLoopSessionId,
  resampleLoopBuffer,
  saveActiveLoopSessionId,
  saveLoopSession,
  sortLoopSummaries,
  updateLoopSessionMeta,
  type LoadedLoopSession,
  type LoopSessionSummary,
  type StoredLoopLayer,
  type StoredLoopPart,
  type StoredLoopSession,
} from "./library";
import {
  clampPartRepeats,
  defaultPartName,
  MAX_SONG_PARTS,
  nextChainTarget,
  partLetter,
  requiredPartBars,
  restoredPartBars,
  tileNativeBlock,
  type PartPlayMode,
  type SongPartSummary,
} from "./parts";
import {
  defaultPedalboardState,
  hasPedalProcessing,
  printedTrackFx,
  LiveGuitarRig,
  loadMonitorSettings,
  loadPedalboardState,
  loadPrintPedals,
  mergeMonitorPatch,
  mergePedalboardPatch,
  PEDALBOARD_PRESETS,
  renderPedalboardOffline,
  saveMonitorSettings,
  savePedalboardState,
  savePrintPedals,
  type MonitorMeters,
  type MonitorMode,
  type MonitorRuntimeState,
  type MonitorSettings,
  type MonitorSettingsPatch,
  type PedalboardPatch,
  type PedalboardState,
} from "./pedalboard";
import {
  defaultVocalBoardState,
  hasVocalProcessing,
  loadVocalBoardState,
  mergeVocalBoardPatch,
  printedVocalFx,
  renderVocalBoardOffline,
  saveVocalBoardState,
  VOCAL_BOARD_PRESETS,
  type VocalBoardPatch,
  type VocalBoardState,
} from "./vocalboard";
import {
  clampLoopBars,
  defaultLayerFx,
  defaultLayerMix,
  loadDefaultTighten,
  loadGrooveGain,
  loadInputChannelMode,
  loadLooperOffsetTrim,
  loadLooperRoundTripMs,
  loadSwitchSensitivity,
  loadSwitchTriggerMode,
  MAX_LOOP_BARS,
  resolveDynamicBarCut,
  resolveDynamicCycleCut,
  saveDefaultTighten,
  saveGrooveGain,
  saveInputChannelMode,
  saveLooperOffsetTrim,
  saveLooperRoundTripMs,
  saveSwitchSensitivity,
  saveSwitchTriggerMode,
  type BarChoice,
  type GrooveStyle,
  type InputChannelMode,
  type LayerFx,
  type LayerTone,
  type StartMode,
  type SwitchTriggerMode,
} from "./presets";
import {
  classifyInputForSwitch,
  declickSwitchFrames,
  type SwitchInputKind,
  type SwitchSensitivity,
} from "./switchDetector";

export type LooperPhase =
  | "empty"
  | "armed-strum"
  | "count-in"
  | "recording"
  | "playing"
  | "armed-overdub"
  | "overdubbing"
  | "stopped"
  | "calibrating";

export interface LooperLayer {
  id: string;
  name: string;
  tone: LayerTone;
  fx: LayerFx;
  autotune: AutotuneSettings;
  volume: number;
  pan: number;
  muted: boolean;
  pocketShiftMs: number;
  autoPocketMs: number;
  tighten: number; // 0..100
  peaks: WaveformBucket[];
  markers: TightenMarker[];
  alignedCount: number;
  medianErrorBeforeMs: number | null;
  medianErrorAfterMs: number | null;
  tailWrapped: boolean;
  /** Original bar length at which this layer was recorded (retained even when tiled across a longer loop). */
  nativeBars: number;
}

interface InternalLayer extends LooperLayer {
  sampleRate: number;
  nativeRawBuffer: Float32Array; // lossless original base block at `nativeBars`
  rawBuffer: Float32Array; // tiled playback block matching part.bars
  processedBuffer: Float32Array;
  transientSamples: number[];
  printGen?: number;
  tuneGen?: number;
  /** Last autotune result, reused while its source and settings stay the same. */
  tuned?: { source: Float32Array; key: string; samples: Float32Array };
}

function nextSerialFromIds(ids: readonly string[], prefix: string, minValue: number): number {
  let max = minValue - 1;
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    const n = Number.parseInt(id.slice(prefix.length), 10);
    if (Number.isFinite(n) && n > max) max = n;
  }
  return max + 1;
}

export type SessionSaveState = "idle" | "saving" | "saved" | "error";

/** Tracks and parts taken out of the workspace, newest last, kept in memory until the session changes. */
type RemovedItem =
  | {
      kind: "track";
      partId: string;
      index: number;
      layer: InternalLayer;
      bars: number;
      barHistory: number[];
      bpm: number;
      beatsPerBar: number;
      blocks: ArrangementBlock[]; // the arrangement it was taken out of
      arranged: boolean;
    }
  | { kind: "part"; index: number; part: InternalPart; bpm: number; beatsPerBar: number };

const MAX_REMOVED_ITEMS = 8;

interface InternalPart {
  id: string;
  label: string;
  name: string;
  bars: number;
  repeats: number;
  groove: boolean;
  barHistory: number[]; // previous bar counts before manual x2 expansions (enables clean Undo / Restore!)
  layers: InternalLayer[];
}

function toPlaybackConfig(layer: InternalLayer): LayerPlaybackConfig {
  return {
    id: layer.id,
    samples: layer.processedBuffer,
    volume: layer.volume,
    pan: layer.pan,
    tone: layer.tone,
    fx: layer.fx,
    muted: layer.muted,
  };
}

export interface CalibrationStatus {
  running: boolean;
  beatsPlayed: number;
  totalBeats: number;
  heardCount: number;
  message: string;
}

export interface PendingCutState {
  endTimeS: number;
  endFrame: number;
  targetBars: number;
}

export interface TakeProgress {
  bar: number; // 1-based bar within current take
  beat: number; // 1-based beat within current bar
  cycle: number; // 1-based cycle (useful for multi-cycle overdubs)
  dynamic: boolean;
}

export interface LooperLayerPatch {
  name?: string;
  volume?: number;
  pan?: number;
  tone?: LayerTone;
  fx?: Partial<LayerFx>;
  autotune?: Partial<AutotuneSettings>;
  muted?: boolean;
  pocketShiftMs?: number;
  tighten?: number;
}

export interface LooperApi {
  phase: LooperPhase;
  bpm: number;
  beatsPerBar: number;
  barChoice: BarChoice;
  activeBars: number;
  totalBeats: number;
  startMode: StartMode;
  groove: GrooveStyle;
  grooveMuted: boolean;
  grooveGain: number;
  drumsPlaying: boolean;
  autoFadeClick: boolean;
  autoAlign: boolean;
  defaultTighten: number;
  monitor: boolean;
  monitorMode: MonitorMode;
  monitorSettings: MonitorSettings;
  monitorRuntimeState: MonitorRuntimeState;
  monitorPausedForMic: boolean;
  activeLiveRig: "guitar" | "vocal";
  pedalboard: PedalboardState;
  vocalboard: VocalBoardState;
  printPedals: boolean;
  roundTripMs: number;
  offsetTrimMs: number;
  latencyCalibrated: boolean;
  // Pickup-switch trigger & input channel state
  switchTrigger: boolean; // effective active state (auto-paused on laptop/room mics)
  switchTriggerMode: SwitchTriggerMode;
  switchInputKind: SwitchInputKind;
  switchSensitivity: SwitchSensitivity;
  inputChannel: InputChannelMode;
  switchFlashSerial: number;
  pendingCut: PendingCutState | null;
  // Tracks, Multi-Section Song Parts & Song Arrangement state
  layers: LooperLayer[];
  soloId: string | null;
  parts: SongPartSummary[];
  activePartId: string;
  queuedPartId: string | null;
  queuedRecordNew: boolean;
  partPlayMode: PartPlayMode;
  chainRepeatIndex: number;
  hasAnyLayers: boolean;
  arrangementMode: boolean;
  blocks: ArrangementBlock[];
  soloBlockId: string | null;
  canUndo: boolean;
  /** Name of the track or part that `restoreRemoved` would bring back, or null. */
  restorableName: string | null;
  baseLoopBars: number;
  canShrinkBars: boolean;
  statusNote: string;
  error: string;
  beat: BeatSignal;
  calibration: CalibrationStatus | null;
  // Local Loop Library state & management
  librarySessions: LoopSessionSummary[];
  activeSessionId: string | null;
  sessionName: string;
  sessionStarred: boolean;
  sessionSaveState: SessionSaveState;
  getPhase(): TransportPhase;
  getTakeProgress(): TakeProgress | null;
  getInputLevel(): number;
  getMonitorMeters(): MonitorMeters;
  setBpm(next: number): void;
  setBeatsPerBar(next: number): void;
  setBarChoice(next: BarChoice): void;
  setStartMode(next: StartMode): void;
  setGroove(next: GrooveStyle): void;
  setGrooveGain(next: number): void;
  toggleDrums(): void;
  toggleGrooveMute(): void;
  toggleAutoFadeClick(): void;
  toggleAutoAlign(): void;
  setDefaultTighten(percent: number): void;
  setOffsetTrimMs(ms: number): void;
  toggleMonitor(): void;
  setMonitorMode(mode: MonitorMode): void;
  updateMonitor(patch: MonitorSettingsPatch): void;
  wakeMonitor(): void;
  setMonitorOutputId(id: string): void;
  updatePedalboard(patch: PedalboardPatch): void;
  applyPedalPreset(presetId: string): void;
  resetPedalboard(): void;
  updateVocalboard(patch: VocalBoardPatch): void;
  applyVocalPreset(presetId: string): void;
  resetVocalboard(): void;
  togglePrintPedals(): void;
  toggleSwitchTrigger(): void;
  setSwitchSensitivity(next: SwitchSensitivity): void;
  setInputChannel(next: InputChannelMode): void;
  endTakeAtBar(): void;
  pedalPress(): void;
  togglePlayStop(): void;
  undoLayer(): void;
  restoreRemoved(): void;
  clearAll(): void;
  doubleLoopLength(): void;
  shrinkLoopLength(): void;
  updateLayer(id: string, patch: LooperLayerPatch): void;
  autoAlignLayer(id: string): void;
  toggleSolo(id: string): void;
  removeLayer(id: string): void;
  // Song Parts controls (multi-section looping: Verse / Chorus / Bridge + Chain A->B)
  selectPart(partId: string): void;
  startNewPart(): void;
  updatePart(partId: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  removePart(partId: string): void;
  setPartPlayMode(mode: PartPlayMode): void;
  // Arrangement controls
  setArrangementMode(enabled: boolean): void;
  autoBuildArrangement(): void;
  addBlock(name?: string): void;
  updateBlock(id: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  toggleBlockLayer(blockId: string, layerId: string): void;
  duplicateBlock(blockId: string): void;
  moveBlock(blockId: string, delta: -1 | 1): void;
  removeBlock(blockId: string): void;
  toggleSoloBlock(blockId: string): void;
  exportWav(): void;
  startCalibration(): void;
  cancelCalibration(): void;
  // Loop Library management actions
  renameCurrentSession(name: string): void;
  saveCurrentSessionNow(): void;
  saveSessionCopy(): void;
  newSession(): void;
  loadSavedSession(sessionId: string): void;
  renameSavedSession(sessionId: string, name: string): void;
  toggleStarSavedSession(sessionId: string): void;
  duplicateSavedSession(sessionId: string): void;
  deleteSavedSession(sessionId: string): void;
}

interface RecordingJob {
  kind: "first" | "overdub";
  partId: string;
  /** True when the end is dynamically determined by the player's switch flip / Space press. */
  dynamic: boolean;
  /** True only when started via raw On-Strum in Dynamic mode with groove off (needs BPM auto-detection). */
  unquantizedFree: boolean;
  startFrame: number; // AudioContext frame of Beat 1 of the recorded pass
  endFrame: number | null; // null while open-ended dynamic recording / overdubbing
  /** The player has already asked for this take to finish at the next bar line. */
  finishing?: boolean;
  loopSamples: number;
  baseLoopSamples: number; // Existing loop length for overdub cycle multiples
  totalBeats: number;
  bpm: number;
  bars: number;
  layerIndex: number;
  /** The take's first bars, made ready while recording so the loop can come round on Beat 1. */
  opening?: { bars: number; samples: Float32Array | null; lead: number }; // `lead`: samples before the beat
  /** Set once the opening is booked to play; the finished take keeps this track id. */
  openingLayerId?: string;
  reanchorOnFinish?: boolean;
  expandCycles?: number; // >1 when an overdub spanned multiple cycles of the base loop
}

const PRE_ROLL_S = 0.08;
const TAIL_WRAP_S = 0.32;
const STRUM_RMS_THRESHOLD = 0.018;
const DOUBLE_FLIP_WINDOW_MS = 750;
const SWITCH_GUARD_MS = 320;

export function useLooper(input: InputApi, initialBpm = 92, active = true): LooperApi {
  const engineRef = useRef<LooperAudioEngine | null>(null);
  if (!engineRef.current) engineRef.current = new LooperAudioEngine();
  const rigRef = useRef<LiveGuitarRig | null>(null);
  if (!rigRef.current) rigRef.current = new LiveGuitarRig();

  const tunerRef = useRef<Tuner | null>(null);
  if (!tunerRef.current) tunerRef.current = new Tuner();
  const tuningRef = useRef<Set<Promise<void>>>(new Set());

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

  // Pickup-switch trigger, input channel & pending cut state
  const [switchTriggerMode, setSwitchTriggerModeState] = useState<SwitchTriggerMode>(loadSwitchTriggerMode);
  const [switchSensitivity, setSwitchSensitivityState] = useState<SwitchSensitivity>(loadSwitchSensitivity);
  const [inputChannel, setInputChannelState] = useState<InputChannelMode>(loadInputChannelMode);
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

  const activeSessionIdRef = useRef<string | null>(null);
  const sessionCreatedAtRef = useRef<number>(Date.now());
  const sessionNameRef = useRef<string>("");
  const sessionStarredRef = useRef<boolean>(false);
  const dirtyAudioIdsRef = useRef<Set<string>>(new Set());
  const saveTimerRef = useRef<number | null>(null);
  const sessionLoadGenRef = useRef<number>(0);
  const hydratingRef = useRef<boolean>(false);
  const engineLayersSyncedRef = useRef<boolean>(true);
  const persistSessionFnRef = useRef<() => Promise<void>>(async () => undefined);

  const partsRef = useRef<InternalPart[]>([
    { id: "part-1", label: "A", name: "Verse", bars: 4, repeats: 1, groove: true, barHistory: [], layers: [] },
  ]);
  const partSerial = useRef(2);
  const activePartIdRef = useRef<string>("part-1");
  const queuedPartIdRef = useRef<string | null>(null);
  const queuedRecordNewRef = useRef<boolean>(false);
  const partPlayModeRef = useRef<PartPlayMode>("loop-part");
  const chainRepeatIndexRef = useRef<number>(0);
  const scheduledSwapTimeRef = useRef<number>(-1);
  const drumsPlayingRef = useRef<boolean>(false);
  const internalLayers = useRef<InternalLayer[]>([]);
  const layerSerial = useRef(1);
  const phaseRef = useRef<LooperPhase>(phase);
  phaseRef.current = phase;
  const pendingCutRef = useRef<PendingCutState | null>(pendingCut);
  pendingCutRef.current = pendingCut;
  const jobRef = useRef<RecordingJob | null>(null);
  const pollTimer = useRef<number | null>(null);
  const tailTimers = useRef<Set<number>>(new Set());
  const armedStrumSince = useRef<number>(0);
  const lastSwitchActionAt = useRef<number>(0);
  const lastPlayFlipAt = useRef<number>(0);
  const lastKeydownAt = useRef<number>(0);
  const calibCleanup = useRef<(() => void) | null>(null);

  const settingsRef = useRef({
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
    monitorSettings,
    pedalboard,
    vocalboard,
    printPedals,
    arrangementMode,
    blocks,
    soloBlockId,
  });
  settingsRef.current = {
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
    monitorSettings,
    pedalboard,
    vocalboard,
    printPedals,
    arrangementMode,
    blocks,
    soloBlockId,
  };

  const savingRef = useRef<Promise<boolean> | null>(null);
  const unsavedWarned = useRef(false);
  const leaveTurn = useRef(0);
  const aliveRef = useRef(true);
  const removedRef = useRef<RemovedItem[]>([]);
  const [restorableName, setRestorableName] = useState<string | null>(null);

  const setRemoved = useCallback((items: RemovedItem[]) => {
    removedRef.current = items.slice(-MAX_REMOVED_ITEMS);
    const last = removedRef.current[removedRef.current.length - 1];
    setRestorableName(!last ? null : last.kind === "track" ? last.layer.name : last.part.name);
  }, []);

  const rememberRemovedTrack = useCallback(
    (part: InternalPart, layer: InternalLayer) => {
      const { bpm: atBpm, beatsPerBar: atMeter, blocks: atBlocks, arrangementMode: arranged } = settingsRef.current;
      setRemoved([
        ...removedRef.current,
        {
          kind: "track",
          partId: part.id,
          index: part.layers.indexOf(layer),
          layer,
          bars: part.bars,
          barHistory: [...part.barHistory],
          bpm: atBpm,
          beatsPerBar: atMeter,
          blocks: atBlocks,
          arranged,
        },
      ]);
    },
    [setRemoved],
  );

  /** A new first take sets its own length (and, in an empty workspace, tempo), so older removals no longer fit. */
  const forgetRemovedBefore = useCallback(
    (partId: string) => {
      const workspaceEmpty = partsRef.current.every((p) => p.layers.length === 0);
      setRemoved(workspaceEmpty ? [] : removedRef.current.filter((r) => r.kind === "part" || r.partId !== partId));
    },
    [setRemoved],
  );

  const getActivePart = useCallback((): InternalPart => {
    return partsRef.current.find((p) => p.id === activePartIdRef.current) ?? partsRef.current[0];
  }, []);

  const hasAnyRecordedLayers = useCallback((): boolean => {
    return partsRef.current.some((p) => p.layers.length > 0);
  }, []);

  const syncPublicLayers = useCallback(() => {
    // Keep part letters cleanly ordered A, B, C... and keep internalLayers synced to the active part!
    for (let i = 0; i < partsRef.current.length; i++) {
      partsRef.current[i].label = partLetter(i);
    }
    const active = partsRef.current.find((p) => p.id === activePartIdRef.current) ?? partsRef.current[0];
    internalLayers.current = active ? active.layers : [];
    setLayers(
      internalLayers.current.map(
        ({ nativeRawBuffer: _nr, rawBuffer: _r, processedBuffer: _p, transientSamples: _t, printGen: _g, tuneGen: _tg, tuned: _td, ...pub }) => pub,
      ),
    );
    setParts(
      partsRef.current.map((p) => ({
        id: p.id,
        label: p.label,
        name: p.name,
        bars: p.bars,
        repeats: p.repeats,
        groove: p.groove,
        layerCount: p.layers.length,
        layerNames: p.layers.map((l) => l.name),
        hasAudio: p.layers.length > 0,
      })),
    );
  }, []);

  const clearTailTimers = useCallback(() => {
    for (const id of tailTimers.current) window.clearTimeout(id);
    tailTimers.current.clear();
  }, []);

  const clearPoll = useCallback(() => {
    if (pollTimer.current !== null) {
      window.clearInterval(pollTimer.current);
      pollTimer.current = null;
    }
  }, []);

  const clearPendingSaveTimer = useCallback(() => {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }, []);

  /** Persist the active multi-part loop session to localStorage index + IndexedDB audio store. */
  const persistActiveSession = useCallback(
    async (opts?: { forceNewId?: boolean; overrideName?: string }): Promise<boolean> => {
      if (hydratingRef.current || !hasAnyRecordedLayers()) return true;
      const now = Date.now();
      const s = settingsRef.current;
      let id = opts?.forceNewId ? newLoopSessionId() : activeSessionIdRef.current;
      let createdAt = opts?.forceNewId ? now : sessionCreatedAtRef.current;
      let starred = opts?.forceNewId ? false : sessionStarredRef.current;
      if (!id) {
        id = newLoopSessionId();
        createdAt = now;
        starred = false;
      }
      const rawName = opts?.overrideName ?? sessionNameRef.current;
      const name = rawName.trim().slice(0, 48) || defaultLoopSessionName(s.bpm, now);

      activeSessionIdRef.current = id;
      sessionCreatedAtRef.current = createdAt;
      sessionNameRef.current = name;
      sessionStarredRef.current = starred;
      setActiveSessionIdState(id);
      setSessionNameState(name);
      setSessionStarredState(starred);
      saveActiveLoopSessionId(id);

      const audioMap = new Map<string, { sampleRate: number; samples: Float32Array }>();
      const storedParts: StoredLoopPart[] = partsRef.current.map((p) => ({
        id: p.id,
        label: p.label,
        name: p.name,
        bars: p.bars,
        repeats: p.repeats,
        groove: p.groove,
        barHistory: [...p.barHistory],
        layers: p.layers.map<StoredLoopLayer>((l) => {
          audioMap.set(l.id, { sampleRate: l.sampleRate, samples: l.nativeRawBuffer });
          return {
            id: l.id,
            name: l.name,
            tone: l.tone,
            fx: { ...l.fx },
            autotune: { ...l.autotune },
            volume: l.volume,
            pan: l.pan,
            muted: l.muted,
            pocketShiftMs: l.pocketShiftMs,
            autoPocketMs: l.autoPocketMs,
            tighten: l.tighten,
            peaks: l.peaks,
            tailWrapped: l.tailWrapped,
            nativeBars: l.nativeBars,
            sampleRate: l.sampleRate,
            nativeSampleCount: l.nativeRawBuffer.length,
          };
        }),
      }));

      const snapshot: StoredLoopSession = {
        version: 1,
        id,
        name,
        createdAt,
        updatedAt: now,
        starred,
        bpm: s.bpm,
        beatsPerBar: s.beatsPerBar,
        barChoice: s.barChoice,
        groove: s.groove,
        grooveMuted: s.grooveMuted,
        grooveGain: s.grooveGain,
        activePartId: activePartIdRef.current,
        partPlayMode: partPlayModeRef.current,
        parts: storedParts,
        byteSize: 0,
      };

      const dirtySnapshot = opts?.forceNewId ? undefined : new Set(dirtyAudioIdsRef.current);
      dirtyAudioIdsRef.current.clear();

      setSessionSaveState("saving");
      const saving = saveLoopSession(snapshot, audioMap, dirtySnapshot);
      savingRef.current = saving;
      const ok = await saving;
      if (savingRef.current === saving) savingRef.current = null;
      if (!ok && dirtySnapshot) {
        for (const lid of dirtySnapshot) dirtyAudioIdsRef.current.add(lid);
      }
      setLibrarySessions(loadLoopLibraryIndex());
      if (ok) unsavedWarned.current = false;
      if (activeSessionIdRef.current === id) {
        setSessionSaveState(ok ? "saved" : "error");
      }
      return ok;
    },
    [hasAnyRecordedLayers],
  );
  persistSessionFnRef.current = async () => void (await persistActiveSession());

  const scheduleAutoSave = useCallback(
    (immediate = false) => {
      if (hydratingRef.current || !hasAnyRecordedLayers()) return;
      unsavedWarned.current = false; // something new to lose: ask again before dropping it
      clearPendingSaveTimer();
      setSessionSaveState("saving");
      if (immediate) {
        void persistActiveSession();
        return;
      }
      saveTimerRef.current = window.setTimeout(() => {
        saveTimerRef.current = null;
        void persistActiveSession();
      }, 450);
    },
    [clearPendingSaveTimer, hasAnyRecordedLayers, persistActiveSession],
  );

  /** Give a track its audio: remember it, draw it, and play it if its part is the one on stage. */
  const putLayerAudio = useCallback((layer: InternalLayer, samples: Float32Array) => {
    layer.processedBuffer = samples;
    layer.peaks = computeWaveformPeaks(samples, 140);
    const host = partsRef.current.find((p) => p.layers.includes(layer));
    if (host?.id === activePartIdRef.current) engineRef.current?.upsertLayer(toPlaybackConfig(layer));
  }, []);

  /**
   * Autotune `timed` (the track after timing correction) in the background. Until it is ready the track goes
   * on with what it was playing, or plays untuned if it is new or has changed length.
   */
  const tuneLayer = useCallback(
    (layer: InternalLayer, timed: Float32Array, sr: number) => {
      const engine = engineRef.current;
      const tuner = tunerRef.current;
      if (!engine || !tuner) return;
      // Without timing correction the recorded block is tuned once and repeated, however long the loop gets
      const whole = timed !== layer.rawBuffer;
      const source = whole ? timed : layer.nativeRawBuffer;
      const key = JSON.stringify(layer.autotune);
      const fill = (samples: Float32Array) =>
        whole ? samples : tileNativeBlock(samples, layer.nativeBars, Math.round((timed.length / source.length) * layer.nativeBars));
      if (layer.tuned?.source === source && layer.tuned.key === key) {
        putLayerAudio(layer, fill(layer.tuned.samples));
        return;
      }
      const gen = layer.tuneGen ?? 0;
      let waiting = true;
      const openingLeft = engine.openingLeftS(layer.id);
      if (openingLeft !== null) {
        const timerId = window.setTimeout(() => {
          tailTimers.current.delete(timerId);
          if (waiting && layer.tuneGen === gen && engine.openingLeftS(layer.id) !== null) putLayerAudio(layer, timed);
        }, Math.max(0, (openingLeft - 0.3) * 1000));
        tailTimers.current.add(timerId);
      } else if (!engine.hasLayer(layer.id) || layer.processedBuffer.length !== timed.length) {
        putLayerAudio(layer, timed);
      }
      const job = tuner.tune(layer.id, source, sr, layer.autotune).then((samples) => {
        waiting = false;
        tuningRef.current.delete(job);
        if (!samples || layer.tuneGen !== gen) return;
        layer.tuned = { source, key, samples };
        putLayerAudio(layer, fill(samples));
        syncPublicLayers();
      });
      tuningRef.current.add(job);
    },
    [putLayerAudio, syncPublicLayers],
  );

  /** Hydrate a saved LoopSession from IndexedDB into the live looper workspace (always lands cleanly in stopped/empty state). */
  const applyLoadedSession = useCallback(
    (loaded: LoadedLoopSession, isAutoResume: boolean) => {
      const engine = engineRef.current;
      if (!engine) return;
      hydratingRef.current = true;
      clearPendingSaveTimer();
      clearPoll();
      clearTailTimers();
      jobRef.current = null;
      engine.stopTransport();
      engine.endCaptureRetention();
      engine.setCountOutBoundary(null);
      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
      setPendingCut(null);
      setBeat(IDLE_BEAT);

      const { session, audioByLayerId } = loaded;
      const targetSr = engine.sampleRate;
      const clampedBpm = clampToolBpm(session.bpm);
      const clampedMeter = Math.max(2, Math.min(7, Math.round(session.beatsPerBar)));

      const restoredParts: InternalPart[] = [];
      const allLayerIds: string[] = [];
      const allPartIds: string[] = [];

      for (let pi = 0; pi < session.parts.length; pi++) {
        const sp = session.parts[pi];
        allPartIds.push(sp.id);
        const clampedBars = clampLoopBars(sp.bars);
        const partTotalBeats = clampedBars * clampedMeter;
        const restoredLayers: InternalLayer[] = [];

        for (let li = 0; li < sp.layers.length; li++) {
          const sl = sp.layers[li];
          const audio = audioByLayerId.get(sl.id);
          if (!audio || audio.samples.length === 0) continue;
          allLayerIds.push(sl.id);

          const nativeRaw = resampleLoopBuffer(audio.samples, audio.sampleRate, targetSr);
          const nativeBars = clampLoopBars(sl.nativeBars || clampedBars);
          const rawBuffer = tileNativeBlock(nativeRaw, nativeBars, clampedBars);

          let processedBuffer: Float32Array = rawBuffer;
          let markers: TightenMarker[] = [];
          let alignedCount = 0;
          let medianErrorBeforeMs: number | null = null;
          let medianErrorAfterMs: number | null = null;
          let transientSamples: number[] = [];

          if (sl.tighten > 0 || sl.pocketShiftMs !== 0) {
            const ref = li === 0 ? undefined : restoredLayers[0]?.transientSamples.length >= 2 ? restoredLayers[0].transientSamples : undefined;
            const res = tightenLoopGroove(rawBuffer, targetSr, partTotalBeats, {
              pocketShiftMs: sl.pocketShiftMs,
              tighten: sl.tighten / 100,
              subdivision: 2,
              referenceTransients: ref,
            });
            processedBuffer = res.buffer;
            markers = res.markers;
            alignedCount = res.alignedCount;
            medianErrorBeforeMs = res.medianErrorBeforeMs;
            medianErrorAfterMs = res.medianErrorAfterMs;
            transientSamples = detectLoopTransients(processedBuffer, targetSr, { loops: true }).map((t) => t.sample);
          }

          restoredLayers.push({
            id: sl.id,
            name: sl.name,
            tone: sl.tone,
            fx: { ...sl.fx },
            autotune: { ...sl.autotune },
            volume: sl.volume,
            pan: sl.pan,
            muted: sl.muted,
            pocketShiftMs: sl.pocketShiftMs,
            autoPocketMs: sl.autoPocketMs,
            tighten: sl.tighten,
            peaks: sl.peaks.length > 0 ? sl.peaks : computeWaveformPeaks(processedBuffer, 140),
            markers,
            alignedCount,
            medianErrorBeforeMs,
            medianErrorAfterMs,
            tailWrapped: sl.tailWrapped,
            nativeBars,
            sampleRate: targetSr,
            nativeRawBuffer: nativeRaw,
            rawBuffer,
            processedBuffer,
            transientSamples,
          });
        }

        restoredParts.push({
          id: sp.id,
          label: partLetter(pi),
          name: sp.name || defaultPartName(pi),
          bars: clampedBars,
          repeats: clampPartRepeats(sp.repeats),
          groove: sp.groove,
          barHistory: Array.isArray(sp.barHistory) ? [...sp.barHistory] : [],
          layers: restoredLayers,
        });
      }

      if (restoredParts.length === 0) {
        restoredParts.push({
          id: "part-1",
          label: "A",
          name: "Verse",
          bars: 4,
          repeats: 1,
          groove: true,
          barHistory: [],
          layers: [],
        });
      }

      partSerial.current = nextSerialFromIds(allPartIds, "part-", restoredParts.length + 1);
      layerSerial.current = nextSerialFromIds(allLayerIds, "layer-", allLayerIds.length + 1);

      partsRef.current = restoredParts;
      const activePart = restoredParts.find((p) => p.id === session.activePartId) ?? restoredParts[0];
      activePartIdRef.current = activePart.id;
      setActivePartIdState(activePart.id);
      queuedPartIdRef.current = null;
      queuedRecordNewRef.current = false;
      setQueuedPartIdState(null);
      setQueuedRecordNewState(false);
      partPlayModeRef.current = session.partPlayMode;
      setPartPlayModeState(session.partPlayMode);
      chainRepeatIndexRef.current = 0;
      setChainRepeatIndex(0);
      scheduledSwapTimeRef.current = -1;

      setBpmState(clampedBpm);
      setBeatsPerBarState(clampedMeter);
      setBarChoiceState(session.barChoice);
      setActiveBars(activePart.bars);
      setGrooveState(session.groove);
      setGrooveMuted(session.grooveMuted);
      setGrooveGainState(session.grooveGain);
      setSoloId(null);
      setBlocks([]);
      setArrangementModeState(false);
      setSoloBlockId(null);

      activeSessionIdRef.current = session.id;
      sessionCreatedAtRef.current = session.createdAt;
      sessionNameRef.current = session.name;
      sessionStarredRef.current = session.starred;
      dirtyAudioIdsRef.current.clear();
      setRemoved([]);
      setActiveSessionIdState(session.id);
      setSessionNameState(session.name);
      setSessionStarredState(session.starred);
      setSessionSaveState("saved");
      saveActiveLoopSessionId(session.id);

      const first = activePart.layers[0];
      if (first) {
        engine.loadPartLayers(activePart.layers.map(toPlaybackConfig), {
          bpm: clampedBpm,
          beatsPerBar: clampedMeter,
          totalBeats: activePart.bars * clampedMeter,
          loopSamples: first.rawBuffer.length,
          grooveAllowed: session.partPlayMode === "chain" ? activePart.groove : true,
        });
        // Mark false so pressing Play/Export after a cold page load always re-syncs once AudioContext is initialized!
        engineLayersSyncedRef.current = false;
      } else {
        engine.clearLayers();
        engineLayersSyncedRef.current = true;
      }

      for (const p of restoredParts) {
        for (const l of p.layers) {
          if (l.autotune.amount > 0) tuneLayer(l, l.processedBuffer, targetSr);
        }
      }
      syncPublicLayers();
      setPhase(activePart.layers.length > 0 ? "stopped" : "empty");
      const recParts = restoredParts.filter((p) => p.layers.length > 0).length;
      const totalTracks = restoredParts.reduce((sum, p) => sum + p.layers.length, 0);
      setStatusNote(
        `${isAutoResume ? "Resumed" : "Loaded"} "${session.name}" (${clampedBpm} BPM · ${recParts} ${recParts === 1 ? "part" : "parts"} · ${totalTracks} ${totalTracks === 1 ? "track" : "tracks"}).`,
      );
      hydratingRef.current = false;
    },
    [clearPendingSaveTimer, clearPoll, clearTailTimers, setRemoved, syncPublicLayers, tuneLayer],
  );

  // Keep engine groove settings synced.
  useEffect(() => {
    engineRef.current?.setGroove(groove, grooveMuted, grooveGain);
  }, [groove, grooveMuted, grooveGain]);

  // Keep engine switch detection gate, sensitivity & capture channel synced.
  useEffect(() => {
    engineRef.current?.setSwitchDetectionEnabled(switchTrigger);
  }, [switchTrigger]);

  useEffect(() => {
    engineRef.current?.setSwitchSensitivity(switchSensitivity);
  }, [switchSensitivity]);

  useEffect(() => {
    engineRef.current?.setInputChannelMode(inputChannel);
  }, [inputChannel]);

  // Suppress accidental mechanical keyboard clicks from triggering switch detection while typing.
  useEffect(() => {
    const onKey = () => {
      lastKeydownAt.current = performance.now();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // Keep engine arrangement mode & blocks synced.
  useEffect(() => {
    engineRef.current?.setArrangement({
      enabled: arrangementMode,
      blocks,
      soloBlockId,
    });
  }, [arrangementMode, blocks, soloBlockId]);

  // Keep engine beat notifications bridged to PracticeAtmosphere / PoolRoom.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    let serial = 0;
    engine.setBeatListener(({ index, counting, countOut }) => {
      serial++;
      setBeat({
        active: true,
        serial,
        index,
        beats: settingsRef.current.beatsPerBar,
        counting: counting || countOut,
      });
    });
    return () => engine.setBeatListener(null);
  }, []);

  // Attach shared microphone stream automatically when listening.
  const inputReady = input.status === "listening" && !input.paused;
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (active && inputReady) {
      const stream = input.stream?.() ?? null;
      if (stream) {
        void engine.attachInputStream(stream).then((ok) => {
          if (ok) setCalibRevision((r) => r + 1);
        });
      }
    } else if (!active) {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void persistSessionFnRef.current();
      }
      engine.stopTransport();
      engine.setMonitor(false);
      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
    }
  }, [active, inputReady, input]);

  // Refresh saved Loop Library & auto-resume the last active session on mount (non-destructive if user already started recording).
  const autoResumeAttemptedRef = useRef(false);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let resumePending = false;
    void listLoopSessions().then((list) => {
      if (!cancelled) setLibrarySessions(list);
    });
    if (!autoResumeAttemptedRef.current) {
      autoResumeAttemptedRef.current = true;
      const lastId = loadActiveLoopSessionId();
      if (lastId && phaseRef.current === "empty" && !hasAnyRecordedLayers()) {
        const gen = ++sessionLoadGenRef.current;
        resumePending = true;
        void loadLoopSession(lastId).then((loaded) => {
          resumePending = false;
          if (cancelled || sessionLoadGenRef.current !== gen) return;
          if (phaseRef.current !== "empty" || hasAnyRecordedLayers()) return;
          if (!loaded) {
            saveActiveLoopSessionId(null);
            return;
          }
          applyLoadedSession(loaded, true);
        }).catch(() => { resumePending = false; }); // reported where it failed; the loop stays the one to open next time
      }
    }
    return () => {
      cancelled = true;
      // Interrupted mid-load (StrictMode mounts twice in development): let the next run resume instead.
      if (resumePending) autoResumeAttemptedRef.current = false;
    };
  }, [active, applyLoadedSession, hasAnyRecordedLayers]);

  // Subscribe to live monitor AudioContext state changes (active / standby / suspended / off).
  useEffect(() => {
    const rig = rigRef.current;
    if (!rig) return;
    rig.setStateListener(setMonitorRuntimeState);
    return () => rig.setStateListener(null);
  }, []);

  // Drive ultra-low-latency live headphone monitor (Guitar FX & Vocal FX) on dedicated interactive AudioContext.
  useEffect(() => {
    const rig = rigRef.current;
    if (!rig) return;
    const isRecPhase =
      phase === "armed-strum" ||
      phase === "count-in" ||
      phase === "recording" ||
      phase === "armed-overdub" ||
      phase === "overdubbing";
    const rigActive = active && inputReady && effectiveMonitorMode !== "off";
    const rigMuted = effectiveMonitorMode === "rec" ? !isRecPhase : false;
    const stream = rigActive ? (input.stream?.() ?? null) : null;
    // Keep Tone's slow playback monitor disabled so LiveGuitarRig is the sole low-latency monitor.
    engineRef.current?.setMonitor(false);
    rig.configure({
      stream,
      active: rigActive,
      muted: rigMuted,
      state: pedalboard,
      vocalState: vocalboard,
      monitor: effectiveMonitorSettings,
      bpm,
      channelMode: inputChannel,
      outputId: monitorOutputId,
    });
  }, [
    active,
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
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
        void persistSessionFnRef.current();
      }
      clearPoll();
      clearTailTimers();
      calibCleanup.current?.();
      tunerRef.current?.dispose();
      rigRef.current?.dispose();
      engineRef.current?.dispose();
    };
  }, [clearPoll, clearTailTimers]);

  /** Reference transients from Layer 1 so overdubs lock to the player's own human pocket. */
  const referenceTransients = useCallback((excludeId?: string): number[] | undefined => {
    const first = internalLayers.current[0];
    if (!first || first.id === excludeId) return undefined;
    return first.transientSamples.length >= 2 ? first.transientSamples : undefined;
  }, []);

  /** Re-process a layer non-destructively from its raw take (timing + optional vocal autotune) and hot-swap onto the audio engine. */
  const processAndPushLayer = useCallback(
    (layer: InternalLayer, totalBeatsCount: number, isLayerOne: boolean) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      layer.tuneGen = (layer.tuneGen ?? 0) + 1;
      layer.markers = [];
      layer.alignedCount = 0;
      layer.medianErrorBeforeMs = null;
      layer.medianErrorAfterMs = null;
      layer.transientSamples = [];

      let buf: Float32Array = layer.rawBuffer;
      if (layer.tighten > 0 || layer.pocketShiftMs !== 0) {
        const ref = isLayerOne ? undefined : referenceTransients(layer.id);
        const res = tightenLoopGroove(layer.rawBuffer, sr, totalBeatsCount, {
          pocketShiftMs: layer.pocketShiftMs,
          tighten: layer.tighten / 100,
          subdivision: 2,
          referenceTransients: ref,
        });
        buf = res.buffer;
        layer.markers = res.markers;
        layer.alignedCount = res.alignedCount;
        layer.medianErrorBeforeMs = res.medianErrorBeforeMs;
        layer.medianErrorAfterMs = res.medianErrorAfterMs;
        layer.transientSamples = detectLoopTransients(buf, sr, { loops: true }).map((t) => t.sample);
      }
      if (layer.autotune.amount > 0) tuneLayer(layer, buf, sr);
      else putLayerAudio(layer, buf);
    },
    [putLayerAudio, referenceTransients, tuneLayer],
  );

  /** Ensure audio context & shared mic stream are open before recording. */
  const prepareForRecording = useCallback(async (): Promise<boolean> => {
    setError("");
    const engine = engineRef.current;
    if (!engine) return false;
    try {
      await engine.init();
      if (input.status !== "listening" || input.paused) {
        await input.start();
      }
      const stream = input.stream?.() ?? null;
      if (!stream) {
        setError("Enable your guitar input below before recording.");
        return false;
      }
      const ok = await engine.attachInputStream(stream);
      if (!ok) {
        setError("Could not attach the audio input to the looper.");
        return false;
      }
      return true;
    } catch {
      setError("Audio could not start. Click Record once more.");
      return false;
    }
  }, [input]);

  /** Name, tone, effects and place in the mix a new take gets from the current input and pedals. */
  const takeSound = useCallback((layerIndex: number, part: InternalPart) => {
    const snap = settingsRef.current;
    const mix = defaultLayerMix(layerIndex);
    const isVoice = snap.inputChannel === "ch2" || snap.monitorSettings.rigTarget === "vocal";
    const baked = snap.printPedals && (isVoice ? hasVocalProcessing(snap.vocalboard) : hasPedalProcessing(snap.pedalboard));
    const prints = baked && snap.monitorSettings.fxMix > 1;
    // The tone strip stays transparent ("clean") on a printed guitar, so the track sounds as it did in the headphones.
    const tone: LayerTone = isVoice ? "voice" : baked ? "clean" : mix.tone;
    const fx: LayerFx = isVoice
      ? baked
        ? printedVocalFx(snap.vocalboard, snap.monitorSettings.fxMix / 100)
        : defaultLayerFx("voice")
      : baked
        ? printedTrackFx(snap.pedalboard, snap.monitorSettings.fxMix / 100)
        : { ...mix.fx };
    return {
      prints,
      name: isVoice ? (part.layers.some((l) => l.name === "Voice") ? `Voice ${layerIndex + 1}` : "Voice") : mix.name,
      tone,
      fx,
      autotune: isVoice ? { ...snap.vocalboard.pitch } : defaultAutotuneSettings(),
      volume: mix.volume,
      pan: isVoice ? 0 : mix.pan,
      print: async (dry: Float32Array, sr: number, atBpm: number, loops = true): Promise<Float32Array> => {
        if (!prints) return dry;
        const wet = isVoice
          ? await renderVocalBoardOffline(dry, sr, snap.vocalboard, atBpm, loops)
          : await renderPedalboardOffline(dry, sr, snap.pedalboard, atBpm, loops);
        return blendDryWet(dry, wet, snap.monitorSettings.fxMix, 0.92);
      },
    };
  }, []);

  /**
   * While a take is still being recorded: get its first bars ready with their effects, and book them for the
   * loop's Beat 1 as soon as the end is known. Called on every recording poll.
   */
  const followOpening = useCallback(
    (job: RecordingJob, latencyFrames: number) => {
      const engine = engineRef.current;
      if (!engine || job.unquantizedFree) return;
      const sr = engine.sampleRate;
      const barFrames = Math.round((60 / job.bpm) * settingsRef.current.beatsPerBar * sr);
      const recorded = engine.capturedUntil - job.startFrame - latencyFrames;
      const part = partsRef.current.find((p) => p.id === job.partId) ?? getActivePart();

      // Most of a bar covers the wait for the rest of a short take; a long one needs more time for its effects
      const bars = [4, 1.5, 0.7].find((b) => recorded >= barFrames * b) ?? 0;
      if (bars > (job.opening?.bars ?? 0)) {
        const opening = { bars, samples: job.opening?.samples ?? null, lead: job.opening?.lead ?? 0 };
        job.opening = opening;
        const pre = Math.round(PRE_ROLL_S * sr);
        const frames = Math.round(barFrames * bars);
        const from = job.startFrame + latencyFrames - pre;
        const captured = declickSwitchFrames(
          engine.extractFrames(from, pre + frames),
          sr,
          engine.getSwitchFramesInRange(from, pre + frames),
        );
        const lead = earlyPickSamples(captured, sr, pre);
        const dry = cleanRawLoopTake(captured, sr, settingsRef.current.monitorSettings.inputGainDb, false).slice(pre - lead);
        const fade = Math.min(frames, Math.round(0.02 * sr));
        for (let i = 0; i < fade; i++) dry[dry.length - 1 - i] *= i / fade;
        for (let i = 0; i < lead && i < 96; i++) dry[i] *= i / 96;
        const sound = takeSound(job.layerIndex, part);
        void sound
          .print(dry, sr, job.bpm, false)
          .then((printed) => {
            const newest = job.opening;
            if (newest && newest !== opening) {
              // A longer opening is on its way already. Until it is ready this one can stand in, but its
              // tuning must not take the other's place in the queue.
              if (!newest.samples) { newest.samples = printed; newest.lead = lead; }
              return null;
            }
            opening.samples = printed;
            opening.lead = lead;
            return sound.autotune.amount > 0 ? tunerRef.current?.tune("opening", printed, sr, sound.autotune) : null;
          })
          .then((tuned) => {
            if (tuned) opening.samples = tuned;
          });
      }

      const until = job.endFrame === null ? Infinity : job.endFrame - engine.currentFrame;
      if (until > sr || until <= 0 || job.openingLayerId || !job.opening?.samples) return;
      const id = `layer-${layerSerial.current}`;
      const { tone, fx, volume, pan } = takeSound(job.layerIndex, part);
      const booked = engine.queueTakeStart({ id, samples: job.opening.samples, tone, fx, volume, pan, muted: false }, job.startFrame + job.loopSamples - job.opening.lead);
      if (!booked) return;
      layerSerial.current++;
      job.openingLayerId = id;
    },
    [getActivePart, takeSound],
  );

  /** Finalize a completed Layer 1 or Overdub take (including multi-cycle expansion & switch de-clicking). */
  const finalizeJob = useCallback(
    (job: RecordingJob) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settingsRef.current.offsetTrimMs);
      const latencyFrames = Math.round((latencyMs / 1000) * sr);
      const preFrames = Math.round(PRE_ROLL_S * sr);
      const tailFrames = Math.round(TAIL_WRAP_S * sr);

      engine.setCountOutBoundary(null);
      setPendingCut(null);

      // If an overdub spanned multiple cycles of the existing loop (e.g., 8 or 16 bars over a 4-bar riff),
      // tile every existing track FROM its retained `nativeRawBuffer` so undoing the overdub restores the base loop losslessly!
      const targetPart = partsRef.current.find((p) => p.id === job.partId) ?? getActivePart();
      if (job.kind === "first") forgetRemovedBefore(targetPart.id);
      const expandCycles = job.kind === "overdub" ? Math.max(1, job.expandCycles ?? 1) : 1;
      if (expandCycles > 1 && targetPart.layers.length > 0) {
        for (const existing of targetPart.layers) {
          existing.rawBuffer = tileNativeBlock(existing.nativeRawBuffer, existing.nativeBars, job.bars);
        }
        targetPart.bars = job.bars;
        targetPart.barHistory = [];
        setActiveBars(job.bars);
        engine.reanchorLoop({
          bpm: job.bpm,
          beatsPerBar: settingsRef.current.beatsPerBar,
          totalBeats: job.totalBeats,
          loopSamples: job.loopSamples,
          cycleStartTime: job.startFrame / sr,
        });
        for (let i = 0; i < targetPart.layers.length; i++) {
          processAndPushLayer(targetPart.layers[i], job.totalBeats, i === 0);
        }
      }

      const extractOrigin = job.startFrame + latencyFrames - preFrames;
      const buildRaw = (includeTail: boolean) => {
        const extraTail = includeTail ? tailFrames : Math.round(0.03 * sr);
        const rawLen = preFrames + job.loopSamples + extraTail;
        let captured = engine.extractFrames(extractOrigin, rawLen);
        // Automatically erase any electrical pickup-switch impulse captured during the take or ring-out tail.
        const clicks = engine.getSwitchFramesInRange(extractOrigin, rawLen);
        if (clicks.length > 0) {
          captured = declickSwitchFrames(captured, sr, clicks);
        }
        const wrapped = wrapLoopBuffer(captured, sr, preFrames, job.loopSamples, {
          tailMs: includeTail ? TAIL_WRAP_S * 1000 : 25,
          seamMs: 12,
        });
        // Unity-matched clean take with live monitor inputGainDb — ZERO +11 dB distortion boost!
        return cleanRawLoopTake(wrapped, sr, settingsRef.current.monitorSettings.inputGainDb);
      };

      const alreadyPastTail =
        job.endFrame !== null &&
        engine.currentFrame >= job.endFrame + latencyFrames + tailFrames + 128;

      // Build ONCE with the full natural ring-out tail if it's already in the capture buffer!
      const rawImmediate = buildRaw(alreadyPastTail);
      // The take is built once more when its ring-out is in; an overdub armed meanwhile must not free its audio
      if (!alreadyPastTail) engine.holdCapture(extractOrigin, latencyMs / 1000 + 3);
      engine.endCaptureRetention();

      const snap = settingsRef.current;
      const sound = takeSound(job.layerIndex, targetPart);
      const id = job.openingLayerId ?? `layer-${layerSerial.current++}`;
      const isLayerOne = job.kind === "first";
      const ref = isLayerOne ? undefined : referenceTransients();
      // Never shift Layer 1 off the player's Beat 1; only auto-pocket overdubs when Auto-Align is explicitly enabled.
      const pocket = snap.autoAlign && !isLayerOne
        ? estimatePocketShift(rawImmediate, sr, job.totalBeats, { referenceTransients: ref })
        : { shiftSamples: 0, shiftMs: 0, matchedCount: 0, medianScatterMs: 0 };

      const layer: InternalLayer = {
        id,
        name: sound.name,
        tone: sound.tone,
        fx: sound.fx,
        autotune: sound.autotune,
        volume: sound.volume,
        pan: sound.pan,
        muted: false,
        pocketShiftMs: pocket.shiftMs,
        autoPocketMs: pocket.shiftMs,
        tighten: snap.autoAlign ? snap.defaultTighten : 0,
        peaks: [],
        markers: [],
        alignedCount: 0,
        medianErrorBeforeMs: null,
        medianErrorAfterMs: null,
        tailWrapped: alreadyPastTail,
        nativeBars: job.bars,
        sampleRate: sr,
        nativeRawBuffer: rawImmediate,
        rawBuffer: rawImmediate,
        processedBuffer: rawImmediate,
        transientSamples: [],
      };

      targetPart.layers = [...targetPart.layers, layer];
      if (isLayerOne) targetPart.bars = job.bars;
      // Recording at the current expanded bar length commits any prior manual x2 step.
      targetPart.barHistory = [];
      internalLayers.current = targetPart.layers;
      engineLayersSyncedRef.current = true;
      dirtyAudioIdsRef.current.add(id);
      setBlocks((prev) => addLayerToArrangement(prev, id));

      if (isLayerOne && job.reanchorOnFinish) {
        setActiveBars(job.bars);
        // Keeping cycleStartTime = job.startFrame / sr starts playback IMMEDIATELY at the exact live beat position!
        engine.reanchorLoop({
          bpm: job.bpm,
          beatsPerBar: settingsRef.current.beatsPerBar,
          totalBeats: job.totalBeats,
          loopSamples: job.loopSamples,
          cycleStartTime: job.startFrame / sr,
        });
      }

      /** Hand a take over once: with its effects if they are printed, never dry first and changed a moment later. */
      const deliver = (dryRaw: Float32Array) => {
        const gen = (layer.printGen ?? 0) + 1;
        layer.printGen = gen;
        const commit = (samples: Float32Array) => {
          const host = partsRef.current.find((p) => p.layers.includes(layer));
          if (!host || layer.printGen !== gen) return;
          layer.nativeRawBuffer = samples;
          layer.rawBuffer = tileNativeBlock(samples, layer.nativeBars, host.bars);
          processAndPushLayer(layer, host.bars * settingsRef.current.beatsPerBar, isLayerOne);
          dirtyAudioIdsRef.current.add(id);
          syncPublicLayers();
          scheduleAutoSave();
        };
        if (!sound.prints) return commit(dryRaw);
        const printing = sound.print(dryRaw, sr, job.bpm).then(commit).finally(() => { tuningRef.current.delete(printing); });
        tuningRef.current.add(printing); // an export waits for it
      };

      const tailWaitMs = Math.round((TAIL_WRAP_S + 0.08) * 1000 + latencyMs);
      // Its opening is playing already, or its effects take a moment: nothing to swap in yet
      layer.peaks = computeWaveformPeaks(rawImmediate, 140);
      const openingLeft = job.openingLayerId ? engine.openingLeftS(id) : null;
      if (openingLeft !== null) {
        // Should the effects take longer than the opening lasts, carry on without them until they are ready
        const timerId = window.setTimeout(() => {
          tailTimers.current.delete(timerId);
          if (engine.openingLeftS(id) !== null) processAndPushLayer(layer, job.totalBeats, isLayerOne);
        }, Math.max(0, (openingLeft - 0.15) * 1000));
        tailTimers.current.add(timerId);
        // The take is complete already, or its opening will not last until its ring-out has been added
        if (alreadyPastTail || openingLeft * 1000 < tailWaitMs + 250) deliver(rawImmediate);
      } else {
        if (sound.prints) processAndPushLayer(layer, job.totalBeats, isLayerOne);
        deliver(rawImmediate);
      }
      syncPublicLayers();
      scheduleAutoSave();

      // Auto-fade plain click once Layer 1 is rolling so you hear pure guitar.
      if (isLayerOne && settingsRef.current.autoFadeClick && settingsRef.current.groove === "click") {
        setGrooveMuted(true);
      }

      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
      setPhase("playing");
      const shiftLabel = pocket.shiftMs !== 0 ? ` · pocket ${pocket.shiftMs > 0 ? "+" : ""}${pocket.shiftMs} ms` : "";
      const tightenLabel = layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null && layer.alignedCount > 0
        ? ` · tightened ±${layer.medianErrorBeforeMs}→±${layer.medianErrorAfterMs} ms`
        : "";
      const expandLabel = expandCycles > 1 ? ` (expanded ×${expandCycles} to ${job.bars} bars)` : "";
      setStatusNote(
        isLayerOne
          ? `${targetPart.label} · ${targetPart.name} looping (${job.bars}b)${shiftLabel}${tightenLabel}.`
          : `${layer.name} added to ${targetPart.label}${expandLabel}${shiftLabel}${tightenLabel}.`,
      );

      // Stage 2 (only needed if full 320 ms ring-out tail hadn't arrived yet when cut fired):
      if (!alreadyPastTail) {
        const timerId = window.setTimeout(() => {
          tailTimers.current.delete(timerId);
          const stillThere = partsRef.current.some((p) => p.layers.includes(layer));
          if (!stillThere) return;
          layer.tailWrapped = true;
          deliver(buildRaw(true));
        }, tailWaitMs);
        tailTimers.current.add(timerId);
      }
    },
    [forgetRemovedBefore, getActivePart, processAndPushLayer, referenceTransients, scheduleAutoSave, syncPublicLayers, takeSound],
  );

  /** Finalize an unquantized On-Strum Free Layer 1 (no tempo grid) with automatic BPM/seam detection. */
  const finalizeUnquantizedFreeLoop = useCallback(
    (job: RecordingJob) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      const stopFrame = Math.min(engine.currentFrame, engine.capturedUntil);
      const rawSpan = Math.max(Math.round(sr * 0.5), stopFrame - job.startFrame);
      const preFrames = Math.round(0.12 * sr);
      const extractOrigin = job.startFrame - preFrames;
      const totalLen = rawSpan + preFrames;
      let captured = engine.extractFrames(extractOrigin, totalLen);
      const clicks = engine.getSwitchFramesInRange(extractOrigin, totalLen);
      if (clicks.length > 0) {
        captured = declickSwitchFrames(captured, sr, clicks);
      }
      engine.endCaptureRetention();
      engine.setCountOutBoundary(null);
      setPendingCut(null);

      const aligned = alignFreeLoop(captured, sr, preFrames + rawSpan, {
        beatsPerBar: settingsRef.current.beatsPerBar,
        preferredBpm: settingsRef.current.bpm,
        unityGain: true,
        inputGainDb: settingsRef.current.monitorSettings.inputGainDb,
      });

      const targetPart = partsRef.current.find((p) => p.id === job.partId) ?? getActivePart();
      forgetRemovedBefore(targetPart.id);
      const totalB = aligned.estimatedBars * settingsRef.current.beatsPerBar;
      setBpmState(aligned.estimatedBpm);
      setActiveBars(aligned.estimatedBars);
      targetPart.bars = aligned.estimatedBars;

      const mix = defaultLayerMix(0);
      const snap = settingsRef.current;
      const isVoiceCapture = snap.inputChannel === "ch2" || snap.monitorSettings.rigTarget === "vocal";
      const willPrintVocal = isVoiceCapture && snap.printPedals && hasVocalProcessing(snap.vocalboard);
      const willPrintGuitar = !isVoiceCapture && snap.printPedals && hasPedalProcessing(snap.pedalboard);
      const id = `layer-${layerSerial.current++}`;
      const tone: LayerTone = isVoiceCapture ? "voice" : willPrintGuitar ? "clean" : mix.tone;
      const layer: InternalLayer = {
        id,
        name: isVoiceCapture ? "Voice" : mix.name,
        tone,
        fx: isVoiceCapture
          ? (willPrintVocal ? printedVocalFx(snap.vocalboard, snap.monitorSettings.fxMix / 100) : defaultLayerFx("voice"))
          : willPrintGuitar
            ? printedTrackFx(snap.pedalboard, snap.monitorSettings.fxMix / 100)
            : { ...mix.fx },
        autotune: isVoiceCapture ? { ...snap.vocalboard.pitch } : defaultAutotuneSettings(),
        volume: mix.volume,
        pan: isVoiceCapture ? 0 : mix.pan,
        muted: false,
        pocketShiftMs: 0,
        autoPocketMs: 0,
        tighten: snap.autoAlign ? Math.min(35, snap.defaultTighten) : 0,
        peaks: [],
        markers: [],
        alignedCount: 0,
        medianErrorBeforeMs: null,
        medianErrorAfterMs: null,
        tailWrapped: true,
        nativeBars: aligned.estimatedBars,
        sampleRate: sr,
        nativeRawBuffer: aligned.buffer,
        rawBuffer: aligned.buffer,
        processedBuffer: aligned.buffer,
        transientSamples: [],
      };

      targetPart.layers = [layer];
      targetPart.barHistory = [];
      internalLayers.current = targetPart.layers;
      engineLayersSyncedRef.current = true;
      dirtyAudioIdsRef.current.add(id);
      setBlocks((prev) => addLayerToArrangement(prev, id));
      engine.reanchorLoop({
        bpm: aligned.estimatedBpm,
        beatsPerBar: settingsRef.current.beatsPerBar,
        totalBeats: totalB,
        loopSamples: aligned.loopSamples,
        cycleStartTime: engine.currentTime + 0.06,
      });
      processAndPushLayer(layer, totalB, true);
      syncPublicLayers();
      scheduleAutoSave();

      if (snap.printPedals && snap.monitorSettings.fxMix > 1) {
        const fxMixPct = snap.monitorSettings.fxMix;
        const renderPromise = isVoiceCapture
          ? (hasVocalProcessing(snap.vocalboard) ? renderVocalBoardOffline(aligned.buffer, sr, snap.vocalboard, aligned.estimatedBpm) : null)
          : (hasPedalProcessing(snap.pedalboard) ? renderPedalboardOffline(aligned.buffer, sr, snap.pedalboard, aligned.estimatedBpm) : null);
        if (renderPromise) {
          void renderPromise.then((printed) => {
            const hostPart = partsRef.current.find((p) => p.layers.some((item) => item.id === id));
            const live = hostPart?.layers.find((item) => item.id === id);
            if (!hostPart || !live) return;
            live.nativeRawBuffer = blendDryWet(aligned.buffer, printed, fxMixPct, 0.92);
            live.rawBuffer = tileNativeBlock(live.nativeRawBuffer, live.nativeBars, hostPart.bars);
            if (hostPart.id === activePartIdRef.current) {
              processAndPushLayer(live, hostPart.bars * settingsRef.current.beatsPerBar, true);
            } else {
              live.processedBuffer = live.rawBuffer;
              live.peaks = computeWaveformPeaks(live.rawBuffer, 140);
            }
            dirtyAudioIdsRef.current.add(id);
            syncPublicLayers();
            scheduleAutoSave();
          });
        }
      }

      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
      setPhase("playing");
      setStatusNote(`${targetPart.label} · ${aligned.estimatedBars}b at ~${aligned.estimatedBpm} bpm.`);
    },
    [getActivePart, processAndPushLayer, scheduleAutoSave, syncPublicLayers],
  );

  /** Start polling the AudioContext sample frame for bar-accurate recording / overdub transitions. */
  const startRecordingPoll = useCallback(() => {
    clearPoll();
    pollTimer.current = window.setInterval(() => {
      const engine = engineRef.current;
      const job = jobRef.current;
      if (!engine || !job) return;
      const nowFrame = engine.currentFrame;

      if (phaseRef.current === "count-in" && nowFrame >= job.startFrame) {
        setPhase("recording");
        setStatusNote(
          job.dynamic
            ? "Recording — play as many bars as you want, then flip switch (or Space) after your last bar to loop in-phase."
            : `Recording ${job.bars} ${job.bars === 1 ? "bar" : "bars"} — auto-closes on Beat 1 (flip anytime to cut early).`,
        );
      } else if (phaseRef.current === "armed-overdub" && nowFrame >= job.startFrame) {
        setPhase("overdubbing");
        setStatusNote(
          job.dynamic
            ? "Overdubbing — play 1×, 2×, or more cycles, then flip switch (or Space) after your last bar to lock in."
            : "Overdubbing — auto-closes on Beat 1.",
        );
      }

      const taking = phaseRef.current === "recording" || phaseRef.current === "overdubbing";
      const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settingsRef.current.offsetTrimMs);
      const latencyFrames = Math.round((latencyMs / 1000) * engine.sampleRate);
      if (taking) followOpening(job, latencyFrames);
      if (taking && job.endFrame !== null) {
        if (nowFrame >= job.endFrame + latencyFrames + 256) {
          const done = job;
          jobRef.current = null;
          clearPoll();
          finalizeJob(done);
        }
      }
    }, 16);
  }, [clearPoll, finalizeJob, followOpening]);

  /** Begin recording Layer 1. Dynamic ("free") stays open-ended until the player flips to cut! */
  const beginFirstLayer = useCallback(
    async (immediateFromStrumFrame?: number, triggeredBySwitch = false) => {
      sessionLoadGenRef.current++;
      const ok = await prepareForRecording();
      if (!ok) return;
      const engine = engineRef.current;
      if (!engine) return;

      const s = settingsRef.current;
      // Dynamic mode OR switch-triggered when on default Free: NEVER auto-stop at 4 bars!
      const isDynamic = s.barChoice === "free";
      const nominalBars: number = s.barChoice === "free" ? 4 : clampLoopBars(s.barChoice);
      setActiveBars(nominalBars);
      const totalB = nominalBars * s.beatsPerBar;
      const sr = engine.sampleRate;
      const spb = 60 / s.bpm;
      const loopSamples = Math.round(totalB * spb * sr);

      const unquantizedFree = isDynamic && immediateFromStrumFrame !== undefined && !triggeredBySwitch && s.groove === "off";
      if (unquantizedFree) {
        setGrooveMuted(true);
      } else {
        setGrooveMuted(false);
      }

      engine.setCountOutBoundary(null);
      setPendingCut(null);
      const preFrames = Math.round(0.25 * sr);
      const currentPartId = activePartIdRef.current;

      // Drums already rolling: they keep playing, one full bar is counted over them, and the take starts on the next 1
      if (drumsPlayingRef.current && engine.isJamOnly() && immediateFromStrumFrame === undefined) {
        const boundary = engine.nextBarBoundary(s.beatsPerBar - 0.5);
        engine.attachToRunningGroove({
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: totalB,
          loopSamples,
          cycleStartTime: boundary.timeS,
        });
        engine.beginCaptureRetention(Math.max(0, boundary.frame - preFrames));
        jobRef.current = {
          kind: "first",
          partId: currentPartId,
          dynamic: isDynamic,
          unquantizedFree: false,
          startFrame: boundary.frame,
          endFrame: isDynamic ? null : boundary.frame + loopSamples,
          loopSamples,
          baseLoopSamples: loopSamples,
          totalBeats: totalB,
          bpm: s.bpm,
          bars: nominalBars,
          layerIndex: 0,
          reanchorOnFinish: isDynamic,
        };
        drumsPlayingRef.current = false;
        setDrumsPlaying(false);
        setPhase("count-in");
        setStatusNote("Counting in over the drums…");
        startRecordingPoll();
        return;
      }

      if (immediateFromStrumFrame !== undefined && !triggeredBySwitch) {
        const anchorTimeS = immediateFromStrumFrame / sr;
        engine.beginCaptureRetention(Math.max(0, immediateFromStrumFrame - preFrames));
        engine.startTransport({
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: totalB,
          loopSamples,
          countInBeats: 0,
          anchorTimeS,
        });
        jobRef.current = {
          kind: "first",
          partId: currentPartId,
          dynamic: isDynamic,
          unquantizedFree,
          startFrame: immediateFromStrumFrame,
          endFrame: isDynamic ? null : immediateFromStrumFrame + loopSamples,
          loopSamples,
          baseLoopSamples: loopSamples,
          totalBeats: totalB,
          bpm: s.bpm,
          bars: nominalBars,
          layerIndex: 0,
          reanchorOnFinish: isDynamic,
        };
        drumsPlayingRef.current = false;
        setDrumsPlaying(false);
        setPhase("recording");
        setStatusNote(
          isDynamic
            ? "Recording — Space or switch after last bar to loop."
            : `Recording ${nominalBars}b — auto-closes on Beat 1.`,
        );
        startRecordingPoll();
        return;
      }

      // Always give a clean 1-bar count-in so picking hand returns to the strings on Beat 1!
      const countInBeats = s.beatsPerBar;
      const { cycleStartFrame } = engine.startTransport({
        bpm: s.bpm,
        beatsPerBar: s.beatsPerBar,
        totalBeats: totalB,
        loopSamples,
        countInBeats,
      });

      engine.beginCaptureRetention(Math.max(0, cycleStartFrame - preFrames));
      jobRef.current = {
        kind: "first",
        partId: currentPartId,
        dynamic: isDynamic,
        unquantizedFree: false,
        startFrame: cycleStartFrame,
        endFrame: isDynamic ? null : cycleStartFrame + loopSamples,
        loopSamples,
        baseLoopSamples: loopSamples,
        totalBeats: totalB,
        bpm: s.bpm,
        bars: nominalBars,
        layerIndex: 0,
        reanchorOnFinish: isDynamic,
      };
      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
      setPhase("count-in");
      setStatusNote(`Count-in (${s.beatsPerBar} beats)…`);
      startRecordingPoll();
    },
    [prepareForRecording, startRecordingPoll],
  );

  /**
   * End an active Layer 1 recording or dynamic multi-cycle overdub cleanly on a full bar / cycle boundary.
   * Snaps forward if flipped within ~1/2 beat of finishing a bar; otherwise cuts back to the most recent
   * completed full bar (or loop cycle multiple) and immediately loops playback in-phase!
   */
  const endTakeAtBar = useCallback(() => {
    const engine = engineRef.current;
    const job = jobRef.current;
    if (!engine || !job) return;
    const p = phaseRef.current;
    const s = settingsRef.current;

    if (p === "recording") {
      if (job.unquantizedFree) {
        clearPoll();
        jobRef.current = null;
        finalizeUnquantizedFreeLoop(job);
        return;
      }
      const sr = engine.sampleRate;
      const spb = 60 / job.bpm;
      const nowFrame = engine.currentFrame;
      const elapsedBeats = Math.max(0, (nowFrame - job.startFrame) / (spb * sr));
      const targetBars = resolveDynamicBarCut(elapsedBeats, s.beatsPerBar);
      const totalB = targetBars * s.beatsPerBar;
      const newLoopSamples = Math.round(totalB * spb * sr);
      const newEndFrame = job.startFrame + newLoopSamples;

      job.dynamic = false;
      job.finishing = true;
      job.bars = targetBars;
      job.totalBeats = totalB;
      job.loopSamples = newLoopSamples;
      job.endFrame = newEndFrame;
      job.reanchorOnFinish = true;

      const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + s.offsetTrimMs);
      const latencyFrames = Math.round((latencyMs / 1000) * sr);
      if (nowFrame >= newEndFrame + latencyFrames + 256) {
        // Completed full bar(s) are already in the capture buffer — cut & start looping RIGHT NOW in-phase!
        const done = job;
        jobRef.current = null;
        clearPoll();
        finalizeJob(done);
        return;
      }
      // Snapped slightly forward (within ~1/2 beat, or still in Bar 1, or waiting <latencyMs) -> finish on Beat 1!
      const endTimeS = newEndFrame / sr;
      engine.setCountOutBoundary(endTimeS);
      setPendingCut({ endTimeS, endFrame: newEndFrame, targetBars });
      setStatusNote(`Finishing bar ${targetBars} — looping seamlessly on Beat 1…`);
      return;
    }

    if (p === "overdubbing") {
      const sr = engine.sampleRate;
      const spb = 60 / job.bpm;
      const nowFrame = engine.currentFrame;
      const baseBars = Math.max(1, s.activeBars);
      const baseBeats = baseBars * s.beatsPerBar;
      const maxCycles = Math.max(1, Math.floor(MAX_LOOP_BARS / baseBars));
      const elapsedBeats = Math.max(0, (nowFrame - job.startFrame) / (spb * sr));
      const cycles = resolveDynamicCycleCut(elapsedBeats, baseBeats, maxCycles);
      const targetBars = baseBars * cycles;
      const totalB = targetBars * s.beatsPerBar;
      const newLoopSamples = job.baseLoopSamples * cycles;
      const newEndFrame = job.startFrame + newLoopSamples;

      job.dynamic = false;
      job.finishing = true;
      job.bars = targetBars;
      job.totalBeats = totalB;
      job.loopSamples = newLoopSamples;
      job.endFrame = newEndFrame;
      job.expandCycles = cycles;

      const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + s.offsetTrimMs);
      const latencyFrames = Math.round((latencyMs / 1000) * sr);
      if (nowFrame >= newEndFrame + latencyFrames + 256) {
        const done = job;
        jobRef.current = null;
        clearPoll();
        finalizeJob(done);
        return;
      }
      const endTimeS = newEndFrame / sr;
      engine.setCountOutBoundary(endTimeS);
      setPendingCut({ endTimeS, endFrame: newEndFrame, targetBars });
      setStatusNote(
        cycles > 1
          ? `Finishing ${cycles}× overdub (${targetBars} bars) on Beat 1…`
          : `Finishing overdub (${targetBars} bars) on Beat 1…`,
      );
    }
  }, [clearPoll, finalizeJob, finalizeUnquantizedFreeLoop]);

  // Listen for first strum when in "armed-strum" phase!
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    if (phase !== "armed-strum") {
      engine.setInputRmsListener(null);
      return;
    }
    armedStrumSince.current = performance.now();
    let triggered = false;
    engine.setInputRmsListener((rms, endFrame) => {
      if (triggered || phaseRef.current !== "armed-strum") return;
      if (performance.now() - armedStrumSince.current < 180) return;
      if (rms >= STRUM_RMS_THRESHOLD) {
        triggered = true;
        engine.setInputRmsListener(null);
        const strumStartFrame = Math.max(0, endFrame - Math.round(engine.sampleRate * 0.02));
        void beginFirstLayer(strumStartFrame, false);
      }
    });
    return () => engine.setInputRmsListener(null);
  }, [phase, beginFirstLayer]);

  /** Arm an overdub to begin seamlessly on the upcoming Beat 1! */
  const armOverdub = useCallback(
    async (triggeredBySwitch = false) => {
      const ok = await prepareForRecording();
      if (!ok) return;
      const engine = engineRef.current;
      if (!engine) return;

      const first = internalLayers.current[0];
      if (!first) return;
      const baseLoopSamples = first.rawBuffer.length;
      const { frame: startFrame } = engine.nextCycleBoundary();
      const s = settingsRef.current;
      const totalB = s.activeBars * s.beatsPerBar;
      const sr = engine.sampleRate;
      engine.beginCaptureRetention(Math.max(0, startFrame - Math.round(0.25 * sr)));

      // Dynamic overdub stays open across 1×, 2×, 3×… multiples of the loop until you flip/Space to end!
      const isDynamic = triggeredBySwitch || s.barChoice === "free";

      jobRef.current = {
        kind: "overdub",
        partId: activePartIdRef.current,
        dynamic: isDynamic,
        unquantizedFree: false,
        startFrame,
        endFrame: isDynamic ? null : startFrame + baseLoopSamples,
        loopSamples: baseLoopSamples,
        baseLoopSamples,
        totalBeats: totalB,
        bpm: s.bpm,
        bars: s.activeBars,
        layerIndex: internalLayers.current.length,
        expandCycles: 1,
      };
      setPendingCut(null);
      setPhase("armed-overdub");
      setStatusNote(
        isDynamic
          ? "Overdub armed — come in on Beat 1 (play 1× or more cycles, flip switch to lock in · 2× flip stops)."
          : "Overdub armed — come in on the next Beat 1.",
      );
      startRecordingPoll();
    },
    [prepareForRecording, startRecordingPoll],
  );

  const cancelPendingRecord = useCallback((keepDrums = false) => {
    clearPoll();
    if (jobRef.current?.openingLayerId) engineRef.current?.removeLayer(jobRef.current.openingLayerId);
    jobRef.current = null;
    queuedPartIdRef.current = null;
    queuedRecordNewRef.current = false;
    setQueuedPartIdState(null);
    setQueuedRecordNewState(false);
    engineRef.current?.endCaptureRetention();
    engineRef.current?.setCountOutBoundary(null);
    setPendingCut(null);
    if (internalLayers.current.length === 0) {
      // Calling off a count over rolling drums leaves the drums on; Stop silences everything
      const stillJamming = keepDrums && engineRef.current?.returnToJam() === true;
      if (!stillJamming) {
        engineRef.current?.stopTransport();
        setBeat(IDLE_BEAT);
      }
      drumsPlayingRef.current = stillJamming;
      setDrumsPlaying(stillJamming);
      setPhase("empty");
      setStatusNote("Recording cancelled.");
    } else {
      setPhase("playing");
      setStatusNote("Overdub cancelled.");
    }
  }, [clearPoll]);

  /** Smart one-button pedal (Spacebar / center ring / guitar pad). */
  const pedalPress = useCallback(() => {
    const p = phaseRef.current;
    if (p === "calibrating") return;
    if (p === "empty") {
      if (settingsRef.current.startMode === "on-strum" && !drumsPlayingRef.current) {
        void prepareForRecording().then((ok) => {
          if (!ok) return;
          setPhase("armed-strum");
          setStatusNote("Armed — play your first chord or note whenever you're ready.");
        });
      } else {
        void beginFirstLayer(undefined, false);
      }
      return;
    }
    if (p === "armed-strum" || p === "count-in" || p === "armed-overdub") {
      cancelPendingRecord(true);
      return;
    }
    // A second tap while the take is finishing must not throw the take away; Stop still cancels it.
    if ((p === "recording" || p === "overdubbing") && jobRef.current?.finishing) return;
    if (p === "recording") {
      const job = jobRef.current;
      if (job?.dynamic) {
        endTakeAtBar();
      } else {
        cancelPendingRecord();
      }
      return;
    }
    if (p === "overdubbing") {
      // Lock keeps the take whatever the bar setting: a fixed-length overdub plays out to the loop's end.
      endTakeAtBar();
      return;
    }
    if (p === "playing") {
      void armOverdub(false);
      return;
    }
    if (p === "stopped") {
      const engine = engineRef.current;
      const first = internalLayers.current[0];
      if (!engine || !first) {
        setPhase("empty");
        return;
      }
      void engine.init().then(() => {
        const s = settingsRef.current;
        const active = getActivePart();
        const activeFirst = active.layers[0];
        if (!activeFirst) {
          setPhase("empty");
          return;
        }
        if (!engineLayersSyncedRef.current) {
          engine.loadPartLayers(active.layers.map(toPlaybackConfig), {
            bpm: s.bpm,
            beatsPerBar: s.beatsPerBar,
            totalBeats: active.bars * s.beatsPerBar,
            loopSamples: activeFirst.rawBuffer.length,
            grooveAllowed: partPlayModeRef.current === "chain" ? active.groove : true,
          });
          engineLayersSyncedRef.current = true;
        }
        chainRepeatIndexRef.current = 0;
        setChainRepeatIndex(0);
        scheduledSwapTimeRef.current = -1;
        engine.startTransport({
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: active.bars * s.beatsPerBar,
          loopSamples: activeFirst.rawBuffer.length,
          countInBeats: 0,
        });
        engine.setPartGrooveAllowed(partPlayModeRef.current === "chain" ? active.groove : true);
        setPhase("playing");
        setStatusNote(`${active.label} · ${active.name} playing.`);
      });
    }
  }, [armOverdub, beginFirstLayer, cancelPendingRecord, endTakeAtBar, getActivePart, prepareForRecording]);

  // Wire live guitar pickup-switch impulses into hands-free count-in / dynamic last-bar cut / overdub / double-flip stop!
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setSwitchFlipListener(() => {
      if (!settingsRef.current.switchTrigger) return;
      const now = performance.now();
      // Ignore broadband transients immediately coinciding with a physical keystroke.
      if (now - lastKeydownAt.current < 260) return;
      setSwitchFlashSerial((n) => n + 1);
      const p = phaseRef.current;
      if (p === "calibrating") return;

      // Quick double-flip while playing (first flip armed overdub <750 ms ago) -> stop playback immediately!
      if (p === "armed-overdub" && now - lastPlayFlipAt.current <= DOUBLE_FLIP_WINDOW_MS) {
        lastSwitchActionAt.current = now;
        lastPlayFlipAt.current = 0;
        clearPoll();
        jobRef.current = null;
        engine.endCaptureRetention();
        engine.stopTransport();
        setPendingCut(null);
        setBeat(IDLE_BEAT);
        setPhase("stopped");
        setStatusNote("Stopped playback. Flip switch or press Space to resume from Beat 1.");
        return;
      }

      if (now - lastSwitchActionAt.current < SWITCH_GUARD_MS) return;
      lastSwitchActionAt.current = now;

      if (p === "empty" || p === "armed-strum") {
        // Flip switch -> 1-bar count-in, then open-ended recording until end flip!
        void beginFirstLayer(undefined, true);
        return;
      }
      if (p === "count-in") {
        cancelPendingRecord(true);
        return;
      }
      if (p === "recording") {
        // Already finishing: a second flip is ignored, as a second tap is. Stop cancels.
        if (!pendingCutRef.current) endTakeAtBar();
        return;
      }
      if (p === "playing") {
        lastPlayFlipAt.current = now;
        void armOverdub(true);
        return;
      }
      if (p === "armed-overdub") {
        cancelPendingRecord();
        return;
      }
      if (p === "overdubbing") {
        // Already finishing: a second flip is ignored, as a second tap is. Stop cancels.
        if (!pendingCutRef.current) endTakeAtBar();
        return;
      }
      if (p === "stopped") {
        pedalPress();
      }
    });
    return () => engine.setSwitchFlipListener(null);
  }, [armOverdub, beginFirstLayer, cancelPendingRecord, clearPoll, endTakeAtBar, pedalPress]);

  const togglePlayStop = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const p = phaseRef.current;
    if (p === "calibrating") return;
    if (p === "empty") {
      if (drumsPlayingRef.current) {
        engine.stopTransport();
        drumsPlayingRef.current = false;
        setDrumsPlaying(false);
        setBeat(IDLE_BEAT);
      }
      return;
    }
    if (p === "armed-strum" || p === "count-in" || p === "recording" || p === "armed-overdub" || p === "overdubbing") {
      cancelPendingRecord();
      return;
    }
    if (p === "playing") {
      engine.stopTransport();
      queuedPartIdRef.current = null;
      queuedRecordNewRef.current = false;
      setQueuedPartIdState(null);
      setQueuedRecordNewState(false);
      setPendingCut(null);
      setBeat(IDLE_BEAT);
      setPhase("stopped");
      setStatusNote("Paused — press Play to restart from Beat 1.");
    } else if (p === "stopped") {
      pedalPress();
    }
  }, [cancelPendingRecord, pedalPress]);

  // Sample-accurate Beat 1 watcher for live Song Part switches (+ New Part / pad click / Chain A -> B)!
  useEffect(() => {
    const hasRecordedChain = partPlayMode === "chain" && parts.filter((p) => p.hasAudio).length >= 2;
    if (phase !== "playing" || (queuedPartId === null && !hasRecordedChain)) return;

    const timer = window.setInterval(() => {
      const engine = engineRef.current;
      if (!engine || phaseRef.current !== "playing" || !engine.isTransportPlaying()) return;
      const { timeS: boundaryTimeS, frame: boundaryFrame } = engine.nextCycleBoundary();
      const leadS = boundaryTimeS - engine.currentTime;
      if (leadS <= 0.012 || leadS > 0.145) return;
      if (Math.abs(boundaryTimeS - scheduledSwapTimeRef.current) < 0.05) return;
      scheduledSwapTimeRef.current = boundaryTimeS;

      const s = settingsRef.current;

      // 1. Explicit queued part transition (user clicked a Part pad or "+ New Part" while playing!)
      if (queuedPartIdRef.current !== null) {
        const targetId = queuedPartIdRef.current;
        const target = partsRef.current.find((p) => p.id === targetId);
        const shouldRecord = queuedRecordNewRef.current || (target ? target.layers.length === 0 : false);
        queuedPartIdRef.current = null;
        queuedRecordNewRef.current = false;
        setQueuedPartIdState(null);
        setQueuedRecordNewState(false);
        if (!target) return;

        activePartIdRef.current = target.id;
        setActivePartIdState(target.id);
        chainRepeatIndexRef.current = 0;
        setChainRepeatIndex(0);
        setSoloId(null);

        if (shouldRecord) {
          const isDynamic = s.barChoice === "free";
          const nominalBars = s.barChoice === "free" ? 4 : clampLoopBars(s.barChoice);
          const totalB = nominalBars * s.beatsPerBar;
          const sr = engine.sampleRate;
          const loopSamples = Math.round(totalB * (60 / s.bpm) * sr);

          engine.swapToPartAtBoundary({
            layers: [],
            bpm: s.bpm,
            beatsPerBar: s.beatsPerBar,
            totalBeats: totalB,
            loopSamples,
            boundaryTimeS,
            grooveAllowed: true,
          });
          engine.beginCaptureRetention(Math.max(0, boundaryFrame - Math.round(0.25 * sr)));
          jobRef.current = {
            kind: "first",
            partId: target.id,
            dynamic: isDynamic,
            unquantizedFree: false,
            startFrame: boundaryFrame,
            endFrame: isDynamic ? null : boundaryFrame + loopSamples,
            loopSamples,
            baseLoopSamples: loopSamples,
            totalBeats: totalB,
            bpm: s.bpm,
            bars: nominalBars,
            layerIndex: 0,
            reanchorOnFinish: isDynamic,
          };
          setActiveBars(nominalBars);
          setPhase("count-in");
          setStatusNote(`Recording ${target.label} · ${target.name} on Beat 1…`);
          syncPublicLayers();
          startRecordingPoll();
          return;
        }

        const first = target.layers[0];
        if (!first) return;
        engine.swapToPartAtBoundary({
          layers: target.layers.map(toPlaybackConfig),
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: target.bars * s.beatsPerBar,
          loopSamples: first.rawBuffer.length,
          boundaryTimeS,
          grooveAllowed: partPlayModeRef.current === "chain" ? target.groove : true,
        });
        setActiveBars(target.bars);
        syncPublicLayers();
        setStatusNote(`Switched to ${target.label} · ${target.name}.`);
        return;
      }

      // 2. Automatic Chain mode (A -> B -> C -> A)
      if (partPlayModeRef.current === "chain") {
        const refs = partsRef.current.map((p) => ({
          id: p.id,
          bars: p.bars,
          repeats: p.repeats,
          hasAudio: p.layers.length > 0,
        }));
        const next = nextChainTarget(refs, activePartIdRef.current, chainRepeatIndexRef.current);
        if (!next) return;
        if (next.partId === activePartIdRef.current) {
          chainRepeatIndexRef.current = next.repeatIndex;
          setChainRepeatIndex(next.repeatIndex);
          return;
        }
        const target = partsRef.current.find((p) => p.id === next.partId);
        const first = target?.layers[0];
        if (!target || !first) return;

        activePartIdRef.current = target.id;
        setActivePartIdState(target.id);
        chainRepeatIndexRef.current = next.repeatIndex;
        setChainRepeatIndex(next.repeatIndex);
        setSoloId(null);
        engine.swapToPartAtBoundary({
          layers: target.layers.map(toPlaybackConfig),
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: target.bars * s.beatsPerBar,
          loopSamples: first.rawBuffer.length,
          boundaryTimeS,
          grooveAllowed: target.groove,
        });
        setActiveBars(target.bars);
        syncPublicLayers();
      }
    }, 20);

    return () => window.clearInterval(timer);
  }, [phase, queuedPartId, partPlayMode, parts, startRecordingPoll, syncPublicLayers]);

  /** Select a Song Part: switches immediately when stopped, or queues a seamless Beat 1 swap when playing! */
  const selectPart = useCallback(
    (partId: string) => {
      const target = partsRef.current.find((p) => p.id === partId);
      if (!target) return;
      const p = phaseRef.current;
      if (p === "calibrating" || p === "count-in" || p === "recording" || p === "overdubbing" || p === "armed-overdub") return;

      if (target.id === activePartIdRef.current) {
        if (queuedPartIdRef.current !== null) {
          queuedPartIdRef.current = null;
          queuedRecordNewRef.current = false;
          setQueuedPartIdState(null);
          setQueuedRecordNewState(false);
        }
        return;
      }

      if (p === "playing") {
        const willRec = target.layers.length === 0;
        if (willRec) {
          void prepareForRecording().then((ok) => {
            if (!ok) return;
            queuedPartIdRef.current = target.id;
            queuedRecordNewRef.current = true;
            setQueuedPartIdState(target.id);
            setQueuedRecordNewState(true);
            setStatusNote(`${target.label} · ${target.name} queued to record on Beat 1.`);
          });
        } else {
          queuedPartIdRef.current = target.id;
          queuedRecordNewRef.current = false;
          setQueuedPartIdState(target.id);
          setQueuedRecordNewState(false);
          setStatusNote(`${target.label} · ${target.name} queued for next Beat 1.`);
        }
        return;
      }

      // Stopped or empty: switch immediately!
      activePartIdRef.current = target.id;
      setActivePartIdState(target.id);
      queuedPartIdRef.current = null;
      queuedRecordNewRef.current = false;
      setQueuedPartIdState(null);
      setQueuedRecordNewState(false);
      chainRepeatIndexRef.current = 0;
      setChainRepeatIndex(0);
      setSoloId(null);
      setActiveBars(target.bars);

      const engine = engineRef.current;
      const first = target.layers[0];
      if (engine) {
        if (first) {
          engine.loadPartLayers(target.layers.map(toPlaybackConfig), {
            bpm: settingsRef.current.bpm,
            beatsPerBar: settingsRef.current.beatsPerBar,
            totalBeats: target.bars * settingsRef.current.beatsPerBar,
            loopSamples: first.rawBuffer.length,
            grooveAllowed: target.groove,
          });
        } else {
          engine.clearLayers();
        }
      }
      syncPublicLayers();
      if (!drumsPlayingRef.current) {
        setPhase(target.layers.length > 0 ? "stopped" : "empty");
      }
      if (hasAnyRecordedLayers()) scheduleAutoSave();
    },
    [hasAnyRecordedLayers, prepareForRecording, scheduleAutoSave, syncPublicLayers],
  );

  /** Create a new Song Part (e.g. Part B Chorus) — if playing, queues Beat 1 transition straight into recording it! */
  const startNewPart = useCallback(() => {
    const p = phaseRef.current;
    if (p === "calibrating" || p === "count-in" || p === "recording" || p === "overdubbing" || p === "armed-overdub") return;
    if (partsRef.current.length >= MAX_SONG_PARTS) return;

    const idx = partsRef.current.length;
    const s = settingsRef.current;
    const newPart: InternalPart = {
      id: `part-${partSerial.current++}`,
      label: partLetter(idx),
      name: defaultPartName(idx),
      bars: s.barChoice === "free" ? s.activeBars : clampLoopBars(s.barChoice),
      repeats: 1,
      groove: true,
      barHistory: [],
      layers: [],
    };
    partsRef.current = [...partsRef.current, newPart];
    syncPublicLayers();

    if (p === "playing") {
      void prepareForRecording().then((ok) => {
        if (!ok) return;
        queuedPartIdRef.current = newPart.id;
        queuedRecordNewRef.current = true;
        setQueuedPartIdState(newPart.id);
        setQueuedRecordNewState(true);
        setStatusNote(`${newPart.label} · ${newPart.name} starts recording on Beat 1.`);
      });
      return;
    }

    // Stopped / empty: switch immediately into the new empty part ready to record!
    activePartIdRef.current = newPart.id;
    setActivePartIdState(newPart.id);
    queuedPartIdRef.current = null;
    queuedRecordNewRef.current = false;
    setQueuedPartIdState(null);
    setQueuedRecordNewState(false);
    setSoloId(null);
    setActiveBars(newPart.bars);
    engineRef.current?.clearLayers();
    syncPublicLayers();
    if (!drumsPlayingRef.current) {
      setPhase("empty");
    }
    setStatusNote(`${newPart.label} · ${newPart.name} ready — press Space to record.`);
    if (hasAnyRecordedLayers()) scheduleAutoSave();
  }, [hasAnyRecordedLayers, prepareForRecording, scheduleAutoSave, syncPublicLayers]);

  const updatePart = useCallback(
    (partId: string, patch: { name?: string; repeats?: number; groove?: boolean }) => {
      const part = partsRef.current.find((p) => p.id === partId);
      if (!part) return;
      if (patch.name !== undefined) part.name = patch.name.slice(0, 18);
      if (patch.repeats !== undefined) part.repeats = clampPartRepeats(patch.repeats);
      if (patch.groove !== undefined) {
        part.groove = patch.groove;
        if (part.id === activePartIdRef.current && partPlayModeRef.current === "chain") {
          engineRef.current?.setPartGrooveAllowed(part.groove);
        }
      }
      syncPublicLayers();
      if (hasAnyRecordedLayers()) scheduleAutoSave();
    },
    [hasAnyRecordedLayers, scheduleAutoSave, syncPublicLayers],
  );

  const removePart = useCallback(
    (partId: string) => {
      if (partsRef.current.length <= 1) return;
      const idx = partsRef.current.findIndex((p) => p.id === partId);
      if (idx < 0) return;
      const gone = partsRef.current[idx];
      if (gone.layers.length > 0) {
        const { bpm: atBpm, beatsPerBar: atMeter } = settingsRef.current;
        setRemoved([...removedRef.current, { kind: "part", index: idx, part: gone, bpm: atBpm, beatsPerBar: atMeter }]);
      }
      partsRef.current = partsRef.current.filter((p) => p.id !== partId);
      if (queuedPartIdRef.current === partId) {
        queuedPartIdRef.current = null;
        queuedRecordNewRef.current = false;
        setQueuedPartIdState(null);
        setQueuedRecordNewState(false);
      }
      if (activePartIdRef.current === partId) {
        const fallback = partsRef.current[Math.max(0, idx - 1)] ?? partsRef.current[0];
        activePartIdRef.current = fallback.id;
        setActivePartIdState(fallback.id);
        setActiveBars(fallback.bars);
        setSoloId(null);
        const engine = engineRef.current;
        if (engine) {
          engine.stopTransport();
          drumsPlayingRef.current = false;
          setDrumsPlaying(false);
          setBeat(IDLE_BEAT);
          const first = fallback.layers[0];
          if (first) {
            engine.loadPartLayers(fallback.layers.map(toPlaybackConfig), {
              bpm: settingsRef.current.bpm,
              beatsPerBar: settingsRef.current.beatsPerBar,
              totalBeats: fallback.bars * settingsRef.current.beatsPerBar,
              loopSamples: first.rawBuffer.length,
              grooveAllowed: fallback.groove,
            });
          } else {
            engine.clearLayers();
          }
        }
        setPhase(fallback.layers.length > 0 ? "stopped" : "empty");
      }
      syncPublicLayers();
      if (hasAnyRecordedLayers()) scheduleAutoSave();
    },
    [hasAnyRecordedLayers, scheduleAutoSave, setRemoved, syncPublicLayers],
  );

  const setPartPlayMode = useCallback(
    (mode: PartPlayMode) => {
      partPlayModeRef.current = mode;
      setPartPlayModeState(mode);
      chainRepeatIndexRef.current = 0;
      setChainRepeatIndex(0);
      if (mode === "loop-part") {
        engineRef.current?.setPartGrooveAllowed(true);
      } else {
        const cur = partsRef.current.find((p) => p.id === activePartIdRef.current);
        if (cur) engineRef.current?.setPartGrooveAllowed(cur.groove);
      }
      if (hasAnyRecordedLayers()) scheduleAutoSave();
    },
    [hasAnyRecordedLayers, scheduleAutoSave],
  );

  /**
   * Re-tile all tracks in `part` cleanly from their retained lossless `nativeRawBuffer` blocks
   * to `nextBars` (used by both `×2 Bars` expansion and automatic/manual shrinking back to base bars!).
   */
  const rescalePartToBars = useCallback(
    (part: InternalPart, nextBars: number) => {
      const engine = engineRef.current;
      if (!engine || part.layers.length === 0) return;
      const s = settingsRef.current;
      const clampedBars = clampLoopBars(nextBars);
      const nextTotalBeats = clampedBars * s.beatsPerBar;

      let newLoopSamples = 0;
      for (const layer of part.layers) {
        layer.rawBuffer = tileNativeBlock(layer.nativeRawBuffer, layer.nativeBars, clampedBars);
        newLoopSamples = layer.rawBuffer.length;
      }
      part.bars = clampedBars;

      if (part.id === activePartIdRef.current) {
        setActiveBars(clampedBars);
        if (s.barChoice !== "free") setBarChoiceState(clampedBars);
        if (phaseRef.current === "playing" && newLoopSamples > 0) {
          // Keeping the exact Beat 1 cycleStartTime preserves bar/beat phase with zero audio gap or drum jump!
          engine.reanchorLoop({
            bpm: s.bpm,
            beatsPerBar: s.beatsPerBar,
            totalBeats: nextTotalBeats,
            loopSamples: newLoopSamples,
            cycleStartTime: engine.getCycleStartTime() || engine.currentTime + 0.02,
          });
        }
        for (let i = 0; i < part.layers.length; i++) {
          processAndPushLayer(part.layers[i], nextTotalBeats, i === 0);
        }
      }
      syncPublicLayers();
    },
    [processAndPushLayer, syncPublicLayers],
  );

  /** Seamlessly double the loop bar length while retaining every track's original native base block! */
  const doubleLoopLength = useCallback(() => {
    const active = getActivePart();
    if (active.layers.length === 0) return;
    const nextBars = active.bars * 2;
    if (nextBars > MAX_LOOP_BARS) return;
    active.barHistory = [...active.barHistory, active.bars];
    rescalePartToBars(active, nextBars);
    scheduleAutoSave();
    setStatusNote(`Extended to ${nextBars} bars (base blocks retained — Undo or Restore to revert).`);
  }, [getActivePart, rescalePartToBars, scheduleAutoSave]);

  /** Restore an expanded loop cleanly back to its previous or base recorded bar duration. */
  const shrinkLoopLength = useCallback(() => {
    const active = getActivePart();
    if (active.layers.length === 0) return;
    const minNeeded = requiredPartBars(active.layers, active.bars);
    if (active.bars <= minNeeded) return;
    const popped = active.barHistory.length > 0 ? active.barHistory[active.barHistory.length - 1] : minNeeded;
    active.barHistory = active.barHistory.slice(0, -1);
    const targetBars = Math.max(minNeeded, popped < active.bars ? popped : minNeeded);
    rescalePartToBars(active, targetBars);
    scheduleAutoSave();
    setStatusNote(`Restored loop to ${targetBars} ${targetBars === 1 ? "bar" : "bars"}.`);
  }, [getActivePart, rescalePartToBars, scheduleAutoSave]);

  const undoLayer = useCallback(() => {
    const engine = engineRef.current;
    const active = getActivePart();
    if (!engine || active.layers.length === 0) return;

    // If the most recent action was a manual `×2 Bars` expansion (before recording any longer track),
    // Undo reverts the expansion cleanly back to the previous bar length without deleting Track 1!
    const minBefore = requiredPartBars(active.layers, active.bars);
    if (active.barHistory.length > 0 && active.bars > minBefore) {
      shrinkLoopLength();
      return;
    }

    const last = active.layers[active.layers.length - 1];
    rememberRemovedTrack(active, last);
    active.layers = active.layers.slice(0, -1);
    internalLayers.current = active.layers;
    engine.removeLayer(last.id);
    if (soloId === last.id) setSoloId(null);
    setBlocks((prev) => removeLayerFromArrangement(prev, last.id));

    if (active.layers.length === 0) {
      active.barHistory = [];
      clearPoll();
      clearTailTimers();
      if (jobRef.current?.openingLayerId) engine.removeLayer(jobRef.current.openingLayerId);
      jobRef.current = null;
      engine.stopTransport();
      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
      queuedPartIdRef.current = null;
      queuedRecordNewRef.current = false;
      setQueuedPartIdState(null);
      setQueuedRecordNewState(false);
      setPendingCut(null);
      setBlocks([]);
      setArrangementModeState(false);
      setSoloBlockId(null);
      setBeat(IDLE_BEAT);
      setPhase("empty");
      syncPublicLayers();
      if (hasAnyRecordedLayers()) scheduleAutoSave();
      setStatusNote(`Cleared last track in ${active.label}.`);
      return;
    }

    // Automatically restore loop bar duration if the undone overdub was what stretched the loop (e.g. 16b -> 4b)!
    const minNeeded = requiredPartBars(active.layers, active.bars);
    if (active.bars > minNeeded && active.barHistory.length === 0) {
      rescalePartToBars(active, minNeeded);
      scheduleAutoSave();
      setStatusNote(`Removed ${last.name} · restored loop to ${minNeeded} ${minNeeded === 1 ? "bar" : "bars"}.`);
      return;
    }

    syncPublicLayers();
    scheduleAutoSave();
    setStatusNote(`Removed ${last.name}.`);
  }, [clearPoll, clearTailTimers, getActivePart, hasAnyRecordedLayers, rememberRemovedTrack, rescalePartToBars, scheduleAutoSave, shrinkLoopLength, soloId, syncPublicLayers]);

  /** Reset workspace to a clean empty Part A without deleting any saved loops from the Library. */
  const resetWorkspace = useCallback(
    (note: string) => {
      sessionLoadGenRef.current++;
      clearPendingSaveTimer();
      clearPoll();
      clearTailTimers();
      jobRef.current = null;
      partSerial.current = 2;
      partsRef.current = [
        { id: "part-1", label: "A", name: "Verse", bars: 4, repeats: 1, groove: true, barHistory: [], layers: [] },
      ];
      activePartIdRef.current = "part-1";
      setActivePartIdState("part-1");
      queuedPartIdRef.current = null;
      queuedRecordNewRef.current = false;
      setQueuedPartIdState(null);
      setQueuedRecordNewState(false);
      partPlayModeRef.current = "loop-part";
      setPartPlayModeState("loop-part");
      chainRepeatIndexRef.current = 0;
      setChainRepeatIndex(0);
      internalLayers.current = [];
      engineLayersSyncedRef.current = true;
      engineRef.current?.stopTransport();
      engineRef.current?.clearLayers();
      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
      setSoloId(null);
      setPendingCut(null);
      setBlocks([]);
      setArrangementModeState(false);
      setSoloBlockId(null);
      setBeat(IDLE_BEAT);
      activeSessionIdRef.current = null;
      sessionNameRef.current = "";
      sessionStarredRef.current = false;
      dirtyAudioIdsRef.current.clear();
      setRemoved([]);
      setActiveSessionIdState(null);
      setSessionNameState("");
      setSessionStarredState(false);
      setSessionSaveState("idle");
      saveActiveLoopSessionId(null);
      syncPublicLayers();
      setPhase("empty");
      setStatusNote(note);
    },
    [clearPendingSaveTimer, clearPoll, clearTailTimers, setRemoved, syncPublicLayers],
  );

  /**
   * Run `next` (which empties the workspace) once the newest takes and edits are safely stored. If they
   * cannot be, the workspace is kept and says so; asked again, it goes ahead.
   */
  const leaveWorkspace = useCallback(
    (next: () => void) => {
      const unsaved = hasAnyRecordedLayers() && (saveTimerRef.current !== null || dirtyAudioIdsRef.current.size > 0);
      const turn = ++leaveTurn.current; // whichever way out was asked for last is the one taken
      if (unsavedWarned.current || (!unsaved && !savingRef.current)) {
        unsavedWarned.current = false;
        next();
        return;
      }
      clearPendingSaveTimer();
      void (unsaved ? persistActiveSession() : savingRef.current ?? Promise.resolve(true)).then((ok) => {
        if (turn !== leaveTurn.current) return;
        const p = phaseRef.current;
        if (p === "count-in" || p === "recording" || p === "armed-overdub" || p === "overdubbing") return; // playing on already
        if (ok) return next();
        unsavedWarned.current = true;
        setError("This loop could not be saved, so it was kept. Export it, or do that again to drop it.");
      });
    },
    [clearPendingSaveTimer, hasAnyRecordedLayers, persistActiveSession],
  );

  const clearAll = useCallback(() => {
    leaveWorkspace(() => {
      setError("");
      resetWorkspace(activeSessionIdRef.current !== null ? "Cleared workspace (saved loops kept in Library)." : "Cleared all parts.");
    });
  }, [leaveWorkspace, resetWorkspace]);

  const updateLayer = useCallback(
    (id: string, patch: LooperLayerPatch) => {
      const idx = internalLayers.current.findIndex((l) => l.id === id);
      if (idx < 0) return;
      const layer = internalLayers.current[idx];
      let needsDsp = false;
      let needsMix = false;

      if (patch.name !== undefined) {
        layer.name = patch.name.slice(0, 24);
      }
      if (patch.volume !== undefined) {
        layer.volume = Math.max(0, Math.min(1.25, patch.volume));
        needsMix = true;
      }
      if (patch.pan !== undefined) {
        layer.pan = Math.max(-1, Math.min(1, patch.pan));
        needsMix = true;
      }
      if (patch.tone !== undefined) {
        layer.tone = patch.tone;
        needsMix = true;
      }
      if (patch.fx !== undefined) {
        layer.fx = {
          drive: patch.fx.drive !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.drive))) : layer.fx.drive,
          driveType: patch.fx.driveType ?? layer.fx.driveType,
          chorus: patch.fx.chorus !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.chorus))) : layer.fx.chorus,
          doubler: patch.fx.doubler !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.doubler))) : layer.fx.doubler,
          chorusRate: patch.fx.chorusRate !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.chorusRate))) : layer.fx.chorusRate,
          delayFeedback: patch.fx.delayFeedback !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.delayFeedback))) : layer.fx.delayFeedback,
          delay: patch.fx.delay !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.delay))) : layer.fx.delay,
          delayDiv: patch.fx.delayDiv ?? layer.fx.delayDiv,
          pingPong: patch.fx.pingPong !== undefined ? patch.fx.pingPong : layer.fx.pingPong,
          reverb: patch.fx.reverb !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.reverb))) : layer.fx.reverb,
          reverbType: patch.fx.reverbType ?? layer.fx.reverbType,
          comp: patch.fx.comp !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.comp))) : layer.fx.comp,
          air: patch.fx.air !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.air))) : layer.fx.air,
          deEss: patch.fx.deEss !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.deEss))) : layer.fx.deEss,
          lofi: patch.fx.lofi !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.lofi))) : layer.fx.lofi,
        };
        needsMix = true;
      }
      if (patch.autotune !== undefined) {
        layer.autotune = {
          amount:
            patch.autotune.amount !== undefined
              ? Math.max(0, Math.min(100, Math.round(patch.autotune.amount)))
              : layer.autotune.amount,
          key:
            patch.autotune.key !== undefined
              ? ((Math.round(patch.autotune.key) % 12) + 12) % 12
              : layer.autotune.key,
          scale: patch.autotune.scale ?? layer.autotune.scale,
        };
        needsDsp = true;
      }
      if (patch.muted !== undefined) {
        layer.muted = patch.muted;
        needsMix = true;
      }
      if (patch.pocketShiftMs !== undefined) {
        layer.pocketShiftMs = Math.max(-160, Math.min(160, Math.round(patch.pocketShiftMs)));
        needsDsp = true;
      }
      if (patch.tighten !== undefined) {
        layer.tighten = Math.max(0, Math.min(100, Math.round(patch.tighten)));
        needsDsp = true;
      }

      if (needsDsp) {
        const totalB = settingsRef.current.activeBars * settingsRef.current.beatsPerBar;
        processAndPushLayer(layer, totalB, idx === 0);
      } else if (needsMix) {
        engineRef.current?.updateLayerMix(id, {
          volume: layer.volume,
          pan: layer.pan,
          tone: layer.tone,
          fx: layer.fx,
          muted: layer.muted,
        });
      }
      syncPublicLayers();
      scheduleAutoSave();
    },
    [processAndPushLayer, scheduleAutoSave, syncPublicLayers],
  );

  const autoAlignLayer = useCallback(
    (id: string) => {
      const engine = engineRef.current;
      const idx = internalLayers.current.findIndex((l) => l.id === id);
      if (!engine || idx < 0) return;
      const layer = internalLayers.current[idx];
      const totalB = settingsRef.current.activeBars * settingsRef.current.beatsPerBar;
      const ref = idx === 0 ? undefined : referenceTransients(id);
      const pocket = estimatePocketShift(layer.rawBuffer, engine.sampleRate, totalB, { referenceTransients: ref });
      layer.autoPocketMs = pocket.shiftMs;
      layer.pocketShiftMs = pocket.shiftMs;
      // Keep Auto-Pocket 100% bit-exact lossless (circular shift only) — never silently force WSOLA tightening!
      processAndPushLayer(layer, totalB, idx === 0);
      syncPublicLayers();
      scheduleAutoSave();
      setStatusNote(
        layer.tighten > 0
          ? `${layer.name} aligned (pocket ${pocket.shiftMs >= 0 ? "+" : ""}${pocket.shiftMs} ms, tighten ${layer.tighten}%).`
          : `${layer.name} pocket aligned (${pocket.shiftMs >= 0 ? "+" : ""}${pocket.shiftMs} ms · lossless raw audio).`,
      );
    },
    [processAndPushLayer, referenceTransients, scheduleAutoSave, syncPublicLayers],
  );

  const toggleSolo = useCallback((id: string) => {
    setSoloId((prev) => {
      const next = prev === id ? null : id;
      engineRef.current?.setSolo(next);
      return next;
    });
  }, []);

  const removeLayer = useCallback(
    (id: string) => {
      const active = getActivePart();
      const removed = active.layers.find((l) => l.id === id);
      if (!removed) return;
      rememberRemovedTrack(active, removed);
      active.layers = active.layers.filter((l) => l.id !== id);
      internalLayers.current = active.layers;
      engineRef.current?.removeLayer(id);
      if (soloId === id) {
        setSoloId(null);
        engineRef.current?.setSolo(null);
      }
      setBlocks((prev) => removeLayerFromArrangement(prev, id));
      if (active.layers.length === 0) {
        active.barHistory = [];
        engineRef.current?.stopTransport();
        drumsPlayingRef.current = false;
        setDrumsPlaying(false);
        setPendingCut(null);
        setBlocks([]);
        setArrangementModeState(false);
        setSoloBlockId(null);
        setBeat(IDLE_BEAT);
        setPhase("empty");
        syncPublicLayers();
        if (hasAnyRecordedLayers()) scheduleAutoSave();
        setStatusNote(`All tracks removed from ${active.label}.`);
        return;
      }
      // Deleting the long overdub that expanded the loop automatically restores the shorter base loop!
      const minNeeded = requiredPartBars(active.layers, active.bars);
      if (active.bars > minNeeded && active.barHistory.length === 0) {
        rescalePartToBars(active, minNeeded);
        scheduleAutoSave();
        setStatusNote(`Track removed · restored loop to ${minNeeded} ${minNeeded === 1 ? "bar" : "bars"}.`);
        return;
      }
      syncPublicLayers();
      scheduleAutoSave();
    },
    [getActivePart, hasAnyRecordedLayers, rememberRemovedTrack, rescalePartToBars, scheduleAutoSave, soloId, syncPublicLayers],
  );

  /** Bring back the track or part removed last (by Undo or by its delete button), sound and mix included. */
  const restoreRemoved = useCallback(() => {
    const engine = engineRef.current;
    const item = removedRef.current[removedRef.current.length - 1];
    if (!engine || !item) return;
    const p = phaseRef.current;
    if (p !== "empty" && p !== "stopped" && p !== "playing") return;

    // Everything that can stand in the way is checked before anything changes
    const reclaimTempo = () => {
      if (hasAnyRecordedLayers()) return;
      // The tempo unlocks once nothing is recorded; the audio still has the tempo it was played at.
      setBpmState(item.bpm);
      setBeatsPerBarState(item.beatsPerBar);
    };

    if (item.kind === "part") {
      if (partsRef.current.length >= MAX_SONG_PARTS) {
        setError(`The song is full. Remove a part to restore ${item.part.name}.`);
        return;
      }
      reclaimTempo();
      const next = [...partsRef.current];
      next.splice(Math.min(item.index, next.length), 0, item.part);
      partsRef.current = next;
      for (const l of item.part.layers) dirtyAudioIdsRef.current.add(l.id);
      setRemoved(removedRef.current.slice(0, -1));
      syncPublicLayers();
      scheduleAutoSave();
      setError("");
      return;
    }

    const part = partsRef.current.find((x) => x.id === item.partId);
    if (!part) {
      setRemoved(removedRef.current.slice(0, -1));
      return;
    }
    if (part.id !== activePartIdRef.current && p === "playing") {
      setError(`Switch to ${part.label} · ${part.name} to restore ${item.layer.name}.`);
      return;
    }

    const wasEmpty = part.layers.length === 0;
    const nextLayers = [...part.layers];
    nextLayers.splice(Math.min(item.index, nextLayers.length), 0, item.layer);
    const bars = restoredPartBars(nextLayers, wasEmpty ? item.bars : part.bars, MAX_LOOP_BARS);
    if (bars === null) {
      setError(`${item.layer.name} no longer fits this loop's length.`);
      return;
    }
    if (part.id !== activePartIdRef.current) selectPart(part.id);
    reclaimTempo();
    setError("");
    setRemoved(removedRef.current.slice(0, -1));
    dirtyAudioIdsRef.current.add(item.layer.id);
    // Back into the song blocks it played in; removing the last track took the whole arrangement with it
    if (settingsRef.current.blocks.length === 0) {
      setBlocks(item.blocks);
      setArrangementModeState(item.arranged);
    } else {
      const playedIn = new Set(item.blocks.filter((b) => b.activeLayerIds.includes(item.layer.id)).map((b) => b.id));
      setBlocks((prev) =>
        prev.map((b) =>
          playedIn.has(b.id) && !b.activeLayerIds.includes(item.layer.id)
            ? { ...b, activeLayerIds: [...b.activeLayerIds, item.layer.id] }
            : b,
        ),
      );
    }
    part.layers = nextLayers;
    internalLayers.current = nextLayers;

    if (wasEmpty) {
      engine.stopTransport();
      drumsPlayingRef.current = false;
      setDrumsPlaying(false);
      setBeat(IDLE_BEAT);
      part.bars = bars;
      part.barHistory = [...item.barHistory];
      setActiveBars(bars);
      if (settingsRef.current.barChoice !== "free") setBarChoiceState(bars);
      engine.loadPartLayers(nextLayers.map(toPlaybackConfig), {
        bpm: item.bpm,
        beatsPerBar: item.beatsPerBar,
        totalBeats: bars * item.beatsPerBar,
        loopSamples: item.layer.rawBuffer.length,
        grooveAllowed: partPlayModeRef.current === "chain" ? part.groove : true,
      });
      setPhase("stopped");
    } else if (bars !== part.bars || item.layer.rawBuffer.length !== part.layers.find((l) => l.id !== item.layer.id)?.rawBuffer.length) {
      rescalePartToBars(part, bars);
    } else {
      engine.upsertLayer(toPlaybackConfig(item.layer));
    }
    syncPublicLayers();
    scheduleAutoSave();
    setStatusNote(`Restored ${item.layer.name}.`);
  }, [hasAnyRecordedLayers, rescalePartToBars, scheduleAutoSave, selectPart, setRemoved, syncPublicLayers]);

  // Song Block Arrangement actions
  const setArrangementMode = useCallback((enabled: boolean) => {
    setArrangementModeState(enabled);
    if (enabled && settingsRef.current.blocks.length === 0 && internalLayers.current.length > 0) {
      setBlocks(buildAutoArrangement(internalLayers.current.map((l) => l.id)));
    }
    if (!enabled) setSoloBlockId(null);
  }, []);

  const autoBuildArrangement = useCallback(() => {
    const ids = internalLayers.current.map((l) => l.id);
    if (ids.length === 0) return;
    setBlocks(buildAutoArrangement(ids));
    setSoloBlockId(null);
    setArrangementModeState(true);
    setStatusNote("Built song blocks (Intro → Verse → Chorus → Outro). Click any track cell to customize.");
  }, []);

  const addBlock = useCallback((name?: string) => {
    const ids = internalLayers.current.map((l) => l.id);
    setBlocks((prev) => [...prev, createBlock(name ?? `Part ${prev.length + 1}`, ids, 2, true)]);
    setArrangementModeState(true);
  }, []);

  const updateBlock = useCallback((id: string, patch: { name?: string; repeats?: number; groove?: boolean }) => {
    setBlocks((prev) =>
      prev.map((b) => {
        if (b.id !== id) return b;
        return {
          ...b,
          name: patch.name !== undefined ? patch.name.slice(0, 18) : b.name,
          repeats: patch.repeats !== undefined ? clampBlockRepeats(patch.repeats) : b.repeats,
          groove: patch.groove !== undefined ? patch.groove : b.groove,
        };
      }),
    );
  }, []);

  const toggleBlockLayer = useCallback((blockId: string, layerId: string) => {
    setBlocks((prev) => toggleLayerInBlock(prev, blockId, layerId));
    setArrangementModeState(true);
  }, []);

  const duplicateBlock = useCallback((blockId: string) => {
    setBlocks((prev) => duplicateArrangementBlock(prev, blockId));
  }, []);

  const moveBlock = useCallback((blockId: string, delta: -1 | 1) => {
    setBlocks((prev) => moveArrangementBlock(prev, blockId, delta));
  }, []);

  const removeBlock = useCallback((blockId: string) => {
    setBlocks((prev) => removeArrangementBlock(prev, blockId));
    setSoloBlockId((prev) => (prev === blockId ? null : prev));
  }, []);

  const toggleSoloBlock = useCallback((blockId: string) => {
    setSoloBlockId((prev) => (prev === blockId ? null : blockId));
    setArrangementModeState(true);
  }, []);

  const renderWav = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const s = settingsRef.current;
    const recordedParts = partsRef.current.filter((p) => p.layers.length > 0);
    if (partPlayModeRef.current === "chain" && recordedParts.length >= 2) {
      const sections: ExportPartSection[] = recordedParts.map((p) => ({
        loopSamples: p.layers[0].rawBuffer.length,
        repeats: p.repeats,
        layers: p.layers.map(toPlaybackConfig),
      }));
      setStatusNote(`Rendering chained ${recordedParts.length}-part song WAV…`);
      void engine.exportPartsWavWithFx(sections).then((bytes) => {
        if (!bytes) return;
        const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
        downloadBlob(blob, `piekey-song-${s.bpm}bpm-${recordedParts.length}parts.wav`);
        setStatusNote(`Exported ${recordedParts.length}-part song WAV.`);
      });
      return;
    }
    const activeBlocks = s.arrangementMode && s.blocks.length > 0 ? s.blocks : undefined;
    setStatusNote(activeBlocks ? "Rendering arranged song WAV with FX…" : "Rendering stereo WAV with FX…");
    void (async () => {
      if (!engineLayersSyncedRef.current) {
        await engine.init();
        const active = getActivePart();
        const first = active.layers[0];
        if (first) {
          engine.loadPartLayers(active.layers.map(toPlaybackConfig), {
            bpm: s.bpm,
            beatsPerBar: s.beatsPerBar,
            totalBeats: active.bars * s.beatsPerBar,
            loopSamples: first.rawBuffer.length,
            grooveAllowed: partPlayModeRef.current === "chain" ? active.groove : true,
          });
          engineLayersSyncedRef.current = true;
        }
      }
      const bytes = await engine.exportMixWavWithFx(2, activeBlocks);
      if (!bytes) return;
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
      downloadBlob(blob, activeBlocks
        ? `piekey-song-${s.bpm}bpm-${s.blocks.length}blocks.wav`
        : `piekey-loop-${s.bpm}bpm-${s.activeBars}bars.wav`);
      setStatusNote(
        activeBlocks
          ? `Exported full ${s.blocks.length}-block song WAV with per-track FX.`
          : "Exported 2-cycle stereo WAV mix with FX.",
      );
    })();
  }, [getActivePart]);

  const exportWav = useCallback(() => {
    if (tuningRef.current.size === 0) {
      renderWav();
      return;
    }
    setStatusNote("Finishing autotune, then exporting…");
    void (async () => {
      // Finishing one take can start the next step of it: effects first, then autotune
      while (tuningRef.current.size > 0) await Promise.allSettled([...tuningRef.current]);
      if (aliveRef.current) renderWav();
    })();
  }, [renderWav]);

  /** Built-in 10-click Sync Check: measures round-trip hardware lag using Piekey's proven `fitLatency`. */
  const cancelCalibration = useCallback(() => {
    calibCleanup.current?.();
    calibCleanup.current = null;
    setCalibration(null);
    if (phaseRef.current === "calibrating") {
      setPhase(internalLayers.current.length > 0 ? "stopped" : "empty");
    }
  }, []);

  const startCalibration = useCallback(() => {
    void (async () => {
      const ok = await prepareForRecording();
      if (!ok) return;
      const engine = engineRef.current;
      if (!engine) return;
      engine.stopTransport();
      calibCleanup.current?.();

      const totalClicks = 10;
      const calibBpm = 92;
      const spb = 60 / calibBpm;
      const rawCtx = Tone.getContext().rawContext as AudioContext;
      const sr = engine.sampleRate;
      const out = createBus("click", -2);
      const shots = new OneShots();
      const t0 = rawCtx.currentTime + 0.35;
      const originFrame = Math.max(0, Math.round((t0 - 0.12) * sr));
      const clickLocalFrames: number[] = [];

      // Record directly on LooperAudioEngine's own AudioWorklet capture ring buffer so we measure
      // the EXACT end-to-end round-trip on the same AudioContext clock that recording uses!
      engine.beginCaptureRetention(originFrame);

      for (let i = 0; i < totalClicks; i++) {
        const at = t0 + i * spb;
        clickLocalFrames.push(Math.round(at * sr) - originFrame);
        shots.play(clickBuffer(i % 4 === 0), out.node, at, i % 4 === 0 ? 0.78 : 0.56);
      }

      // Live visual hit counter while the user plucks/claps along.
      let liveHits = 0;
      let prevRms = 0;
      let lastHitAt = 0;
      engine.setInputRmsListener((rms) => {
        const nowMs = performance.now();
        if (rms > 0.014 && rms > prevRms * 1.9 && nowMs - lastHitAt > 240) {
          liveHits++;
          lastHitAt = nowMs;
        }
        prevRms = prevRms * 0.7 + rms * 0.3;
      });

      setPhase("calibrating");
      setCalibration({
        running: true,
        beatsPlayed: 0,
        totalBeats: totalClicks,
        heardCount: 0,
        message: "Pluck one muted string (or clap) right on each click…",
      });

      const progressTimer = window.setInterval(() => {
        const elapsed = rawCtx.currentTime - t0;
        const played = Math.max(0, Math.min(totalClicks, Math.floor(elapsed / spb) + 1));
        setCalibration((prev) =>
          prev ? { ...prev, beatsPlayed: played, heardCount: liveHits } : null,
        );
      }, 60);

      const finishTimer = window.setTimeout(() => {
        const totalFrames = Math.round((totalClicks * spb + 0.65) * sr);
        const captured = engine.extractFrames(originFrame, totalFrames);
        cleanup();
        const fitted = fitLooperRoundTripMs(captured, sr, clickLocalFrames);
        if (fitted !== null) {
          saveLooperRoundTripMs(fitted.roundTripMs);
          saveLooperOffsetTrim(0);
          setOffsetTrimState(0);
          setCalibRevision((r) => r + 1);
          setStatusNote(
            `Sync calibrated! Measured ${fitted.roundTripMs} ms true round-trip (±${fitted.scatterMs} ms across ${fitted.matchedCount} hits) — tracks will lock dead-on.`,
          );
        } else {
          setStatusNote("Could not read a steady pulse — try plucking louder on the clicks, or nudge Sync trim manually.");
        }
        setCalibration(null);
        setPhase(internalLayers.current.length > 0 ? "stopped" : "empty");
      }, Math.round((totalClicks * spb + 0.75) * 1000));

      const cleanup = () => {
        window.clearInterval(progressTimer);
        window.clearTimeout(finishTimer);
        engine.setInputRmsListener(null);
        engine.endCaptureRetention();
        shots.stopAll();
        try { out.dispose(); } catch { /* ignore */ }
      };
      calibCleanup.current = cleanup;
    })();
  }, [prepareForRecording]);

  const setBpm = useCallback(
    (next: number) => {
      if (hasAnyRecordedLayers()) return;
      const clamped = clampToolBpm(next);
      setBpmState(clamped);
      if (drumsPlayingRef.current && engineRef.current?.isJamOnly()) {
        engineRef.current.updateJamTempo(clamped, settingsRef.current.beatsPerBar);
      }
    },
    [hasAnyRecordedLayers],
  );

  const setBeatsPerBar = useCallback(
    (next: number) => {
      if (hasAnyRecordedLayers()) return;
      const clamped = Math.max(2, Math.min(7, Math.round(next)));
      setBeatsPerBarState(clamped);
      if (drumsPlayingRef.current && engineRef.current?.isJamOnly()) {
        engineRef.current.updateJamTempo(settingsRef.current.bpm, clamped);
      }
    },
    [hasAnyRecordedLayers],
  );

  const setBarChoice = useCallback((next: BarChoice) => {
    if (internalLayers.current.length > 0) return;
    if (next === "free") {
      setBarChoiceState("free");
    } else {
      const clamped = clampLoopBars(next);
      setBarChoiceState(clamped);
      setActiveBars(clamped);
      getActivePart().bars = clamped;
      syncPublicLayers();
    }
  }, [getActivePart, syncPublicLayers]);

  const setGroove = useCallback(
    (next: GrooveStyle) => {
      setGrooveState(next);
      if (next !== "off") {
        setGrooveMuted(false);
      } else if (drumsPlayingRef.current && phaseRef.current === "empty") {
        engineRef.current?.stopTransport();
        drumsPlayingRef.current = false;
        setDrumsPlaying(false);
        setBeat(IDLE_BEAT);
      }
      if (hasAnyRecordedLayers()) scheduleAutoSave();
    },
    [hasAnyRecordedLayers, scheduleAutoSave],
  );

  const setGrooveGain = useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(1, next));
      setGrooveGainState(clamped);
      saveGrooveGain(clamped);
      if (hasAnyRecordedLayers()) scheduleAutoSave();
    },
    [hasAnyRecordedLayers, scheduleAutoSave],
  );

  /** Independent drum groove toggle: starts/stops free Drum Jam when empty, or mutes/unmutes drums over a loop! */
  const toggleDrums = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || phaseRef.current === "calibrating") return;

    if (phaseRef.current === "empty") {
      if (drumsPlayingRef.current) {
        engine.stopTransport();
        drumsPlayingRef.current = false;
        setDrumsPlaying(false);
        setBeat(IDLE_BEAT);
        setStatusNote("Drums stopped.");
      } else {
        const s = settingsRef.current;
        const style: GrooveStyle = s.groove === "off" ? "drums" : s.groove;
        if (s.groove === "off") setGrooveState("drums");
        setGrooveMuted(false);
        void engine.init().then(() => {
          if (phaseRef.current !== "empty") return;
          engine.startGrooveJam({
            bpm: settingsRef.current.bpm,
            beatsPerBar: settingsRef.current.beatsPerBar,
            style,
            gain: settingsRef.current.grooveGain,
          });
          drumsPlayingRef.current = true;
          setDrumsPlaying(true);
          setStatusNote("Drums rolling — jam freely, press Space to punch in on Beat 1.");
        });
      }
      return;
    }

    // While a loop is active or stopped: toggle groove mute (auto-switching off -> drums if needed)
    if (settingsRef.current.groove === "off") {
      setGrooveState("drums");
      setGrooveMuted(false);
    } else {
      setGrooveMuted((m) => !m);
    }
    if (hasAnyRecordedLayers()) scheduleAutoSave();
  }, [hasAnyRecordedLayers, scheduleAutoSave]);

  const toggleGrooveMute = useCallback(() => {
    setGrooveMuted((m) => !m);
    if (hasAnyRecordedLayers()) scheduleAutoSave();
  }, [hasAnyRecordedLayers, scheduleAutoSave]);
  const toggleAutoFadeClick = useCallback(() => setAutoFadeClick((v) => !v), []);
  const toggleAutoAlign = useCallback(() => setAutoAlign((v) => !v), []);

  const setDefaultTighten = useCallback((percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    setDefaultTightenState(clamped);
    saveDefaultTighten(clamped);
  }, []);

  const setOffsetTrimMs = useCallback((ms: number) => {
    const clamped = Math.max(-180, Math.min(260, Math.round(ms)));
    setOffsetTrimState(clamped);
    saveLooperOffsetTrim(clamped);
  }, []);

  const updateMonitor = useCallback(
    (patch: MonitorSettingsPatch) => {
      // Any explicit user choice to enable monitoring confirms intent even before input devices populate.
      if (patch.mode && patch.mode !== "off") {
        setMicMonitorConfirmed(true);
        rigRef.current?.wake();
        if (input.status !== "listening" || input.paused) {
          void input.start();
        }
      }
      setMonitorSettingsState((prev) => {
        const next = mergeMonitorPatch(prev, patch);
        saveMonitorSettings(next);
        return next;
      });
    },
    [input],
  );

  const setMonitorMode = useCallback(
    (next: MonitorMode) => {
      updateMonitor({ mode: next });
    },
    [updateMonitor],
  );

  const wakeMonitor = useCallback(() => {
    setMicMonitorConfirmed(true);
    rigRef.current?.wake();
    if (input.status !== "listening" || input.paused) {
      void input.start();
    }
  }, [input]);

  const toggleMonitor = useCallback(() => {
    setMonitorMode(effectiveMonitorMode === "off" ? "live" : effectiveMonitorMode === "live" ? "rec" : "off");
  }, [effectiveMonitorMode, setMonitorMode]);

  const setMonitorOutputId = useCallback((id: string) => {
    setMonitorOutputIdState(id);
  }, []);

  const updatePedalboard = useCallback((patch: PedalboardPatch) => {
    setPedalboardState((prev) => {
      const next = mergePedalboardPatch(prev, patch);
      savePedalboardState(next);
      return next;
    });
  }, []);

  const applyPedalPreset = useCallback((presetId: string) => {
    const preset = PEDALBOARD_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const next = mergePedalboardPatch(defaultPedalboardState(), preset.state);
    setPedalboardState(next);
    savePedalboardState(next);
  }, []);

  const resetPedalboard = useCallback(() => {
    const next = defaultPedalboardState();
    setPedalboardState(next);
    savePedalboardState(next);
  }, []);

  const updateVocalboard = useCallback((patch: VocalBoardPatch) => {
    setVocalboardState((prev) => {
      const next = mergeVocalBoardPatch(prev, patch);
      saveVocalBoardState(next);
      return next;
    });
  }, []);

  const applyVocalPreset = useCallback((presetId: string) => {
    const preset = VOCAL_BOARD_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    const next = mergeVocalBoardPatch(defaultVocalBoardState(), preset.state);
    setVocalboardState(next);
    saveVocalBoardState(next);
  }, []);

  const resetVocalboard = useCallback(() => {
    const next = defaultVocalBoardState();
    setVocalboardState(next);
    saveVocalBoardState(next);
  }, []);

  const togglePrintPedals = useCallback(() => {
    setPrintPedalsState((prev) => {
      const next = !prev;
      savePrintPedals(next);
      return next;
    });
  }, []);

  const toggleSwitchTrigger = useCallback(() => {
    setSwitchTriggerModeState((prev) => {
      let next: SwitchTriggerMode;
      if (switchInputKind === "interface") {
        next = prev === "off" ? "auto" : "off";
      } else {
        // On a built-in/room mic: cycle auto (paused) -> on (forced) -> off (disabled) -> auto
        next = prev === "on" ? "auto" : "on";
      }
      saveSwitchTriggerMode(next);
      return next;
    });
  }, [switchInputKind]);

  const setSwitchSensitivity = useCallback((next: SwitchSensitivity) => {
    setSwitchSensitivityState(next);
    saveSwitchSensitivity(next);
  }, []);

  const setInputChannel = useCallback((next: InputChannelMode) => {
    setInputChannelState(next);
    saveInputChannelMode(next);
  }, []);

  const getPhase = useCallback(() => engineRef.current?.getTransportPhase() ?? {
    playing: false,
    countingIn: false,
    countInBeat: 0,
    countInBeats: 0,
    cycle: 0,
    phase: 0,
    beatInLoop: 0,
    beatInBar: 0,
    barIndex: 0,
    heardTimeS: 0,
    arrangementBlockIndex: -1,
    arrangementRepeatIndex: 0,
    arrangementTotalCycles: 0,
  }, []);

  /** Live bar/beat/cycle counter for an active recording or multi-cycle overdub pass. */
  const getTakeProgress = useCallback((): TakeProgress | null => {
    const engine = engineRef.current;
    const job = jobRef.current;
    if (!engine || !job) return null;
    const p = phaseRef.current;
    if (p !== "recording" && p !== "overdubbing") return null;
    const sr = engine.sampleRate;
    const spb = 60 / job.bpm;
    const elapsedBeats = Math.max(0, (engine.currentFrame - job.startFrame) / (spb * sr));
    const bpb = settingsRef.current.beatsPerBar;
    const bar = Math.floor(elapsedBeats / bpb) + 1;
    const beatInBar = Math.floor(elapsedBeats % bpb) + 1;
    const baseBars = Math.max(1, settingsRef.current.activeBars);
    const cycle = job.kind === "overdub" ? Math.floor((bar - 1) / baseBars) + 1 : 1;
    return { bar, beat: beatInBar, cycle, dynamic: job.dynamic };
  }, []);

  const getInputLevel = useCallback(() => engineRef.current?.getLiveInputLevel() ?? input.level.current, [input]);
  const getMonitorMeters = useCallback<() => MonitorMeters>(
    () =>
      rigRef.current?.getMeters() ?? {
        input: 0,
        output: 0,
        clipping: false,
        latencyMs: 0,
        state: "off",
        activeRig: activeLiveRig,
      },
    [activeLiveRig],
  );

  const roundTripMs = useMemo(() => {
    void calibRevision;
    return Math.max(0, (engineRef.current?.estimatedRoundTripMs() ?? 75) + offsetTrimMs);
  }, [offsetTrimMs, calibRevision]);

  const latencyCalibrated = useMemo(() => {
    void calibRevision;
    return loadLooperRoundTripMs() !== null;
  }, [calibRevision]);

  // ---------- Loop Library management actions ----------

  const renameCurrentSession = useCallback(
    (name: string) => {
      const clipped = name.slice(0, 48);
      sessionNameRef.current = clipped;
      setSessionNameState(clipped);
      if (hasAnyRecordedLayers()) {
        scheduleAutoSave();
      } else if (activeSessionIdRef.current) {
        const sid = activeSessionIdRef.current;
        void updateLoopSessionMeta(sid, { name: clipped }).then(() => {
          setLibrarySessions(loadLoopLibraryIndex());
        });
      }
    },
    [hasAnyRecordedLayers, scheduleAutoSave],
  );

  const saveCurrentSessionNow = useCallback(() => {
    if (!hasAnyRecordedLayers()) return;
    scheduleAutoSave(true);
  }, [hasAnyRecordedLayers, scheduleAutoSave]);

  const saveSessionCopy = useCallback(() => {
    if (!hasAnyRecordedLayers()) return;
    const base = (sessionNameRef.current || defaultLoopSessionName(settingsRef.current.bpm))
      .replace(/\s*\(copy(?:\s+\d+)?\)$/i, "")
      .trim();
    const copyName = `${base || "Loop"} (copy)`.slice(0, 48);
    clearPendingSaveTimer();
    void persistActiveSession({ forceNewId: true, overrideName: copyName }).then(() => {
      setStatusNote(`Saved copy "${copyName}" to Library.`);
    });
  }, [clearPendingSaveTimer, hasAnyRecordedLayers, persistActiveSession]);

  const newSession = useCallback(() => {
    leaveWorkspace(() => {
      setError("");
      resetWorkspace("New loop ready — press Space to record.");
    });
  }, [leaveWorkspace, resetWorkspace]);

  const loadSavedSession = useCallback(
    (sessionId: string) => {
      if (phaseRef.current === "calibrating" || phaseRef.current === "recording" || phaseRef.current === "overdubbing") {
        return;
      }
      const gen = ++sessionLoadGenRef.current; // from the click on: a loop asked for earlier must not arrive over this one
      leaveWorkspace(() => void (async () => {
        if (sessionLoadGenRef.current !== gen) return;
        let loaded: LoadedLoopSession | null;
        try {
          loaded = await loadLoopSession(sessionId);
        } catch {
          if (sessionLoadGenRef.current === gen) setError("This loop could not be read just now. It is still saved: try again.");
          return;
        }
        if (sessionLoadGenRef.current !== gen) return;
        if (!loaded) {
          setError("Saved loop audio could not be found in browser storage.");
          setLibrarySessions(await listLoopSessions());
          return;
        }
        setError("");
        applyLoadedSession(loaded, false);
        setLibrarySessions(loadLoopLibraryIndex());
      })());
    },
    [applyLoadedSession, leaveWorkspace],
  );

  const renameSavedSession = useCallback((sessionId: string, name: string) => {
    const clean = name.trim().slice(0, 48) || "Untitled Loop";
    if (activeSessionIdRef.current === sessionId) {
      sessionNameRef.current = clean;
      setSessionNameState(clean);
    }
    setLibrarySessions((prev) =>
      sortLoopSummaries(prev.map((s) => (s.id === sessionId ? { ...s, name: clean, updatedAt: Date.now() } : s))),
    );
    void updateLoopSessionMeta(sessionId, { name: clean }).then(() => {
      setLibrarySessions(loadLoopLibraryIndex());
    });
  }, []);

  const toggleStarSavedSession = useCallback((sessionId: string) => {
    const current = loadLoopLibraryIndex().find((s) => s.id === sessionId);
    const nextStarred = !(current?.starred ?? (activeSessionIdRef.current === sessionId ? sessionStarredRef.current : false));
    if (activeSessionIdRef.current === sessionId) {
      sessionStarredRef.current = nextStarred;
      setSessionStarredState(nextStarred);
    }
    setLibrarySessions((prev) =>
      sortLoopSummaries(prev.map((s) => (s.id === sessionId ? { ...s, starred: nextStarred } : s))),
    );
    void updateLoopSessionMeta(sessionId, { starred: nextStarred }).then(() => {
      setLibrarySessions(loadLoopLibraryIndex());
    });
  }, []);

  const duplicateSavedSession = useCallback((sessionId: string) => {
    void duplicateLoopSession(sessionId).then((copy) => {
      setLibrarySessions(loadLoopLibraryIndex());
      if (copy) setStatusNote(`Duplicated "${copy.name}".`);
    });
  }, []);

  const deleteSavedSession = useCallback(
    (sessionId: string) => {
      if (activeSessionIdRef.current === sessionId) {
        clearPendingSaveTimer();
        activeSessionIdRef.current = null;
        sessionStarredRef.current = false;
        setActiveSessionIdState(null);
        setSessionStarredState(false);
        setSessionSaveState("idle");
      }
      setLibrarySessions((prev) => prev.filter((s) => s.id !== sessionId));
      void deleteLoopSession(sessionId).then(() => {
        setLibrarySessions(loadLoopLibraryIndex());
        setStatusNote("Deleted saved loop from Library.");
      });
    },
    [clearPendingSaveTimer],
  );

  return {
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
    getPhase,
    getTakeProgress,
    getInputLevel,
    getMonitorMeters,
    setBpm,
    setBeatsPerBar,
    setBarChoice,
    setStartMode,
    setGroove,
    setGrooveGain,
    toggleDrums,
    toggleGrooveMute,
    toggleAutoFadeClick,
    toggleAutoAlign,
    setDefaultTighten,
    setOffsetTrimMs,
    toggleMonitor,
    setMonitorMode,
    updateMonitor,
    wakeMonitor,
    setMonitorOutputId,
    updatePedalboard,
    applyPedalPreset,
    resetPedalboard,
    updateVocalboard,
    applyVocalPreset,
    resetVocalboard,
    togglePrintPedals,
    toggleSwitchTrigger,
    setSwitchSensitivity,
    setInputChannel,
    endTakeAtBar,
    pedalPress,
    togglePlayStop,
    undoLayer,
    restoreRemoved,
    clearAll,
    doubleLoopLength,
    shrinkLoopLength,
    updateLayer,
    autoAlignLayer,
    toggleSolo,
    removeLayer,
    selectPart,
    startNewPart,
    updatePart,
    removePart,
    setPartPlayMode,
    setArrangementMode,
    autoBuildArrangement,
    addBlock,
    updateBlock,
    toggleBlockLayer,
    duplicateBlock,
    moveBlock,
    removeBlock,
    toggleSoloBlock,
    exportWav,
    startCalibration,
    cancelCalibration,
    renameCurrentSession,
    saveCurrentSessionNow,
    saveSessionCopy,
    newSession,
    loadSavedSession,
    renameSavedSession,
    toggleStarSavedSession,
    duplicateSavedSession,
    deleteSavedSession,
  };
}
