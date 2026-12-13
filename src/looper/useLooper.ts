import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Tone from "tone";
import { ctxToPerf, fitLatency, loadLatency, saveLatency } from "../audio/latency";
import { clickBuffer, OneShots } from "../audio/samples";
import { createBus } from "../audio/volume";
import { createAttacks } from "../listen/attacks";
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
  alignFreeLoop,
  cleanGuitarTake,
  computeWaveformPeaks,
  detectLoopTransients,
  estimatePocketShift,
  tightenLoopGroove,
  wrapLoopBuffer,
  type TightenMarker,
  type WaveformBucket,
} from "./dsp";
import { LooperAudioEngine, type TransportPhase } from "./engine";
import {
  clampLoopBars,
  defaultLayerMix,
  loadCountOutBars,
  loadDefaultTighten,
  loadLooperOffsetTrim,
  loadSwitchSensitivity,
  loadSwitchTriggerEnabled,
  MAX_LOOP_BARS,
  saveCountOutBars,
  saveDefaultTighten,
  saveLooperOffsetTrim,
  saveSwitchSensitivity,
  saveSwitchTriggerEnabled,
  type BarChoice,
  type CountOutBars,
  type GrooveStyle,
  type LayerFx,
  type LayerTone,
  type StartMode,
} from "./presets";
import { declickSwitchFrames, type SwitchSensitivity } from "./switchDetector";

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
}

export interface CalibrationStatus {
  running: boolean;
  beatsPlayed: number;
  totalBeats: number;
  heardCount: number;
  message: string;
}

export interface CountOutState {
  endTimeS: number;
  endFrame: number;
  targetBars: number;
  action: "close" | "stop";
}

export interface LooperLayerPatch {
  name?: string;
  volume?: number;
  pan?: number;
  tone?: LayerTone;
  fx?: Partial<LayerFx>;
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
  roundTripMs: number;
  offsetTrimMs: number;
  latencyCalibrated: boolean;
  // Pickup-switch trigger & count-out state
  switchTrigger: boolean;
  switchSensitivity: SwitchSensitivity;
  countOutBars: CountOutBars;
  switchFlashSerial: number;
  countOut: CountOutState | null;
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
  getInputLevel(): number;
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
  toggleSwitchTrigger(): void;
  setSwitchSensitivity(next: SwitchSensitivity): void;
  setCountOutBars(next: CountOutBars): void;
  armCountOut(): void;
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
  free: boolean;
  startFrame: number; // AudioContext frame of Beat 1 of the recorded pass
  endFrame: number | null; // null in Free mode until player presses stop or arms count-out
  loopSamples: number;
  totalBeats: number;
  bpm: number;
  bars: number;
  layerIndex: number;
  reanchorOnFinish?: boolean;
}

const PRE_ROLL_S = 0.08;
const TAIL_WRAP_S = 0.32;
const STRUM_RMS_THRESHOLD = 0.018;
const DOUBLE_FLIP_WINDOW_MS = 750;
const SWITCH_GUARD_MS = 320;

