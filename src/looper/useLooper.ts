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
  applyVocalAutotune,
  defaultAutotuneSettings,
  type AutotuneSettings,
} from "./autotune";
import {
  alignFreeLoop,
  computeWaveformPeaks,
  conditionLoopTake,
  detectLoopTransients,
  estimatePocketShift,
  fitLooperRoundTripMs,
  tightenLoopGroove,
  wrapLoopBuffer,
  type TightenMarker,
  type WaveformBucket,
} from "./dsp";
import { LooperAudioEngine, type TransportPhase } from "./engine";
import {
  defaultPedalboardState,
  hasPedalProcessing,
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
  loadInputChannelMode,
  loadLooperOffsetTrim,
  loadLooperRoundTripMs,
  loadSwitchSensitivity,
  loadSwitchTriggerMode,
  MAX_LOOP_BARS,
  resolveDynamicBarCut,
  resolveDynamicCycleCut,
  saveDefaultTighten,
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
}

interface InternalLayer extends LooperLayer {
  rawBuffer: Float32Array; // cleaned, latency-compensated, tail-wrapped mono take
  processedBuffer: Float32Array;
  transientSamples: number[];
  printGen?: number;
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
  // Tracks & Song Arrangement state
  layers: LooperLayer[];
  soloId: string | null;
  arrangementMode: boolean;
  blocks: ArrangementBlock[];
  soloBlockId: string | null;
  canUndo: boolean;
  statusNote: string;
  error: string;
  beat: BeatSignal;
  calibration: CalibrationStatus | null;
  getPhase(): TransportPhase;
  getTakeProgress(): TakeProgress | null;
  getInputLevel(): number;
  getMonitorMeters(): MonitorMeters;
  setBpm(next: number): void;
  setBeatsPerBar(next: number): void;
  setBarChoice(next: BarChoice): void;
  setStartMode(next: StartMode): void;
  setGroove(next: GrooveStyle): void;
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
  clearAll(): void;
  doubleLoopLength(): void;
  updateLayer(id: string, patch: LooperLayerPatch): void;
  autoAlignLayer(id: string): void;
  toggleSolo(id: string): void;
  removeLayer(id: string): void;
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
}

interface RecordingJob {
  kind: "first" | "overdub";
  /** True when the end is dynamically determined by the player's switch flip / Space press. */
  dynamic: boolean;
  /** True only when started via raw On-Strum in Dynamic mode with groove off (needs BPM auto-detection). */
  unquantizedFree: boolean;
  startFrame: number; // AudioContext frame of Beat 1 of the recorded pass
  endFrame: number | null; // null while open-ended dynamic recording / overdubbing
  loopSamples: number;
  baseLoopSamples: number; // Existing loop length for overdub cycle multiples
  totalBeats: number;
  bpm: number;
  bars: number;
  layerIndex: number;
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

  const [phase, setPhase] = useState<LooperPhase>("empty");
  const [bpm, setBpmState] = useState(() => clampToolBpm(initialBpm));
  const [beatsPerBar, setBeatsPerBarState] = useState(4);
  // Default to Dynamic ("free"): switch flip starts 1-bar count-in, records indefinitely until you flip to end!
  const [barChoice, setBarChoiceState] = useState<BarChoice>("free");
  const [activeBars, setActiveBars] = useState(4);
  const [startMode, setStartMode] = useState<StartMode>("count-in");
  const [groove, setGrooveState] = useState<GrooveStyle>("drums");
  const [grooveMuted, setGrooveMuted] = useState(false);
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

  // Multi-track layers & Song Block Arrangement
  const [soloId, setSoloId] = useState<string | null>(null);
  const [layers, setLayers] = useState<LooperLayer[]>([]);
  const [arrangementMode, setArrangementModeState] = useState(false);
  const [blocks, setBlocks] = useState<ArrangementBlock[]>([]);
  const [soloBlockId, setSoloBlockId] = useState<string | null>(null);

  const [statusNote, setStatusNote] = useState(
    "Flip your pickup switch (or press Space) to count in and record — flip again after your last bar to loop in-phase.",
  );
  const [error, setError] = useState("");
  const [beat, setBeat] = useState<BeatSignal>(IDLE_BEAT);
  const [calibration, setCalibration] = useState<CalibrationStatus | null>(null);
  const [calibRevision, setCalibRevision] = useState(0);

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

