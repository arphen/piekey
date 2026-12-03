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
  defaultLayerMix,
  loadDefaultTighten,
  loadLooperOffsetTrim,
  saveDefaultTighten,
  saveLooperOffsetTrim,
  type BarChoice,
  type GrooveStyle,
  type LayerTone,
  type StartMode,
} from "./presets";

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
  layers: LooperLayer[];
  soloId: string | null;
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
  pedalPress(): void;
  togglePlayStop(): void;
  undoLayer(): void;
  clearAll(): void;
  updateLayer(id: string, patch: { volume?: number; pan?: number; tone?: LayerTone; muted?: boolean; pocketShiftMs?: number; tighten?: number }): void;
  autoAlignLayer(id: string): void;
  toggleSolo(id: string): void;
  removeLayer(id: string): void;
  exportWav(): void;
  startCalibration(): void;
  cancelCalibration(): void;
}

interface RecordingJob {
  kind: "first" | "overdub";
  free: boolean;
  startFrame: number; // AudioContext frame of Beat 1 of the recorded pass
  endFrame: number | null; // null in Free mode until player presses stop
  loopSamples: number;
  totalBeats: number;
  bpm: number;
  bars: number;
  layerIndex: number;
}

const PRE_ROLL_S = 0.08;
const TAIL_WRAP_S = 0.32;
const STRUM_RMS_THRESHOLD = 0.018;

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
  const [soloId, setSoloId] = useState<string | null>(null);
  const [layers, setLayers] = useState<LooperLayer[]>([]);
  const [statusNote, setStatusNote] = useState("Set bars & groove, then hit Record — it closes on Beat 1 for you.");
  const [error, setError] = useState("");
  const [beat, setBeat] = useState<BeatSignal>(IDLE_BEAT);
  const [calibration, setCalibration] = useState<CalibrationStatus | null>(null);
  const [calibRevision, setCalibRevision] = useState(0);

  const internalLayers = useRef<InternalLayer[]>([]);
  const layerSerial = useRef(1);
  const phaseRef = useRef<LooperPhase>(phase);
  phaseRef.current = phase;
  const jobRef = useRef<RecordingJob | null>(null);
  const pollTimer = useRef<number | null>(null);
  const tailTimers = useRef<Set<number>>(new Set());
  const armedStrumSince = useRef<number>(0);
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

  // Keep engine groove settings synced.
  useEffect(() => {
    engineRef.current?.setGroove(groove, grooveMuted);
  }, [groove, grooveMuted]);

  // Keep engine beat notifications bridged to PracticeAtmosphere / PoolRoom.
  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) return;
    let serial = 0;
    engine.setBeatListener(({ index, counting }) => {
      serial++;
      setBeat({
        active: true,
        serial,
        index,
        beats: settingsRef.current.beatsPerBar,
        counting,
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
      clearTailTimers();
      calibCleanup.current?.();
      engineRef.current?.dispose();
    };
  }, [clearPoll, clearTailTimers]);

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
      // Re-read stream after start() completes.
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

  /** Finalize a fixed-bar Layer 1 or Overdub take, then schedule the 320 ms seamless tail-wrap upgrade. */
  const finalizeFixedJob = useCallback(
    (job: RecordingJob) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settingsRef.current.offsetTrimMs);
      const latencyFrames = Math.round((latencyMs / 1000) * sr);
      const preFrames = Math.round(PRE_ROLL_S * sr);
      const tailFrames = Math.round(TAIL_WRAP_S * sr);

      const extractOrigin = job.startFrame + latencyFrames - preFrames;
      const buildRaw = (includeTail: boolean) => {
        const extraTail = includeTail ? tailFrames : Math.round(0.03 * sr);
        const captured = engine.extractFrames(extractOrigin, preFrames + job.loopSamples + extraTail);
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
          ? `Loop locked (${job.bars} bars)${shiftLabel}${tightenLabel}. Press Space anytime to overdub on Beat 1.`
          : `${layer.name} added${shiftLabel}${tightenLabel}. Press U to undo or Space to add another layer.`,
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

  /** Finalize a Free-length Layer 1 when the player presses Stop/Space. */
  const finalizeFreeFirstLoop = useCallback(
    (job: RecordingJob) => {
      const engine = engineRef.current;
      if (!engine) return;
      const sr = engine.sampleRate;
      const stopFrame = engine.currentFrame;
      const rawSpan = Math.max(Math.round(sr * 0.5), stopFrame - job.startFrame);
      const preFrames = Math.round(0.12 * sr);
      const captured = engine.extractFrames(job.startFrame - preFrames, rawSpan + preFrames);
      engine.endCaptureRetention();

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
      // Re-anchor transport immediately to now so Cycle 2 plays seamlessly with the estimated BPM!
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
        setStatusNote(
          job.free
            ? "Recording freely — press Space on your next Beat 1 to close & auto-align."
            : `Recording ${job.bars} bars — keep playing, it closes automatically on Beat 1.`,
        );
      } else if (phaseRef.current === "armed-overdub" && nowFrame >= job.startFrame) {
        setPhase("overdubbing");
        setStatusNote("Overdubbing — keep playing, closes automatically on Beat 1.");
      }

      if ((phaseRef.current === "recording" || phaseRef.current === "overdubbing") && job.endFrame !== null) {
        const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settingsRef.current.offsetTrimMs);
        const latencyFrames = Math.round((latencyMs / 1000) * engine.sampleRate);
        // Wait until the full latency-compensated loop body has entered the capture ring.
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
    async (immediateFromStrumFrame?: number) => {
      const ok = await prepareForRecording();
      if (!ok) return;
      const engine = engineRef.current;
      if (!engine) return;

      const s = settingsRef.current;
      const isFree = s.barChoice === "free";
      const bars: number = s.barChoice === "free" ? 4 : s.barChoice;
      setActiveBars(bars);
      const totalB = bars * s.beatsPerBar;
      const sr = engine.sampleRate;
      const spb = 60 / s.bpm;
      const loopSamples = Math.round(totalB * spb * sr);

      // In Free mode with strum-start or count-in off, silence click so player isn't fighting an arbitrary tempo.
      if (isFree && s.groove === "click" && immediateFromStrumFrame !== undefined) {
        setGrooveMuted(true);
      } else {
        setGrooveMuted(false);
      }

      const preFrames = Math.round(0.25 * sr);

      if (immediateFromStrumFrame !== undefined) {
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
            ? "Recording from your strum — press Space on your next Beat 1 to close."
            : `Recording ${bars} bars from your strum — auto-closes on Beat 1.`,
        );
        startRecordingPoll();
        return;
      }

      const countInBeats = isFree ? 0 : s.beatsPerBar;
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
          : "Recording freely — press Space on your next Beat 1 to close.",
      );
      startRecordingPoll();
    },
    [prepareForRecording, startRecordingPoll],
  );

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
      // 180 ms arming guard so the Spacebar click noise never false-triggers.
      if (performance.now() - armedStrumSince.current < 180) return;
      if (rms >= STRUM_RMS_THRESHOLD) {
        triggered = true;
        engine.setInputRmsListener(null);
        // Back up 20 ms to catch the very leading edge of the pick attack!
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
    jobRef.current = null;
    engineRef.current?.endCaptureRetention();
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
        setStatusNote("Playing — press Space anytime to overdub on Beat 1.");
      });
    }
  }, [armOverdub, beginFirstLayer, cancelPendingRecord, clearPoll, finalizeFreeFirstLoop, prepareForRecording]);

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
      setBeat(IDLE_BEAT);
      setPhase("stopped");
      setStatusNote("Paused — press Play or Space to restart from Beat 1.");
    } else if (p === "stopped") {
      pedalPress();
    }
  }, [cancelPendingRecord, pedalPress]);

  const undoLayer = useCallback(() => {
    const engine = engineRef.current;
    if (!engine || internalLayers.current.length === 0) return;
    const last = internalLayers.current[internalLayers.current.length - 1];
    internalLayers.current = internalLayers.current.slice(0, -1);
    engine.removeLayer(last.id);
    if (soloId === last.id) setSoloId(null);
    syncPublicLayers();

    if (internalLayers.current.length === 0) {
      clearPoll();
      clearTailTimers();
      jobRef.current = null;
      engine.stopTransport();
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
    setBeat(IDLE_BEAT);
    syncPublicLayers();
    setPhase("empty");
    setStatusNote("Loop cleared. Set bars & groove, then hit Record.");
  }, [clearPoll, clearTailTimers, syncPublicLayers]);

  const updateLayer = useCallback(
    (
      id: string,
      patch: { volume?: number; pan?: number; tone?: LayerTone; muted?: boolean; pocketShiftMs?: number; tighten?: number },
    ) => {
      const idx = internalLayers.current.findIndex((l) => l.id === id);
      if (idx < 0) return;
      const layer = internalLayers.current[idx];
      let needsDsp = false;
      let needsMix = false;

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
      syncPublicLayers();
      if (internalLayers.current.length === 0) {
        engineRef.current?.stopTransport();
        setBeat(IDLE_BEAT);
        setPhase("empty");
        setStatusNote("All layers removed.");
      }
    },
    [soloId, syncPublicLayers],
  );

  const exportWav = useCallback(() => {
    const bytes = engineRef.current?.exportMixWav(2);
    if (!bytes) return;
    const blob = new Blob([bytes.buffer as ArrayBuffer], { type: "audio/wav" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `piekey-loop-${settingsRef.current.bpm}bpm-${settingsRef.current.activeBars}bars.wav`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusNote("Exported 2-cycle stereo WAV mix.");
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
    if (internalLayers.current.length > 0) return; // Tempo locks once Layer 1 audio exists.
    setBpmState(clampToolBpm(next));
  }, []);

  const setBeatsPerBar = useCallback((next: number) => {
    if (internalLayers.current.length > 0) return;
    setBeatsPerBarState(Math.max(2, Math.min(7, Math.round(next))));
  }, []);

  const setBarChoice = useCallback((next: BarChoice) => {
    if (internalLayers.current.length > 0) return;
    setBarChoiceState(next);
    if (next !== "free") setActiveBars(next);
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
    layers,
    soloId,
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
    pedalPress,
    togglePlayStop,
    undoLayer,
    clearAll,
    updateLayer,
    autoAlignLayer,
    toggleSolo,
    removeLayer,
    exportWav,
    startCalibration,
    cancelCalibration,
  };
}