export function useLooper(input: InputApi, initialBpm = 92, active = true): LooperApi {
  const engineRef = useRef<LooperAudioEngine | null>(null);
  if (!engineRef.current) engineRef.current = new LooperAudioEngine();

  const [phase, setPhase] = useState<LooperPhase>("empty");
  const [bpm, setBpmState] = useState(() => clampToolBpm(initialBpm));
  const [beatsPerBar, setBeatsPerBarState] = useState(4);
  const [barChoice, setBarChoiceState] = useState<BarChoice>(4);
  const [activeBars, setActiveBars] = useState(4);
  const [startMode, setStartMode] = useState<StartMode>("count-in");
  const [groove, setGrooveState] = useState<GrooveStyle>("drums");
  const [grooveMuted, setGrooveMuted] = useState(false);
  const [autoFadeClick, setAutoFadeClick] = useState(true);
  const [autoAlign, setAutoAlign] = useState(true);
  const [defaultTighten, setDefaultTightenState] = useState(loadDefaultTighten);
  const [offsetTrimMs, setOffsetTrimState] = useState(loadLooperOffsetTrim);
  const [monitor, setMonitor] = useState(false);

  // Pickup-switch trigger preferences & count-out state
  const [switchTrigger, setSwitchTriggerState] = useState(loadSwitchTriggerEnabled);
  const [switchSensitivity, setSwitchSensitivityState] = useState<SwitchSensitivity>(loadSwitchSensitivity);
  const [countOutBars, setCountOutBarsState] = useState<CountOutBars>(loadCountOutBars);
  const [switchFlashSerial, setSwitchFlashSerial] = useState(0);
  const [countOut, setCountOut] = useState<CountOutState | null>(null);

  // Multi-track layers & Song Block Arrangement
  const [soloId, setSoloId] = useState<string | null>(null);
  const [layers, setLayers] = useState<LooperLayer[]>([]);
  const [arrangementMode, setArrangementModeState] = useState(false);
  const [blocks, setBlocks] = useState<ArrangementBlock[]>([]);
  const [soloBlockId, setSoloBlockId] = useState<string | null>(null);

  const [statusNote, setStatusNote] = useState(
    "Set bars & groove, then flip your pickup switch or press Space to count in.",
  );
  const [error, setError] = useState("");
  const [beat, setBeat] = useState<BeatSignal>(IDLE_BEAT);
  const [calibration, setCalibration] = useState<CalibrationStatus | null>(null);
  const [calibRevision, setCalibRevision] = useState(0);

  const internalLayers = useRef<InternalLayer[]>([]);
  const layerSerial = useRef(1);
  const phaseRef = useRef<LooperPhase>(phase);
  phaseRef.current = phase;
  const countOutRef = useRef<CountOutState | null>(countOut);
  countOutRef.current = countOut;
  const jobRef = useRef<RecordingJob | null>(null);
  const pollTimer = useRef<number | null>(null);
  const stopPollTimer = useRef<number | null>(null);
  const tailTimers = useRef<Set<number>>(new Set());
  const armedStrumSince = useRef<number>(0);
  const lastSwitchActionAt = useRef<number>(0);
  const lastPlayFlipAt = useRef<number>(0);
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
    countOutBars,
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
    countOutBars,
    arrangementMode,
    blocks,
    soloBlockId,
  };

  const syncPublicLayers = useCallback(() => {
    setLayers(
      internalLayers.current.map(({ rawBuffer: _r, processedBuffer: _p, transientSamples: _t, ...pub }) => pub),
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

  const clearStopPoll = useCallback(() => {
    if (stopPollTimer.current !== null) {
      window.clearInterval(stopPollTimer.current);
      stopPollTimer.current = null;
    }
  }, []);

  // Keep engine groove settings synced.
  useEffect(() => {
    engineRef.current?.setGroove(groove, grooveMuted);
  }, [groove, grooveMuted]);

  // Keep engine switch sensitivity synced.
  useEffect(() => {
    engineRef.current?.setSwitchSensitivity(switchSensitivity);
  }, [switchSensitivity]);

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
    engine.setBeatListener(({ index, counting, countOut: isCountOut }) => {
      serial++;
      setBeat({
        active: true,
        serial,
        index,
        beats: settingsRef.current.beatsPerBar,
        counting: counting || isCountOut,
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
      if (stream) void engine.attachInputStream(stream);
    } else if (!active) {
      engine.stopTransport();
      engine.setMonitor(false);
    }
  }, [active, inputReady, input]);

  // Full cleanup on unmount.
  useEffect(() => {
    return () => {
      clearPoll();
      clearStopPoll();
      clearTailTimers();
      calibCleanup.current?.();
      engineRef.current?.dispose();
    };
  }, [clearPoll, clearStopPoll, clearTailTimers]);

  /** Reference transients from Layer 1 so overdubs lock to the player's own human pocket. */
  const referenceTransients = useCallback((excludeId?: string): number[] | undefined => {
    const first = internalLayers.current[0];
    if (!first || first.id === excludeId) return undefined;
    return first.transientSamples.length >= 2 ? first.transientSamples : undefined;
  }, []);

  /** Re-process a layer non-destructively from its raw take and hot-swap onto the audio engine. */
  const processAndPushLayer = useCallback(
    (layer: InternalLayer, totalBeatsCount: number, isLayerOne: boolean) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      const ref = isLayerOne ? undefined : referenceTransients(layer.id);
      const res = tightenLoopGroove(layer.rawBuffer, sr, totalBeatsCount, {
        pocketShiftMs: layer.pocketShiftMs,
        tighten: layer.tighten / 100,
        subdivision: 2,
        referenceTransients: ref,
      });
      layer.processedBuffer = res.buffer;
      layer.peaks = computeWaveformPeaks(res.buffer, 140);
      layer.markers = res.markers;
      layer.alignedCount = res.alignedCount;
      layer.medianErrorBeforeMs = res.medianErrorBeforeMs;
      layer.medianErrorAfterMs = res.medianErrorAfterMs;
      layer.transientSamples = detectLoopTransients(res.buffer, sr).map((t) => t.sample);

      engine.upsertLayer({
        id: layer.id,
        samples: res.buffer,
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

  /** Finalize a fixed-bar (or count-out closed) Layer 1 or Overdub take, de-clicking switch impulses. */
  const finalizeFixedJob = useCallback(
    (job: RecordingJob) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settingsRef.current.offsetTrimMs);
      const latencyFrames = Math.round((latencyMs / 1000) * sr);
      const preFrames = Math.round(PRE_ROLL_S * sr);
      const tailFrames = Math.round(TAIL_WRAP_S * sr);

      engine.setCountOutBoundary(null);
      setCountOut(null);

      const extractOrigin = job.startFrame + latencyFrames - preFrames;
      const buildRaw = (includeTail: boolean) => {
        const extraTail = includeTail ? tailFrames : Math.round(0.03 * sr);
        const rawLen = preFrames + job.loopSamples + extraTail;
        let captured = engine.extractFrames(extractOrigin, rawLen);
        // Automatically erase any electrical pickup-switch click captured during the take!
        const clicks = engine.getSwitchFramesInRange(extractOrigin, rawLen);
        if (clicks.length > 0) {
          captured = declickSwitchFrames(captured, sr, clicks);
        }
        const wrapped = wrapLoopBuffer(captured, sr, preFrames, job.loopSamples, {
          tailMs: includeTail ? TAIL_WRAP_S * 1000 : 25,
          seamMs: 12,
        });
        return cleanGuitarTake(wrapped, sr);
      };

      const rawImmediate = buildRaw(false);
      const mix = defaultLayerMix(job.layerIndex);
      const id = `layer-${layerSerial.current++}`;
      const isLayerOne = job.kind === "first";
      const ref = isLayerOne ? undefined : referenceTransients();
      const pocket = settingsRef.current.autoAlign
        ? estimatePocketShift(rawImmediate, sr, job.totalBeats, { referenceTransients: ref })
        : { shiftSamples: 0, shiftMs: 0, matchedCount: 0, medianScatterMs: 0 };

      const layer: InternalLayer = {
        id,
        name: mix.name,
        tone: mix.tone,
        fx: { ...mix.fx },
        volume: mix.volume,
        pan: mix.pan,
        muted: false,
        pocketShiftMs: pocket.shiftMs,
        autoPocketMs: pocket.shiftMs,
        tighten: settingsRef.current.autoAlign ? settingsRef.current.defaultTighten : 0,
        peaks: [],
        markers: [],
        alignedCount: 0,
        medianErrorBeforeMs: null,
        medianErrorAfterMs: null,
        tailWrapped: false,
        rawBuffer: rawImmediate,
        processedBuffer: rawImmediate,
        transientSamples: [],
      };

      internalLayers.current = [...internalLayers.current, layer];
      setBlocks((prev) => addLayerToArrangement(prev, id));

      if (isLayerOne && job.reanchorOnFinish) {
        setActiveBars(job.bars);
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

      // Auto-fade plain click once Layer 1 is rolling so you hear pure guitar.
      if (isLayerOne && settingsRef.current.autoFadeClick && settingsRef.current.groove === "click") {
        setGrooveMuted(true);
      }

      setPhase("playing");
      const shiftLabel = pocket.shiftMs !== 0 ? ` · pocket ${pocket.shiftMs > 0 ? "+" : ""}${pocket.shiftMs} ms` : "";
      const tightenLabel = layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null && layer.alignedCount > 0
        ? ` · tightened ±${layer.medianErrorBeforeMs}→±${layer.medianErrorAfterMs} ms`
        : "";
      setStatusNote(
        isLayerOne
          ? `Loop locked (${job.bars} ${job.bars === 1 ? "bar" : "bars"})${shiftLabel}${tightenLabel}. Flip switch or press Space to overdub on Beat 1.`
          : `${layer.name} added${shiftLabel}${tightenLabel}. Flip switch to add another layer or U to undo.`,
      );

      // Stage 2: 340 ms later, wrap the full natural chord ring-out tail across Beat 1 and hot-swap seamlessly!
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
      }, waitMs);
      tailTimers.current.add(timerId);
    },
    [processAndPushLayer, referenceTransients, syncPublicLayers],
  );

  /** Finalize a Free-length Layer 1 when the player presses Stop/Space immediately. */
  const finalizeFreeFirstLoop = useCallback(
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
      setCountOut(null);

      const aligned = alignFreeLoop(captured, sr, preFrames + rawSpan, {
        beatsPerBar: settingsRef.current.beatsPerBar,
        preferredBpm: settingsRef.current.bpm,
      });

      const totalB = aligned.estimatedBars * settingsRef.current.beatsPerBar;
      setBpmState(aligned.estimatedBpm);
      setActiveBars(aligned.estimatedBars);

      const mix = defaultLayerMix(0);
      const id = `layer-${layerSerial.current++}`;
      const layer: InternalLayer = {
        id,
        name: mix.name,
        tone: mix.tone,
        fx: { ...mix.fx },
        volume: mix.volume,
        pan: mix.pan,
        muted: false,
        pocketShiftMs: 0,
        autoPocketMs: 0,
        tighten: settingsRef.current.autoAlign ? Math.min(35, settingsRef.current.defaultTighten) : 0,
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
        const lastBarMode = settingsRef.current.countOutBars === "last-bar";
        setStatusNote(
          job.free
            ? lastBarMode
              ? "Recording — play your phrase, then flip switch after your last full bar to loop in-phase."
              : "Recording freely — flip switch to count out cleanly, or press Space on Beat 1."
            : `Recording ${job.bars} ${job.bars === 1 ? "bar" : "bars"} — auto-closes on Beat 1 (flip switch anytime to cut at last full bar).`,
        );
      } else if (phaseRef.current === "armed-overdub" && nowFrame >= job.startFrame) {
        setPhase("overdubbing");
        setStatusNote("Overdubbing — auto-closes on Beat 1.");
      }

      if ((phaseRef.current === "recording" || phaseRef.current === "overdubbing") && job.endFrame !== null) {
        const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settingsRef.current.offsetTrimMs);
        const latencyFrames = Math.round((latencyMs / 1000) * engine.sampleRate);
        if (nowFrame >= job.endFrame + latencyFrames + 256) {
          const done = job;
          jobRef.current = null;
          clearPoll();
          finalizeFixedJob(done);
        }
      }
    }, 16);
  }, [clearPoll, finalizeFixedJob]);

  /** Begin recording Layer 1 (with 1-bar count-in OR immediately on guitar strum!). */
  const beginFirstLayer = useCallback(
    async (immediateFromStrumFrame?: number, forceCountIn = false) => {
      const ok = await prepareForRecording();
      if (!ok) return;
      const engine = engineRef.current;
      if (!engine) return;

      const s = settingsRef.current;
      const isFree = s.barChoice === "free";
      const bars: number = s.barChoice === "free" ? 4 : clampLoopBars(s.barChoice);
      setActiveBars(bars);
      const totalB = bars * s.beatsPerBar;
      const sr = engine.sampleRate;
      const spb = 60 / s.bpm;
      const loopSamples = Math.round(totalB * spb * sr);

      if (isFree && s.groove === "click" && immediateFromStrumFrame !== undefined) {
        setGrooveMuted(true);
      } else {
        setGrooveMuted(false);
      }

      engine.setCountOutBoundary(null);
      setCountOut(null);
      const preFrames = Math.round(0.25 * sr);

      if (immediateFromStrumFrame !== undefined && !forceCountIn) {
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
          free: isFree,
          startFrame: immediateFromStrumFrame,
          endFrame: isFree ? null : immediateFromStrumFrame + loopSamples,
          loopSamples,
          totalBeats: totalB,
          bpm: s.bpm,
          bars,
          layerIndex: 0,
        };
        setPhase("recording");
        setStatusNote(
          isFree
            ? "Recording from your strum — flip switch to count out, or press Space on Beat 1."
            : `Recording ${bars} ${bars === 1 ? "bar" : "bars"} from your strum — auto-closes on Beat 1.`,
        );
        startRecordingPoll();
        return;
      }

      // Always count in 1 full bar when triggered by switch (or in fixed-bar count-in mode).
      const countInBeats = !isFree || forceCountIn ? s.beatsPerBar : 0;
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
        free: isFree,
        startFrame: cycleStartFrame,
        endFrame: isFree ? null : cycleStartFrame + loopSamples,
        loopSamples,
        totalBeats: totalB,
        bpm: s.bpm,
        bars,
        layerIndex: 0,
      };
      setPhase(countInBeats > 0 ? "count-in" : "recording");
      setStatusNote(
        countInBeats > 0
          ? `Count-in (${s.beatsPerBar} beats) — come in on Beat 1.`
          : "Recording freely — flip switch to count out, or press Space on Beat 1.",
      );
      startRecordingPoll();
    },
    [prepareForRecording, startRecordingPoll],
  );

  /** Arm a beat-quantized Count-Out (or instant Cut-to-Last-Full-Bar) during recording or playback. */
  const armCountOut = useCallback(() => {
    const engine = engineRef.current;
    if (!engine) return;
    const p = phaseRef.current;
    const s = settingsRef.current;

    if (p === "recording" && jobRef.current) {
      const job = jobRef.current;
      const sr = engine.sampleRate;
      const spb = 60 / job.bpm;

      if (s.countOutBars === "last-bar") {
        // Cut cleanly at the most recent completed full bar and start looping immediately in-phase!
        const nowFrame = engine.currentFrame;
        const elapsedBeats = Math.max(0, (nowFrame - job.startFrame) / (spb * sr));
        const completedBars = clampLoopBars(Math.max(1, Math.floor(elapsedBeats / s.beatsPerBar)));
        const totalB = completedBars * s.beatsPerBar;
        const newLoopSamples = Math.round(totalB * spb * sr);
        const newEndFrame = job.startFrame + newLoopSamples;

        job.free = false;
        job.bars = completedBars;
        job.totalBeats = totalB;
        job.loopSamples = newLoopSamples;
        job.endFrame = newEndFrame;
        job.reanchorOnFinish = true;

        const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + s.offsetTrimMs);
        const latencyFrames = Math.round((latencyMs / 1000) * sr);
        if (nowFrame >= newEndFrame + latencyFrames + 256) {
          // Full completed bar(s) are already in the capture buffer — cut & start looping RIGHT NOW in-phase!
          const done = job;
          jobRef.current = null;
          clearPoll();
          finalizeFixedJob(done);
          return;
        }
        // Only a few ms of hardware latency (or the rest of Bar 1) remain — finish on exact Beat 1!
        const endTimeS = newEndFrame / sr;
        engine.setCountOutBoundary(endTimeS);
        setCountOut({
          endTimeS,
          endFrame: newEndFrame,
          targetBars: completedBars,
          action: "close",
        });
        setStatusNote(`Cutting at bar ${completedBars} — looping on Beat 1…`);
        return;
      }

      const target = engine.computeCountOutTarget(s.countOutBars);
      const totalB = target.totalBars * s.beatsPerBar;
      const newLoopSamples = Math.round(totalB * spb * sr);

      job.free = false;
      job.bars = target.totalBars;
      job.totalBeats = totalB;
      job.loopSamples = newLoopSamples;
      job.endFrame = job.startFrame + newLoopSamples;
      job.reanchorOnFinish = true;

      const endTimeS = job.endFrame / sr;
      engine.setCountOutBoundary(endTimeS);
      setCountOut({
        endTimeS,
        endFrame: job.endFrame,
        targetBars: target.totalBars,
        action: "close",
      });
      setStatusNote(
        s.countOutBars === 0
          ? `Counting out — closing cleanly at bar ${target.totalBars} on Beat 1.`
          : `Counting out (+${s.countOutBars} ${s.countOutBars === 1 ? "bar" : "bars"}) — closing at bar ${target.totalBars} on Beat 1.`,
      );
      return;
    }

    if (p === "playing") {
      const stopExtra = s.countOutBars === "last-bar" ? 0 : s.countOutBars;
      const target = engine.computeCountOutTarget(stopExtra);
      engine.setCountOutBoundary(target.timeS);
      setCountOut({
        endTimeS: target.timeS,
        endFrame: target.frame,
        targetBars: target.totalBars,
        action: "stop",
      });
      setStatusNote(
        stopExtra === 0
          ? "Counting out — stopping cleanly on the next Beat 1."
          : `Counting out (+${stopExtra} ${stopExtra === 1 ? "bar" : "bars"}) — stopping cleanly on Beat 1.`,
      );
      clearStopPoll();
      stopPollTimer.current = window.setInterval(() => {
        const cur = engineRef.current;
        const co = countOutRef.current;
        if (!cur || !co || co.action !== "stop" || phaseRef.current !== "playing") {
          clearStopPoll();
          return;
        }
        if (cur.currentFrame >= co.endFrame - 128) {
          clearStopPoll();
          cur.stopTransport();
          setCountOut(null);
          setBeat(IDLE_BEAT);
          setPhase("stopped");
          setStatusNote("Counted out & stopped on Beat 1. Flip switch or press Space to resume.");
        }
      }, 16);
    }
  }, [clearPoll, clearStopPoll, finalizeFixedJob]);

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
        void beginFirstLayer(strumStartFrame);
      }
    });
    return () => engine.setInputRmsListener(null);
  }, [phase, beginFirstLayer]);

  /** Arm an overdub to begin seamlessly on the upcoming Beat 1! */
  const armOverdub = useCallback(async () => {
    const ok = await prepareForRecording();
    if (!ok) return;
    const engine = engineRef.current;
    if (!engine) return;

    const first = internalLayers.current[0];
    if (!first) return;
    const loopSamples = first.rawBuffer.length;
    const { frame: startFrame } = engine.nextCycleBoundary();
    const totalB = settingsRef.current.activeBars * settingsRef.current.beatsPerBar;
    const sr = engine.sampleRate;
    engine.beginCaptureRetention(Math.max(0, startFrame - Math.round(0.25 * sr)));

    jobRef.current = {
      kind: "overdub",
      free: false,
      startFrame,
      endFrame: startFrame + loopSamples,
      loopSamples,
      totalBeats: totalB,
      bpm: settingsRef.current.bpm,
      bars: settingsRef.current.activeBars,
      layerIndex: internalLayers.current.length,
    };
    setPhase("armed-overdub");
    setStatusNote("Overdub armed — come in on the next Beat 1.");
    startRecordingPoll();
  }, [prepareForRecording, startRecordingPoll]);

  const cancelPendingRecord = useCallback(() => {
    clearPoll();
    clearStopPoll();
    jobRef.current = null;
    engineRef.current?.endCaptureRetention();
    engineRef.current?.setCountOutBoundary(null);
    setCountOut(null);
    if (internalLayers.current.length === 0) {
      engineRef.current?.stopTransport();
      setBeat(IDLE_BEAT);
      setPhase("empty");
      setStatusNote("Recording cancelled.");
    } else {
      setPhase("playing");
      setStatusNote("Overdub cancelled.");
    }
  }, [clearPoll, clearStopPoll]);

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
        void beginFirstLayer();
      }
      return;
    }
    if (p === "armed-strum" || p === "count-in" || p === "armed-overdub") {
      cancelPendingRecord();
      return;
    }
    if (p === "recording") {
      const job = jobRef.current;
      if (job?.free) {
        clearPoll();
        jobRef.current = null;
        finalizeFreeFirstLoop(job);
      } else {
        cancelPendingRecord();
      }
      return;
    }
    if (p === "overdubbing") {
      cancelPendingRecord();
      return;
    }
    if (p === "playing") {
      if (countOutRef.current) {
        clearStopPoll();
        engineRef.current?.setCountOutBoundary(null);
        setCountOut(null);
        setStatusNote("Count-out cancelled — keeping loop rolling.");
        return;
      }
      void armOverdub();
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
  }, [armOverdub, beginFirstLayer, cancelPendingRecord, clearPoll, clearStopPoll, finalizeFreeFirstLoop, prepareForRecording]);

  // Wire live guitar pickup-switch impulses into hands-free count-in / count-out / overdub / stop!
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    engine.setSwitchFlipListener(() => {
      setSwitchFlashSerial((n) => n + 1);
      if (!settingsRef.current.switchTrigger) return;
      const now = performance.now();
      const p = phaseRef.current;
      if (p === "calibrating") return;

      // Double-flip while playing (first flip armed overdub <750 ms ago) -> count out & stop!
      if (p === "armed-overdub" && now - lastPlayFlipAt.current <= DOUBLE_FLIP_WINDOW_MS) {
        lastSwitchActionAt.current = now;
        lastPlayFlipAt.current = 0;
        clearPoll();
        jobRef.current = null;
        engine.endCaptureRetention();
        setPhase("playing");
        phaseRef.current = "playing";
        armCountOut();
        return;
      }

      if (now - lastSwitchActionAt.current < SWITCH_GUARD_MS) return;
      lastSwitchActionAt.current = now;

      if (p === "empty" || p === "armed-strum") {
        // Flip switch -> always start a clean 1-bar count-in so picking hand returns to strings!
        void beginFirstLayer(undefined, true);
        return;
      }
      if (p === "count-in") {
        cancelPendingRecord();
        return;
      }
      if (p === "recording") {
        if (!countOutRef.current) {
          armCountOut();
        } else {
          cancelPendingRecord();
        }
        return;
      }
      if (p === "playing") {
        if (countOutRef.current) {
          // Second flip while counting out to stop -> stop immediately.
          clearStopPoll();
          engine.stopTransport();
          setCountOut(null);
          setBeat(IDLE_BEAT);
          setPhase("stopped");
          setStatusNote("Stopped. Flip switch to resume.");
          return;
        }
        lastPlayFlipAt.current = now;
        void armOverdub();
        return;
      }
      if (p === "armed-overdub" || p === "overdubbing") {
        cancelPendingRecord();
        return;
      }
      if (p === "stopped") {
        pedalPress();
      }
    });
    return () => engine.setSwitchFlipListener(null);
  }, [armCountOut, armOverdub, beginFirstLayer, cancelPendingRecord, clearPoll, clearStopPoll, pedalPress]);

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
      clearStopPoll();
      engine.stopTransport();
      setCountOut(null);
      setBeat(IDLE_BEAT);
      setPhase("stopped");
      setStatusNote("Paused — flip switch or press Play to restart from Beat 1.");
    } else if (p === "stopped") {
      pedalPress();
    }
  }, [cancelPendingRecord, clearStopPoll, pedalPress]);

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
      clearStopPoll();
      clearTailTimers();
      jobRef.current = null;
      engine.stopTransport();
      setCountOut(null);
      setBlocks([]);
      setArrangementModeState(false);
      setSoloBlockId(null);
      setBeat(IDLE_BEAT);
      setPhase("empty");
      setStatusNote("Cleared last layer. Ready for a fresh loop.");
    } else {
      setStatusNote(`Removed ${last.name}.`);
    }
  }, [clearPoll, clearStopPoll, clearTailTimers, soloId, syncPublicLayers]);

  const clearAll = useCallback(() => {
    clearPoll();
    clearStopPoll();
    clearTailTimers();
    jobRef.current = null;
    internalLayers.current = [];
    engineRef.current?.stopTransport();
    engineRef.current?.clearLayers();
    setSoloId(null);
    setCountOut(null);
    setBlocks([]);
    setArrangementModeState(false);
    setSoloBlockId(null);
    setBeat(IDLE_BEAT);
    syncPublicLayers();
    setPhase("empty");
    setStatusNote("Loop cleared. Set bars & groove, then flip switch or hit Record.");
  }, [clearPoll, clearStopPoll, clearTailTimers, syncPublicLayers]);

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
          chorus: patch.fx.chorus !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.chorus))) : layer.fx.chorus,
          delay: patch.fx.delay !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.delay))) : layer.fx.delay,
          delayDiv: patch.fx.delayDiv ?? layer.fx.delayDiv,
          reverb: patch.fx.reverb !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.reverb))) : layer.fx.reverb,
          comp: patch.fx.comp !== undefined ? Math.max(0, Math.min(100, Math.round(patch.fx.comp))) : layer.fx.comp,
        };
        needsMix = true;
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
      if (layer.tighten === 0) layer.tighten = Math.max(40, settingsRef.current.defaultTighten);
      processAndPushLayer(layer, totalB, idx === 0);
      syncPublicLayers();
      setStatusNote(
        `${layer.name} re-aligned (pocket ${pocket.shiftMs >= 0 ? "+" : ""}${pocket.shiftMs} ms, tighten ${layer.tighten}%).`,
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
        setCountOut(null);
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
      const out = createBus("click", -2);
      const shots = new OneShots();
      const t0 = rawCtx.currentTime + 0.35;
      const clickPerfTimes: number[] = [];

      for (let i = 0; i < totalClicks; i++) {
        const at = t0 + i * spb;
        clickPerfTimes.push(ctxToPerf(rawCtx, at));
        shots.play(clickBuffer(i % 4 === 0), out.node, at, i % 4 === 0 ? 0.78 : 0.56);
      }

      const heard: number[] = [];
      const attackDetector = createAttacks();
      const unsub = input.subscribe((frame) => {
        const hits = attackDetector(frame);
        for (const h of hits) heard.push(h.at);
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
          prev ? { ...prev, beatsPlayed: played, heardCount: heard.length } : null,
        );
      }, 60);

      const finishTimer = window.setTimeout(() => {
        cleanup();
        const fitted = fitLatency(clickPerfTimes, heard);
        if (fitted !== null) {
          saveLatency(fitted);
          saveLooperOffsetTrim(0);
          setOffsetTrimState(0);
          setCalibRevision((r) => r + 1);
          setStatusNote(`Sync calibrated! Measured ${fitted} ms input lag — overdubs will lock cleanly.`);
        } else {
          setStatusNote("Could not read a steady pulse — try plucking louder on the clicks, or nudge Sync ms manually.");
        }
        setCalibration(null);
        setPhase(internalLayers.current.length > 0 ? "stopped" : "empty");
      }, Math.round((totalClicks * spb + 0.65) * 1000));

      const cleanup = () => {
        window.clearInterval(progressTimer);
        window.clearTimeout(finishTimer);
        unsub();
        shots.stopAll();
        try { out.dispose(); } catch { /* ignore */ }
      };
      calibCleanup.current = cleanup;
    })();
  }, [input, prepareForRecording]);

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

  const toggleMonitor = useCallback(() => {
    setMonitor((prev) => {
      const next = !prev;
      engineRef.current?.setMonitor(next);
      return next;
    });
  }, []);

  const toggleSwitchTrigger = useCallback(() => {
    setSwitchTriggerState((prev) => {
      const next = !prev;
      saveSwitchTriggerEnabled(next);
      return next;
    });
  }, []);

  const setSwitchSensitivity = useCallback((next: SwitchSensitivity) => {
    setSwitchSensitivityState(next);
    saveSwitchSensitivity(next);
  }, []);

  const setCountOutBars = useCallback((next: CountOutBars) => {
    setCountOutBarsState(next);
    saveCountOutBars(next);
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

  const getInputLevel = useCallback(() => engineRef.current?.getLiveInputLevel() ?? input.level.current, [input]);

  const roundTripMs = useMemo(() => {
    void calibRevision;
    return Math.max(0, (engineRef.current?.estimatedRoundTripMs() ?? 75) + offsetTrimMs);
  }, [offsetTrimMs, calibRevision]);

  const latencyCalibrated = useMemo(() => {
    void calibRevision;
    return loadLatency() !== null;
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
    roundTripMs,
    offsetTrimMs,
    latencyCalibrated,
    switchTrigger,
    switchSensitivity,
    countOutBars,
    switchFlashSerial,
    countOut,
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
    getInputLevel,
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
    toggleSwitchTrigger,
    setSwitchSensitivity,
    setCountOutBars,
    armCountOut,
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