  const syncPublicLayers = useCallback(() => {
    setLayers(
      internalLayers.current.map(({ rawBuffer: _r, processedBuffer: _p, transientSamples: _t, printGen: _g, ...pub }) => pub),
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

  // Keep engine groove settings synced.
  useEffect(() => {
    engineRef.current?.setGroove(groove, grooveMuted);
  }, [groove, grooveMuted]);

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
      engine.stopTransport();
      engine.setMonitor(false);
    }
  }, [active, inputReady, input]);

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

  // Full cleanup on unmount.
  useEffect(() => {
    return () => {
      clearPoll();
      clearTailTimers();
      calibCleanup.current?.();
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
      const hasTune = layer.autotune.amount > 0;

      // Fast transparent path: when pocketShift === 0, tighten === 0 and autotune === 0, pass raw guitar/voice straight through!
      if (layer.tighten === 0 && layer.pocketShiftMs === 0 && !hasTune) {
        layer.processedBuffer = layer.rawBuffer;
        layer.peaks = computeWaveformPeaks(layer.rawBuffer, 140);
        layer.markers = [];
        layer.alignedCount = 0;
        layer.medianErrorBeforeMs = null;
        layer.medianErrorAfterMs = null;
        layer.transientSamples = [];

        engine.upsertLayer({
          id: layer.id,
          samples: layer.rawBuffer,
          volume: layer.volume,
          pan: layer.pan,
          tone: layer.tone,
          fx: layer.fx,
          muted: layer.muted,
        });
        return;
      }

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
        layer.transientSamples = detectLoopTransients(buf, sr).map((t) => t.sample);
      } else {
        layer.markers = [];
        layer.alignedCount = 0;
        layer.medianErrorBeforeMs = null;
        layer.medianErrorAfterMs = null;
        layer.transientSamples = [];
      }

      if (hasTune) {
        buf = applyVocalAutotune(buf, sr, layer.autotune);
      }

      layer.processedBuffer = buf;
      layer.peaks = computeWaveformPeaks(buf, 140);

      engine.upsertLayer({
        id: layer.id,
        samples: buf,
        volume: layer.volume,
        pan: layer.pan,
        tone: layer.tone,
        fx: layer.fx,
        muted: layer.muted,
      });
    },
    [referenceTransients],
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

      // If an overdub spanned multiple cycles of the existing loop (e.g., 8 bars over a 4-bar riff),
      // seamlessly tile all existing shorter tracks to match the new expanded loop length!
      const expandCycles = job.kind === "overdub" ? Math.max(1, job.expandCycles ?? 1) : 1;
      if (expandCycles > 1 && internalLayers.current.length > 0) {
        for (const existing of internalLayers.current) {
          const tiled = new Float32Array(existing.rawBuffer.length * expandCycles);
          for (let c = 0; c < expandCycles; c++) {
            tiled.set(existing.rawBuffer, c * existing.rawBuffer.length);
          }
          existing.rawBuffer = tiled;
        }
        setActiveBars(job.bars);
        engine.reanchorLoop({
          bpm: job.bpm,
          beatsPerBar: settingsRef.current.beatsPerBar,
          totalBeats: job.totalBeats,
          loopSamples: job.loopSamples,
          cycleStartTime: job.startFrame / sr,
        });
        for (let i = 0; i < internalLayers.current.length; i++) {
          processAndPushLayer(internalLayers.current[i], job.totalBeats, i === 0);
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
        return conditionLoopTake(wrapped, sr);
      };

      const alreadyPastTail =
        job.endFrame !== null &&
        engine.currentFrame >= job.endFrame + latencyFrames + tailFrames + 128;

      // Build ONCE with the full natural ring-out tail if it's already in the capture buffer!
      const rawImmediate = buildRaw(alreadyPastTail);
      if (alreadyPastTail) {
        engine.endCaptureRetention();
      }

      const mix = defaultLayerMix(job.layerIndex);
      const snap = settingsRef.current;
      const isVoiceCapture = snap.inputChannel === "ch2" || snap.monitorSettings.rigTarget === "vocal";
      const willPrintVocal = isVoiceCapture && snap.printPedals && hasVocalProcessing(snap.vocalboard);
      const id = `layer-${layerSerial.current++}`;
      const isLayerOne = job.kind === "first";
      const ref = isLayerOne ? undefined : referenceTransients();
      // Never shift Layer 1 off the player's Beat 1; only auto-pocket overdubs when Auto-Align is explicitly enabled.
      const pocket = snap.autoAlign && !isLayerOne
        ? estimatePocketShift(rawImmediate, sr, job.totalBeats, { referenceTransients: ref })
        : { shiftSamples: 0, shiftMs: 0, matchedCount: 0, medianScatterMs: 0 };

      const tone: LayerTone = isVoiceCapture ? "voice" : mix.tone;
      const layer: InternalLayer = {
        id,
        name: isVoiceCapture ? (internalLayers.current.some((l) => l.name === "Voice") ? `Voice ${job.layerIndex + 1}` : "Voice") : mix.name,
        tone,
        fx: isVoiceCapture ? (willPrintVocal ? defaultLayerFx("clean") : defaultLayerFx("voice")) : { ...mix.fx },
        autotune: isVoiceCapture ? { ...snap.vocalboard.pitch } : defaultAutotuneSettings(),
        volume: mix.volume,
        pan: isVoiceCapture ? 0 : mix.pan,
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
        rawBuffer: rawImmediate,
        processedBuffer: rawImmediate,
        transientSamples: [],
      };

      internalLayers.current = [...internalLayers.current, layer];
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

      processAndPushLayer(layer, job.totalBeats, isLayerOne);
      syncPublicLayers();

      const applyPrintedPedals = (targetLayer: InternalLayer, dryRaw: Float32Array) => {
        const s = settingsRef.current;
        if (!s.printPedals) return;
        const gen = (targetLayer.printGen ?? 0) + 1;
        targetLayer.printGen = gen;
        if (isVoiceCapture) {
          if (!hasVocalProcessing(s.vocalboard)) return;
          const vocalSnap = s.vocalboard;
          void renderVocalBoardOffline(dryRaw, sr, vocalSnap, job.bpm).then((printed) => {
            const live = internalLayers.current.find((item) => item.id === id);
            if (!live || live.printGen !== gen) return;
            live.rawBuffer = printed;
            processAndPushLayer(live, job.totalBeats, isLayerOne);
            syncPublicLayers();
          });
          return;
        }
        if (!hasPedalProcessing(s.pedalboard)) return;
        const pedalSnap = s.pedalboard;
        void renderPedalboardOffline(dryRaw, sr, pedalSnap, job.bpm).then((printed) => {
          const live = internalLayers.current.find((item) => item.id === id);
          if (!live || live.printGen !== gen) return;
          live.rawBuffer = printed;
          processAndPushLayer(live, job.totalBeats, isLayerOne);
          syncPublicLayers();
        });
      };

      applyPrintedPedals(layer, rawImmediate);

      // Auto-fade plain click once Layer 1 is rolling so you hear pure guitar.
      if (isLayerOne && settingsRef.current.autoFadeClick && settingsRef.current.groove === "click") {
        setGrooveMuted(true);
      }

      setPhase("playing");
      const shiftLabel = pocket.shiftMs !== 0 ? ` · pocket ${pocket.shiftMs > 0 ? "+" : ""}${pocket.shiftMs} ms` : "";
      const tightenLabel = layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null && layer.alignedCount > 0
        ? ` · tightened ±${layer.medianErrorBeforeMs}→±${layer.medianErrorAfterMs} ms`
        : "";
      const expandLabel = expandCycles > 1 ? ` (expanded loop ×${expandCycles} to ${job.bars} bars)` : "";
      setStatusNote(
        isLayerOne
          ? `Looping ${job.bars} ${job.bars === 1 ? "bar" : "bars"} in-phase${shiftLabel}${tightenLabel}. Flip switch to add a track · 2× flip to stop.`
          : `${layer.name} added${expandLabel}${shiftLabel}${tightenLabel}. Flip switch to add another track · 2× flip to stop.`,
      );

      // Stage 2 (only needed if full 320 ms ring-out tail hadn't arrived yet when cut fired):
      if (!alreadyPastTail) {
        const waitMs = Math.round((TAIL_WRAP_S + 0.08) * 1000 + latencyMs);
        const timerId = window.setTimeout(() => {
          tailTimers.current.delete(timerId);
          const live = internalLayers.current.find((item) => item.id === id);
          if (!live) {
            engine.endCaptureRetention();
            return;
          }
          const rawWithTail = buildRaw(true);
          engine.endCaptureRetention();
          live.rawBuffer = rawWithTail;
          live.tailWrapped = true;
          processAndPushLayer(live, job.totalBeats, isLayerOne);
          syncPublicLayers();
          applyPrintedPedals(live, rawWithTail);
        }, waitMs);
        tailTimers.current.add(timerId);
      }
    },
    [processAndPushLayer, referenceTransients, syncPublicLayers],
  );

  /** Finalize an unquantized On-Strum Free Layer 1 (no tempo grid) with automatic BPM/seam detection. */
  const finalizeUnquantizedFreeLoop = useCallback(
    (job: RecordingJob) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      const stopFrame = engine.currentFrame;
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
      });

      const totalB = aligned.estimatedBars * settingsRef.current.beatsPerBar;
      setBpmState(aligned.estimatedBpm);
      setActiveBars(aligned.estimatedBars);

      const mix = defaultLayerMix(0);
      const snap = settingsRef.current;
      const isVoiceCapture = snap.inputChannel === "ch2" || snap.monitorSettings.rigTarget === "vocal";
      const willPrintVocal = isVoiceCapture && snap.printPedals && hasVocalProcessing(snap.vocalboard);
      const id = `layer-${layerSerial.current++}`;
      const tone: LayerTone = isVoiceCapture ? "voice" : mix.tone;
      const layer: InternalLayer = {
        id,
        name: isVoiceCapture ? "Voice" : mix.name,
        tone,
        fx: isVoiceCapture ? (willPrintVocal ? defaultLayerFx("clean") : defaultLayerFx("voice")) : { ...mix.fx },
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
        rawBuffer: aligned.buffer,
        processedBuffer: aligned.buffer,
        transientSamples: [],
      };

      internalLayers.current = [layer];
      setBlocks((prev) => addLayerToArrangement(prev, id));
      engine.reanchorLoop({
        bpm: aligned.estimatedBpm,
        beatsPerBar: settingsRef.current.beatsPerBar,
        totalBeats: totalB,
        loopSamples: aligned.loopSamples,
        cycleStartTime: engine.currentTime + 0.02,
      });
      processAndPushLayer(layer, totalB, true);
      syncPublicLayers();

      if (snap.printPedals) {
        const renderPromise = isVoiceCapture
          ? (hasVocalProcessing(snap.vocalboard) ? renderVocalBoardOffline(aligned.buffer, sr, snap.vocalboard, aligned.estimatedBpm) : null)
          : (hasPedalProcessing(snap.pedalboard) ? renderPedalboardOffline(aligned.buffer, sr, snap.pedalboard, aligned.estimatedBpm) : null);
        if (renderPromise) {
          void renderPromise.then((printed) => {
            const live = internalLayers.current.find((item) => item.id === id);
            if (!live) return;
            live.rawBuffer = printed;
            processAndPushLayer(live, totalB, true);
            syncPublicLayers();
          });
        }
      }

      setPhase("playing");
      setStatusNote(
        aligned.snappedToRepeat
          ? `Seam snapped to your downbeat · ${aligned.estimatedBars} bars at ~${aligned.estimatedBpm} bpm.`
          : `Loop closed & smoothed · ${aligned.estimatedBars} bars at ~${aligned.estimatedBpm} bpm.`,
      );
    },
    [processAndPushLayer, syncPublicLayers],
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

      if ((phaseRef.current === "recording" || phaseRef.current === "overdubbing") && job.endFrame !== null) {
        const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settingsRef.current.offsetTrimMs);
        const latencyFrames = Math.round((latencyMs / 1000) * engine.sampleRate);
        if (nowFrame >= job.endFrame + latencyFrames + 256) {
          const done = job;
          jobRef.current = null;
          clearPoll();
          finalizeJob(done);
        }
      }
    }, 16);
  }, [clearPoll, finalizeJob]);

  /** Begin recording Layer 1. Dynamic ("free") stays open-ended until the player flips to cut! */
  const beginFirstLayer = useCallback(
    async (immediateFromStrumFrame?: number, triggeredBySwitch = false) => {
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
        setPhase("recording");
        setStatusNote(
          isDynamic
            ? "Recording from your strum — flip switch (or Space) after your last bar to loop in-phase."
            : `Recording ${nominalBars} ${nominalBars === 1 ? "bar" : "bars"} from your strum — auto-closes on Beat 1.`,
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
      setPhase("count-in");
      setStatusNote(
        isDynamic
          ? `Count-in (${s.beatsPerBar} beats) — play as many bars as you want, then flip switch to loop.`
          : `Count-in (${s.beatsPerBar} beats) — recording ${nominalBars} ${nominalBars === 1 ? "bar" : "bars"}.`,
      );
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

  const cancelPendingRecord = useCallback(() => {
    clearPoll();
    jobRef.current = null;
    engineRef.current?.endCaptureRetention();
    engineRef.current?.setCountOutBoundary(null);
    setPendingCut(null);
    if (internalLayers.current.length === 0) {
      engineRef.current?.stopTransport();
      setBeat(IDLE_BEAT);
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
      if (settingsRef.current.startMode === "on-strum") {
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
      cancelPendingRecord();
      return;
    }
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
      const job = jobRef.current;
      if (job?.dynamic) {
        endTakeAtBar();
      } else {
        cancelPendingRecord();
      }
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
        engine.startTransport({
          bpm: s.bpm,
          beatsPerBar: s.beatsPerBar,
          totalBeats: s.activeBars * s.beatsPerBar,
          loopSamples: first.rawBuffer.length,
          countInBeats: 0,
        });
        setPhase("playing");
        setStatusNote("Playing — flip switch or press Space to overdub on Beat 1.");
      });
    }
  }, [armOverdub, beginFirstLayer, cancelPendingRecord, endTakeAtBar, prepareForRecording]);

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
        cancelPendingRecord();
        return;
      }
      if (p === "recording") {
        if (!pendingCutRef.current) {
          endTakeAtBar();
        } else {
          cancelPendingRecord();
        }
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
        if (!pendingCutRef.current) {
          endTakeAtBar();
        } else {
          cancelPendingRecord();
        }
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
    if (p === "empty" || p === "calibrating") return;
    if (p === "armed-strum" || p === "count-in" || p === "recording" || p === "armed-overdub" || p === "overdubbing") {
      cancelPendingRecord();
      return;
    }
    if (p === "playing") {
      engine.stopTransport();
      setPendingCut(null);
      setBeat(IDLE_BEAT);
      setPhase("stopped");
      setStatusNote("Paused — flip switch or press Play to restart from Beat 1.");
    } else if (p === "stopped") {
      pedalPress();
    }
  }, [cancelPendingRecord, pedalPress]);

  /** Seamlessly double the loop bar length (repeating existing layers ×2) so you can record longer melodies over short riffs! */
  const doubleLoopLength = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || internalLayers.current.length === 0) return;
    const s = settingsRef.current;
    const nextBars = s.activeBars * 2;
    if (nextBars > MAX_LOOP_BARS) return;
    const nextTotalBeats = nextBars * s.beatsPerBar;

    let newLoopSamples = 0;
    for (let i = 0; i < internalLayers.current.length; i++) {
      const layer = internalLayers.current[i];
      const doubled = new Float32Array(layer.rawBuffer.length * 2);
      doubled.set(layer.rawBuffer, 0);
      doubled.set(layer.rawBuffer, layer.rawBuffer.length);
      layer.rawBuffer = doubled;
      newLoopSamples = doubled.length;
    }

    setActiveBars(nextBars);
    if (s.barChoice !== "free") setBarChoiceState(nextBars);

    if (phaseRef.current === "playing") {
      engine.reanchorLoop({
        bpm: s.bpm,
        beatsPerBar: s.beatsPerBar,
        totalBeats: nextTotalBeats,
        loopSamples: newLoopSamples,
        cycleStartTime: engine.currentTime + 0.02,
      });
    }
    for (let i = 0; i < internalLayers.current.length; i++) {
      processAndPushLayer(internalLayers.current[i], nextTotalBeats, i === 0);
    }
    syncPublicLayers();
    setStatusNote(`Doubled loop length to ${nextBars} bars — ready for longer overdubs.`);
  }, [processAndPushLayer, syncPublicLayers]);

  const undoLayer = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || internalLayers.current.length === 0) return;
    const last = internalLayers.current[internalLayers.current.length - 1];
    internalLayers.current = internalLayers.current.slice(0, -1);
    engine.removeLayer(last.id);
    if (soloId === last.id) setSoloId(null);
    setBlocks((prev) => removeLayerFromArrangement(prev, last.id));
    syncPublicLayers();

    if (internalLayers.current.length === 0) {
      clearPoll();
      clearTailTimers();
      jobRef.current = null;
      engine.stopTransport();
      setPendingCut(null);
      setBlocks([]);
      setArrangementModeState(false);
      setSoloBlockId(null);
      setBeat(IDLE_BEAT);
      setPhase("empty");
      setStatusNote("Cleared last layer. Ready for a fresh loop.");
    } else {
      setStatusNote(`Removed ${last.name}.`);
    }
  }, [clearPoll, clearTailTimers, soloId, syncPublicLayers]);

  const clearAll = useCallback(() => {
    clearPoll();
    clearTailTimers();
    jobRef.current = null;
    internalLayers.current = [];
    engineRef.current?.stopTransport();
    engineRef.current?.clearLayers();
    setSoloId(null);
    setPendingCut(null);
    setBlocks([]);
    setArrangementModeState(false);
    setSoloBlockId(null);
    setBeat(IDLE_BEAT);
    syncPublicLayers();
    setPhase("empty");
    setStatusNote("Loop cleared. Flip your pickup switch or hit Record to start.");
  }, [clearPoll, clearTailTimers, syncPublicLayers]);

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
    },
    [processAndPushLayer, syncPublicLayers],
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
      setStatusNote(
        layer.tighten > 0
          ? `${layer.name} aligned (pocket ${pocket.shiftMs >= 0 ? "+" : ""}${pocket.shiftMs} ms, tighten ${layer.tighten}%).`
          : `${layer.name} pocket aligned (${pocket.shiftMs >= 0 ? "+" : ""}${pocket.shiftMs} ms · lossless raw audio).`,
      );
    },
    [processAndPushLayer, referenceTransients, syncPublicLayers],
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
      internalLayers.current = internalLayers.current.filter((l) => l.id !== id);
      engineRef.current?.removeLayer(id);
      if (soloId === id) {
        setSoloId(null);
        engineRef.current?.setSolo(null);
      }
      setBlocks((prev) => removeLayerFromArrangement(prev, id));
      syncPublicLayers();
      if (internalLayers.current.length === 0) {
        engineRef.current?.stopTransport();
        setPendingCut(null);
        setBlocks([]);
        setArrangementModeState(false);
        setSoloBlockId(null);
        setBeat(IDLE_BEAT);
        setPhase("empty");
        setStatusNote("All layers removed.");
      }
    },
    [soloId, syncPublicLayers],
  );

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

  const exportWav = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const s = settingsRef.current;
    const activeBlocks = s.arrangementMode && s.blocks.length > 0 ? s.blocks : undefined;
    setStatusNote(activeBlocks ? "Rendering arranged song WAV with FX…" : "Rendering stereo WAV with FX…");
    void engine.exportMixWavWithFx(2, activeBlocks).then((bytes) => {
      if (!bytes) return;
      const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = activeBlocks
        ? `piekey-song-${s.bpm}bpm-${s.blocks.length}blocks.wav`
        : `piekey-loop-${s.bpm}bpm-${s.activeBars}bars.wav`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setStatusNote(
        activeBlocks
          ? `Exported full ${s.blocks.length}-block song WAV with per-track FX.`
          : "Exported 2-cycle stereo WAV mix with FX.",
      );
    });
  }, []);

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

  const setBpm = useCallback((next: number) => {
    if (internalLayers.current.length > 0) return;
    setBpmState(clampToolBpm(next));
  }, []);

  const setBeatsPerBar = useCallback((next: number) => {
    if (internalLayers.current.length > 0) return;
    setBeatsPerBarState(Math.max(2, Math.min(7, Math.round(next))));
  }, []);

  const setBarChoice = useCallback((next: BarChoice) => {
    if (internalLayers.current.length > 0) return;
    if (next === "free") {
      setBarChoiceState("free");
    } else {
      const clamped = clampLoopBars(next);
      setBarChoiceState(clamped);
      setActiveBars(clamped);
    }
  }, []);

  const setGroove = useCallback((next: GrooveStyle) => {
    setGrooveState(next);
    if (next !== "off") setGrooveMuted(false);
  }, []);

  const toggleGrooveMute = useCallback(() => setGrooveMuted((m) => !m), []);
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
    arrangementMode,
    blocks,
    soloBlockId,
    canUndo: layers.length > 0,
    statusNote,
    error,
    beat,
    calibration,
    getPhase,
    getTakeProgress,
    getInputLevel,
    getMonitorMeters,
    setBpm,
    setBeatsPerBar,
    setBarChoice,
    setStartMode,
    setGroove,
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
    clearAll,
    doubleLoopLength,
    updateLayer,
    autoAlignLayer,
    toggleSolo,
    removeLayer,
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
  };
}
