import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { inputLag, nativeContext, heardTime } from "../audio/latency";
import { roomIrBuffer, roomSend } from "../audio/room";
import { clickBuffer, OneShots } from "../audio/samples";
import { playDrum } from "../audio/voices";
import { categoryRoomScale, createBus, type ManagedBus } from "../audio/volume";
import { resolveArrangementCycle, totalArrangementCycles, type ArrangementBlock } from "./arrangement";
import { encodeWavStereo, normalizeStereoMix } from "./dsp";
import {
  defaultLayerFx,
  delayDivisionBeats,
  loadLooperRoundTripMs,
  TONE_PRESETS,
  type GrooveStyle,
  type InputChannelMode,
  type LayerFx,
  type LayerTone,
} from "./presets";
import {
  createSwitchDetector,
  SWITCH_THRESHOLDS,
  type SwitchDetector,
  type SwitchFlipEvent,
  type SwitchSensitivity,
} from "./switchDetector";

// Sample-accurate multi-track guitar looper audio engine on Piekey's shared AudioContext.
// Capture & pickup-switch impulse detection both run on the audio thread (AudioWorklet with
// ScriptProcessor fallback) using the exact hardware sample clock, keeping the main UI thread
// free of per-sample DSP and eliminating codec lag, clock drift, and main-thread jank.

const WORKLET_NAME = "piekey-looper-capture-v5";
const WORKLET_CODE = `
class WorkletHP {
  constructor(sr, fc) {
    const f = Math.max(100, Math.min(sr * 0.44, fc));
    const w0 = (2 * Math.PI * f) / sr;
    const alpha = Math.sin(w0) / 1.41421356;
    const cosw = Math.cos(w0);
    const a0 = 1 + alpha;
    this.b0 = (1 + cosw) / 2 / a0;
    this.b1 = -(1 + cosw) / a0;
    this.b2 = (1 + cosw) / 2 / a0;
    this.a1 = (-2 * cosw) / a0;
    this.a2 = (1 - alpha) / a0;
    this.x1 = 0; this.x2 = 0; this.y1 = 0; this.y2 = 0;
  }
  step(xi) {
    const yi = this.b0 * xi + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = xi; this.y2 = this.y1; this.y1 = yi;
    return yi;
  }
}

class PiekeyLooperCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    const sr = sampleRate || 48000;
    this.sr = sr;
    this.avg0 = 0;
    this.avg1 = 0;
    this.pick = 0;
    this.prevPick = 0;
    this.mixScratch = new Float32Array(128);
    this.channelMode = "auto"; // "auto" | "ch1" | "ch2"
    // 2048-sample chunks (~42 ms at 48 kHz) keep IPC overhead tiny while switch detection runs every 128 samples (~2.7 ms).
    this.buf = new Float32Array(2048);
    this.fill = 0;
    this.startFrame = 0;

    // On-thread >15 kHz pickup-switch impulse detector with crest-factor & sustained-sibilance rejection.
    this.hp12a = new WorkletHP(sr, Math.min(12000, sr * 0.34));
    this.hp12b = new WorkletHP(sr, Math.min(12000, sr * 0.34));
    this.hp15a = new WorkletHP(sr, Math.min(15000, sr * 0.42));
    this.hp15b = new WorkletHP(sr, Math.min(15000, sr * 0.42));
    this.rmsAlpha = 1 - Math.exp(-1 / (sr * 0.015));
    this.bgAlpha = 1 - Math.exp(-128 / (sr * 0.03));
    this.rmsSq = 1e-10;
    this.bg15Sq = 1e-10;
    this.lastFireFrame = -sr * 10;
    this.minHp15Db = -63;
    this.minRatio15To12 = 0.64;
    this.minHp15ToRmsDb = -25;
    this.minCrest15 = 3.6;
    this.minJumpOverBgDb = 26;
    this.refractoryFrames = Math.round(0.16 * sr);
    this.switchEnabled = false;

    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.cmd === "thresholds") {
        this.minHp15Db = m.minHp15Db;
        this.minRatio15To12 = m.minRatio15To12;
        this.minHp15ToRmsDb = m.minHp15ToRmsDb;
        this.minCrest15 = m.minCrest15 ?? 3.6;
        this.minJumpOverBgDb = m.minJumpOverBgDb ?? 26;
        this.refractoryFrames = Math.round((m.refractoryMs / 1000) * this.sr);
      } else if (m.cmd === "channel") {
        this.channelMode = m.mode || "auto";
      } else if (m.cmd === "enabled") {
        this.switchEnabled = Boolean(m.enabled);
      }
    };
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 && input[1] && input[1].length === ch0.length ? input[1] : null;
    if (this.channelMode === "ch1") {
      this.pick = 0;
    } else if (this.channelMode === "ch2" && ch1) {
      this.pick = 1;
    } else if (ch1) {
      let s0 = 0, s1 = 0;
      for (let i = 0; i < ch0.length; i++) { s0 += ch0[i] * ch0[i]; s1 += ch1[i] * ch1[i]; }
      const r0 = Math.sqrt(s0 / ch0.length);
      const r1 = Math.sqrt(s1 / ch0.length);
      this.avg0 = this.avg0 * 0.94 + r0 * 0.06;
      this.avg1 = this.avg1 * 0.94 + r1 * 0.06;
      if (this.avg1 > 0.002 && this.avg1 > this.avg0 * 2.1) this.pick = 1;
      else if (this.avg0 > 0.002 && this.avg0 > this.avg1 * 2.1) this.pick = 0;
    } else {
      this.pick = 0;
    }
    let src = this.pick === 1 && ch1 ? ch1 : ch0;
    // Smooth 128-sample crossfade when Auto switches between Ch 1 and Ch 2 so no hard sample-step click is injected!
    if (this.pick !== this.prevPick && ch1) {
      const from = this.prevPick === 1 ? ch1 : ch0;
      const to = this.pick === 1 ? ch1 : ch0;
      if (this.mixScratch.length !== src.length) this.mixScratch = new Float32Array(src.length);
      const n = src.length;
      for (let i = 0; i < n; i++) {
        const w = (i + 1) / n;
        this.mixScratch[i] = from[i] * (1 - w) + to[i] * w;
      }
      src = this.mixScratch;
    }
    this.prevPick = this.pick;

    // When recording mic on Ch 2, keep listening for guitar pickup-switch flips on Ch 1!
    const switchSrc = this.channelMode === "ch2" ? ch0 : src;

    // Audio-thread pickup-switch detection (~2.7 ms resolution, zero main-thread DSP cost; skipped when paused on mics).
    if (this.switchEnabled && this.sr >= 32000) {
      const preBg = Math.sqrt(Math.max(this.bg15Sq, 1e-12));
      let p12 = 0, p15 = 0, s15 = 0, peakIdx = 0;
      for (let i = 0; i < switchSrc.length; i++) {
        const xi = switchSrc[i];
        this.rmsSq += this.rmsAlpha * (xi * xi - this.rmsSq);
        const y12 = this.hp12b.step(this.hp12a.step(xi));
        const y15 = this.hp15b.step(this.hp15a.step(xi));
        s15 += y15 * y15;
        const a12 = Math.abs(y12); if (a12 > p12) p12 = a12;
        const a15 = Math.abs(y15); if (a15 > p15) { p15 = a15; peakIdx = i; }
      }
      const rms15 = Math.sqrt(s15 / switchSrc.length);
      this.bg15Sq += this.bgAlpha * (s15 / switchSrc.length - this.bg15Sq);

      if (p15 > 0.00025) {
        const rms = Math.sqrt(Math.max(this.rmsSq, 1e-12));
        const hp15Db = 20 * Math.log10(p15);
        const ratio15To12 = p15 / Math.max(p12, 1e-9);
        const hp15ToRmsDb = 20 * Math.log10(p15 / Math.max(rms, 1e-9));
        const crest15 = p15 / Math.max(rms15, 1e-9);
        const jumpOverBgDb = 20 * Math.log10(p15 / Math.max(preBg, 1e-9));
        const evFrame = currentFrame + peakIdx;
        if (
          hp15Db > this.minHp15Db &&
          ratio15To12 > this.minRatio15To12 &&
          hp15ToRmsDb > this.minHp15ToRmsDb &&
          crest15 > this.minCrest15 &&
          jumpOverBgDb > this.minJumpOverBgDb &&
          evFrame - this.lastFireFrame >= this.refractoryFrames
        ) {
          this.lastFireFrame = evFrame;
          this.port.postMessage({ type: "switch", frame: evFrame, hp15Db, ratio15To12, hp15ToRmsDb });
        }
      }
    }

    if (this.fill === 0) this.startFrame = currentFrame;
    let offset = 0;
    while (offset < src.length) {
      const space = this.buf.length - this.fill;
      const take = Math.min(space, src.length - offset);
      this.buf.set(src.subarray(offset, offset + take), this.fill);
      this.fill += take;
      offset += take;
      if (this.fill >= this.buf.length) {
        const out = this.buf;
        this.port.postMessage({ type: "chunk", startFrame: this.startFrame, data: out }, [out.buffer]);
        this.buf = new Float32Array(2048);
        this.fill = 0;
        this.startFrame = currentFrame + offset;
      }
    }
    return true;
  }
}
registerProcessor("${WORKLET_NAME}", PiekeyLooperCapture);
`;

const registeredWorklets = new WeakSet<AudioContext>();
const driveCurveCache = new Map<number, Float32Array<ArrayBuffer>>();

function makeDriveCurve(drivePct: number): Float32Array<ArrayBuffer> {
  const key = Math.max(0, Math.min(100, Math.round(drivePct)));
  const cached = driveCurveCache.get(key);
  if (cached) return cached;
  const n = 513;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const amt = key / 100;
  if (amt < 0.01) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / (n - 1) - 1;
  } else {
    const k = 1 + amt * 11;
    const asym = amt * 0.12;
    const norm = Math.tanh(k + asym);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = (Math.tanh(k * x + asym) - Math.tanh(asym)) / Math.max(0.25, norm);
    }
  }
  driveCurveCache.set(key, curve);
  return curve;
}

interface CaptureChunk {
  startFrame: number;
  data: Float32Array;
}

export interface LayerPlaybackConfig {
  id: string;
  samples: Float32Array;
  volume: number;
  pan: number;
  tone: LayerTone;
  muted: boolean;
  fx?: LayerFx;
}

interface LayerChannel {
  id: string;
  samples: Float32Array;
  audioBuffer: AudioBuffer;
  source: AudioBufferSourceNode | null;
  sourceGain: GainNode | null;
  xfade: GainNode;
  hpf: BiquadFilterNode;
  lowShelf: BiquadFilterNode;
  midPeak: BiquadFilterNode;
  highFilter: BiquadFilterNode;
  fxIn: GainNode;
  fxOut: GainNode;
  // Lazy true-bypass FX stages (only allocated & wired when the user turns that FX knob > 0!)
  drivePre: GainNode | null;
  driveShaper: WaveShaperNode | null;
  driveCab: BiquadFilterNode | null;
  drivePost: GainNode | null;
  driveActive: boolean;
  lastDriveVal: number;
  comp: DynamicsCompressorNode | null;
  compMakeup: GainNode | null;
  compActive: boolean;
  lofiHp: BiquadFilterNode | null;
  lofiLp: BiquadFilterNode | null;
  lofiActive: boolean;
  chorusDelay: DelayNode | null;
  chorusLfo: OscillatorNode | null;
  chorusDepth: GainNode | null;
  chorusWet: GainNode | null;
  chorusActive: boolean;
  delayNode: DelayNode | null;
  delayTone: BiquadFilterNode | null;
  delayFb: GainNode | null;
  delayWet: GainNode | null;
  delayActive: boolean;
  volumeGain: GainNode;
  arrangeGain: GainNode;
  panner: StereoPannerNode | null;
  roomTap: GainNode | null;
  volume: number;
  pan: number;
  tone: LayerTone;
  muted: boolean;
  fx: LayerFx;
}

export interface TransportPhase {
  playing: boolean;
  countingIn: boolean;
  countInBeat: number; // 0..beatsPerBar-1 during count-in
  countInBeats: number;
  cycle: number; // 0, 1, 2...
  phase: number; // 0..1 within loop
  beatInLoop: number; // 0..totalBeats-1
  beatInBar: number; // 0..beatsPerBar-1
  barIndex: number; // 0..bars-1
  heardTimeS: number;
  arrangementBlockIndex: number; // -1 when not in arrangement mode
  arrangementRepeatIndex: number;
  arrangementTotalCycles: number;
}

type WorkletMessage =
  | { type: "chunk"; startFrame: number; data: Float32Array }
  | { type: "switch"; frame: number; hp15Db: number; ratio15To12: number; hp15ToRmsDb: number };

export class LooperAudioEngine {
  private rawCtx: AudioContext | null = null;
  private nativeCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private grooveBus: ManagedBus | null = null;
  private shots = new OneShots();

  // Capture graph (runs on nativeCtx so AudioWorklet and MediaStreamSource share the exact hardware clock).
  private captureStream: MediaStream | null = null;
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private captureNode: AudioNode | null = null;
  private captureWorklet: AudioWorkletNode | null = null;
  private captureSink: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private monitorEnabled = false;

  // Frame-indexed capture ring buffer.
  private chunks: CaptureChunk[] = [];
  private retainFromFrame: number | null = null;
  private latestFrame = 0;
  private inputPeak = 0;

  // Pickup-switch impulse detector fallback (for ScriptProcessor only; Worklet runs it on-thread).
  private fallbackSwitchDetector: SwitchDetector | null = null;
  private switchSensitivity: SwitchSensitivity = "balanced";
  private switchDetectionEnabled = false;
  private inputChannelMode: InputChannelMode = "auto";
  private onSwitchFlipCallback: ((ev: SwitchFlipEvent) => void) | null = null;
  private recentSwitchFrames: number[] = [];

  // Multi-track layer strips.
  private layers = new Map<string, LayerChannel>();
  private soloId: string | null = null;

  // Arrangement / song block playback state.
  private arrangementMode = false;
  private arrangementBlocks: ArrangementBlock[] = [];
  private soloBlockId: string | null = null;
  private scheduledArrangeCycle = -1;

  // Master transport state.
  private transportPlaying = false;
  private cycleStartTime = 0; // AudioContext time of Cycle 0 Beat 1
  private countInStartTime = 0;
  private countInBeats = 0;
  private countOutEndTimeS: number | null = null;
  private loopSamples = 0;
  private loopDurationS = 0;
  private bpm = 96;
  private beatsPerBar = 4;
  private totalBeats = 16;

  // Groove scheduler state.
  private grooveStyle: GrooveStyle = "drums";
  private grooveMuted = false;
  private grooveGain = 0.65;
  private grooveTimer: number | null = null;
  private nextScheduledStep = 0;
  private onBeatCallback: ((info: { index: number; counting: boolean; countOut: boolean; atS: number }) => void) | null = null;
  private onInputRmsCallback: ((rms: number, endFrame: number) => void) | null = null;

  async init(): Promise<number> {
    ensureAudio();
    await Tone.start();
    const raw = Tone.getContext().rawContext as AudioContext;
    const native = nativeContext(raw);
    if (raw.state === "suspended") await raw.resume();
    this.rawCtx = raw;
    this.nativeCtx = native;

    if (!this.masterGain) {
      const g = raw.createGain();
      g.gain.value = 0.92;
      Tone.connect(g, Tone.getDestination());
      this.masterGain = g;
    }
    if (!this.grooveBus) {
      this.grooveBus = createBus("band", -2);
    }
    return raw.sampleRate;
  }

  get sampleRate(): number {
    return this.rawCtx?.sampleRate ?? 48000;
  }

  /** Current integer sample frame on the shared AudioContext clock. */
  get currentFrame(): number {
    const ctx = this.nativeCtx ?? this.rawCtx;
    if (!ctx) return this.latestFrame;
    return Math.round(ctx.currentTime * ctx.sampleRate);
  }

  get currentTime(): number {
    return this.rawCtx?.currentTime ?? 0;
  }

  /**
   * True end-to-end LooperAudioEngine round-trip latency in milliseconds:
   * - Uses the direct capture-clock calibration (`guitar-looper-roundtrip-ms`) when available.
   * - Otherwise combines live output pipeline delay (`getOutputTimestamp` / `outputLatency + baseLatency`)
   *   with a realistic playback-context input buffer estimate (never under-reporting Chrome's `playback` FIFO).
   */
  estimatedRoundTripMs(): number {
    const calibrated = loadLooperRoundTripMs();
    if (calibrated !== null) return calibrated;
    const native = this.nativeCtx;
    let outS = 0.045;
    if (native) {
      const propOutS = (native.outputLatency || 0) + (native.baseLatency || 0);
      const liveOutS = native.currentTime - heardTime(native);
      const validLive = Number.isFinite(liveOutS) && liveOutS > 0.005 && liveOutS < 0.25 ? liveOutS : 0;
      outS = Math.max(propOutS, validLive) || 0.045;
    }
    // Tone's AudioContext uses latencyHint:"playback", whose MediaStream input FIFO adds ~30-45 ms
    // even when useInput's separate "interactive" context measures ~8 ms.
    const fallbackInMs = Math.max(inputLag(), 35);
    return Math.round(outS * 1000 + fallbackInMs);
  }

  setBeatListener(fn: ((info: { index: number; counting: boolean; countOut: boolean; atS: number }) => void) | null): void {
    this.onBeatCallback = fn;
  }

  setInputRmsListener(fn: ((rms: number, endFrame: number) => void) | null): void {
    this.onInputRmsCallback = fn;
  }

  setSwitchFlipListener(fn: ((ev: SwitchFlipEvent) => void) | null): void {
    this.onSwitchFlipCallback = fn;
  }

  setSwitchSensitivity(sensitivity: SwitchSensitivity): void {
    this.switchSensitivity = sensitivity;
    this.fallbackSwitchDetector?.setSensitivity(sensitivity);
    if (this.captureWorklet) {
      const t = SWITCH_THRESHOLDS[sensitivity];
      this.captureWorklet.port.postMessage({ cmd: "thresholds", ...t });
    }
  }

  setSwitchDetectionEnabled(enabled: boolean): void {
    this.switchDetectionEnabled = enabled;
    if (!enabled) this.fallbackSwitchDetector?.reset();
    if (this.captureWorklet) {
      this.captureWorklet.port.postMessage({ cmd: "enabled", enabled });
    }
  }

  setInputChannelMode(mode: InputChannelMode): void {
    this.inputChannelMode = mode;
    if (this.captureWorklet) {
      this.captureWorklet.port.postMessage({ cmd: "channel", mode });
    }
  }

  /** Local sample offsets (relative to `fromFrame`) of switch clicks heard within `[fromFrame, fromFrame + length)`. */
  getSwitchFramesInRange(fromFrame: number, length: number): number[] {
    const end = fromFrame + length;
    const out: number[] = [];
    for (const f of this.recentSwitchFrames) {
      if (f >= fromFrame && f < end) out.push(f - fromFrame);
    }
    return out;
  }

  setCountOutBoundary(endTimeS: number | null): void {
    this.countOutEndTimeS = endTimeS;
  }

  /** Configure Song/Block arrangement mode & schedule active track gates cleanly. */
  setArrangement(opts: { enabled: boolean; blocks: ArrangementBlock[]; soloBlockId: string | null }): void {
    this.arrangementMode = opts.enabled;
    this.arrangementBlocks = opts.blocks;
    this.soloBlockId = opts.soloBlockId;
    this.scheduledArrangeCycle = -1;
    this.applyImmediateArrangementGates();
  }

  getLiveInputLevel(): number {
    return this.inputPeak;
  }

  /** Attach live MediaStream to sample-accurate AudioWorklet (with ScriptProcessor fallback). */
  async attachInputStream(stream: MediaStream | null): Promise<boolean> {
    if (!stream) {
      this.detachInputStream();
      return false;
    }
    if (this.captureStream === stream && this.captureNode) return true;
    this.detachInputStream();
    await this.init();
    const native = this.nativeCtx;
    if (!native) return false;

    this.captureStream = stream;
    const src = native.createMediaStreamSource(stream);
    const sink = native.createGain();
    sink.gain.value = 0;
    sink.connect(native.destination);
    this.captureSource = src;
    this.captureSink = sink;

    // Optional live direct monitoring (OFF by default to prevent speaker feedback).
    const mon = native.createGain();
    mon.gain.value = this.monitorEnabled ? 0.8 : 0;
    src.connect(mon);
    mon.connect(native.destination);
    this.monitorGain = mon;

    let attachedWorklet = false;
    if (native.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      try {
        if (!registeredWorklets.has(native)) {
          const blob = new Blob([WORKLET_CODE], { type: "application/javascript" });
          const url = URL.createObjectURL(blob);
          try {
            await native.audioWorklet.addModule(url);
            registeredWorklets.add(native);
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        const worklet = new AudioWorkletNode(native, WORKLET_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 2,
          channelCountMode: "explicit",
        });
        const t = SWITCH_THRESHOLDS[this.switchSensitivity];
        worklet.port.postMessage({ cmd: "thresholds", ...t });
        worklet.port.postMessage({ cmd: "channel", mode: this.inputChannelMode });
        worklet.port.postMessage({ cmd: "enabled", enabled: this.switchDetectionEnabled });
        worklet.port.onmessage = (event: MessageEvent<WorkletMessage>) => {
          const msg = event.data;
          if (!msg) return;
          if (msg.type === "switch") {
            this.handleSwitchEvent(msg);
          } else if (msg.type === "chunk" && msg.data) {
            this.ingestChunk(msg.startFrame, msg.data, false);
          }
        };
        src.connect(worklet);
        worklet.connect(sink);
        this.captureNode = worklet;
        this.captureWorklet = worklet;
        this.fallbackSwitchDetector = null;
        attachedWorklet = true;
      } catch {
        attachedWorklet = false;
      }
    }

    if (!attachedWorklet && typeof native.createScriptProcessor === "function") {
      this.fallbackSwitchDetector = createSwitchDetector(native.sampleRate, this.switchSensitivity);
      const proc = native.createScriptProcessor(2048, 2, 1);
      let avg0 = 0;
      let avg1 = 0;
      let pick = 0;
      proc.onaudioprocess = (ev) => {
        const inBuf = ev.inputBuffer;
        const ch0 = inBuf.getChannelData(0);
        const ch1 = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : null;
        if (this.inputChannelMode === "ch1") {
          pick = 0;
        } else if (this.inputChannelMode === "ch2" && ch1) {
          pick = 1;
        } else if (ch1) {
          let s0 = 0;
          let s1 = 0;
          for (let i = 0; i < ch0.length; i++) {
            s0 += ch0[i] * ch0[i];
            s1 += ch1[i] * ch1[i];
          }
          avg0 = avg0 * 0.94 + Math.sqrt(s0 / ch0.length) * 0.06;
          avg1 = avg1 * 0.94 + Math.sqrt(s1 / ch0.length) * 0.06;
          if (avg1 > 0.0015 && avg1 > avg0 * 1.8) pick = 1;
          else if (avg0 > 0.0015 && avg0 > avg1 * 1.8) pick = 0;
        }
        const chosen = pick === 1 && ch1 ? ch1 : ch0;
        const copy = new Float32Array(chosen);
        const endFrame = Math.round(native.currentTime * native.sampleRate);
        this.ingestChunk(endFrame - copy.length, copy, true);
      };
      src.connect(proc);
      proc.connect(sink);
      this.captureNode = proc;
    }

    return this.captureNode !== null;
  }

  detachInputStream(): void {
    if (this.captureWorklet) {
      this.captureWorklet.port.onmessage = null;
      this.captureWorklet = null;
    }
    try { this.captureNode?.disconnect(); } catch { /* ignore */ }
    try { this.captureSource?.disconnect(); } catch { /* ignore */ }
    try { this.captureSink?.disconnect(); } catch { /* ignore */ }
    try { this.monitorGain?.disconnect(); } catch { /* ignore */ }
    this.captureNode = null;
    this.captureSource = null;
    this.captureSink = null;
    this.monitorGain = null;
    this.captureStream = null;
    this.chunks = [];
    this.inputPeak = 0;
    this.fallbackSwitchDetector?.reset();
  }

  setMonitor(enabled: boolean): void {
    this.monitorEnabled = enabled;
    if (this.monitorGain && this.nativeCtx) {
      this.monitorGain.gain.setTargetAtTime(enabled ? 0.8 : 0, this.nativeCtx.currentTime, 0.015);
    }
  }

  private handleSwitchEvent(ev: SwitchFlipEvent): void {
    this.recentSwitchFrames.push(ev.frame);
    if (this.recentSwitchFrames.length > 64) this.recentSwitchFrames.shift();
    this.onSwitchFlipCallback?.(ev);
  }

  private ingestChunk(startFrame: number, data: Float32Array, runFallbackDetector: boolean): void {
    this.chunks.push({ startFrame, data });
    const endFrame = startFrame + data.length;
    this.latestFrame = endFrame;

    if (runFallbackDetector && this.switchDetectionEnabled && this.fallbackSwitchDetector) {
      const sw = this.fallbackSwitchDetector.process(data, startFrame);
      if (sw) this.handleSwitchEvent(sw);
    }

    // Only compute chunk RMS when armed-on-strum listener is active (or sample every 4th sample for meter).
    if (this.onInputRmsCallback) {
      let sum = 0;
      for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
      const rms = Math.sqrt(sum / Math.max(1, data.length));
      this.inputPeak = Math.min(1, Math.sqrt(rms) * 2.2);
      this.onInputRmsCallback(rms, endFrame);
    } else {
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < data.length; i += 4) {
        sum += data[i] * data[i];
        cnt++;
      }
      this.inputPeak = Math.min(1, Math.sqrt(Math.sqrt(sum / Math.max(1, cnt))) * 1.4);
    }

    // Prune old chunks cleanly in batches (avoid O(N) shift on every chunk).
    const sr = this.sampleRate;
    const minKeep = this.retainFromFrame !== null
      ? Math.min(this.retainFromFrame, endFrame - sr * 2)
      : endFrame - sr * 2;
    let drop = 0;
    while (drop < this.chunks.length - 2 && this.chunks[drop].startFrame + this.chunks[drop].data.length < minKeep) {
      drop++;
    }
    if (drop >= 8 || (this.retainFromFrame === null && drop > 0 && this.chunks.length > 64)) {
      this.chunks = this.chunks.slice(drop);
    }
  }

  /** Lock chunk retention from `fromFrame` onward during recording/overdubbing. */
  beginCaptureRetention(fromFrame: number): void {
    this.retainFromFrame = fromFrame;
  }

  endCaptureRetention(): void {
    this.retainFromFrame = null;
  }

  /** Extract an exact frame-aligned PCM slice from the capture ring. */
  extractFrames(fromFrame: number, length: number): Float32Array {
    const out = new Float32Array(Math.max(0, Math.round(length)));
    if (out.length === 0 || this.chunks.length === 0) return out;
    const endFrame = fromFrame + out.length;
    for (const chunk of this.chunks) {
      const cStart = chunk.startFrame;
      const cEnd = cStart + chunk.data.length;
      if (cEnd <= fromFrame || cStart >= endFrame) continue;
      const copyStart = Math.max(fromFrame, cStart);
      const copyEnd = Math.min(endFrame, cEnd);
      const srcOffset = copyStart - cStart;
      const dstOffset = copyStart - fromFrame;
      out.set(chunk.data.subarray(srcOffset, srcOffset + (copyEnd - copyStart)), dstOffset);
    }
    return out;
  }

  /** Configure master loop timing & start (or restart) synchronized transport + groove. */
  startTransport(opts: {
    bpm: number;
    beatsPerBar: number;
    totalBeats: number;
    loopSamples: number;
    countInBeats?: number;
    anchorTimeS?: number;
  }): { cycleStartTime: number; cycleStartFrame: number; countInStartTime: number } {
    const raw = this.rawCtx;
    if (!raw) throw new Error("Audio engine not initialized");
    const sr = raw.sampleRate;
    this.bpm = opts.bpm;
    this.beatsPerBar = opts.beatsPerBar;
    this.totalBeats = opts.totalBeats;
    this.loopSamples = Math.max(1, Math.round(opts.loopSamples));
    this.loopDurationS = this.loopSamples / sr;
    this.countInBeats = opts.countInBeats ?? 0;
    this.scheduledArrangeCycle = -1;

    const spb = 60 / this.bpm;
    const now = raw.currentTime;
    if (opts.anchorTimeS !== undefined) {
      this.cycleStartTime = opts.anchorTimeS;
      this.countInStartTime = this.cycleStartTime - this.countInBeats * spb;
    } else {
      const lead = 0.08;
      this.countInStartTime = now + lead;
      this.cycleStartTime = this.countInStartTime + this.countInBeats * spb;
    }

    this.transportPlaying = true;
    for (const ch of this.layers.values()) this.applyLayerFx(ch);
    this.applyImmediateArrangementGates();
    this.restartAllLayerSources(this.cycleStartTime);
    this.startGrooveScheduler();

    return {
      cycleStartTime: this.cycleStartTime,
      cycleStartFrame: Math.round(this.cycleStartTime * sr),
      countInStartTime: this.countInStartTime,
    };
  }

  /** Update loop length cleanly (e.g. after dynamic cut or multi-cycle overdub) without stopping groove. */
  reanchorLoop(opts: {
    bpm: number;
    beatsPerBar: number;
    totalBeats: number;
    loopSamples: number;
    cycleStartTime: number;
  }): void {
    const raw = this.rawCtx;
    if (!raw) return;
    this.bpm = opts.bpm;
    this.beatsPerBar = opts.beatsPerBar;
    this.totalBeats = opts.totalBeats;
    this.loopSamples = Math.max(1, Math.round(opts.loopSamples));
    this.loopDurationS = this.loopSamples / raw.sampleRate;
    this.countInBeats = 0;
    this.countOutEndTimeS = null;
    this.cycleStartTime = opts.cycleStartTime;
    this.countInStartTime = opts.cycleStartTime;
    this.transportPlaying = true;
    this.scheduledArrangeCycle = -1;
    for (const ch of this.layers.values()) this.applyLayerFx(ch);
    this.applyImmediateArrangementGates();
    this.restartAllLayerSources(this.cycleStartTime);
    this.startGrooveScheduler();
  }

  stopTransport(): void {
    this.transportPlaying = false;
    this.countOutEndTimeS = null;
    this.scheduledArrangeCycle = -1;
    this.stopGrooveScheduler();
    this.shots.stopAll();
    for (const layer of this.layers.values()) {
      this.stopLayerSource(layer);
    }
  }

  /** Exact time & sample frame of the upcoming Beat 1 (next cycle boundary). */
  nextCycleBoundary(): { timeS: number; frame: number; cycleIndex: number } {
    const raw = this.rawCtx;
    if (!raw || this.loopDurationS <= 0) return { timeS: 0, frame: 0, cycleIndex: 0 };
    const now = raw.currentTime;
    const elapsed = now - this.cycleStartTime;
    const nextCycle = elapsed < -0.065 ? 0 : Math.floor((elapsed + 0.065) / this.loopDurationS) + 1;
    const timeS = this.cycleStartTime + nextCycle * this.loopDurationS;
    return { timeS, frame: Math.round(timeS * raw.sampleRate), cycleIndex: nextCycle };
  }

  /** Exact time & sample frame of a future bar boundary relative to the current Beat 1 anchor. */
  computeCountOutTarget(extraBars: number, minLeadBeats = 1.6): { timeS: number; frame: number; totalBars: number } {
    const raw = this.rawCtx;
    if (!raw) return { timeS: 0, frame: 0, totalBars: 1 };
    const spb = 60 / this.bpm;
    const barDur = spb * this.beatsPerBar;
    const elapsedS = Math.max(0, raw.currentTime - this.cycleStartTime);
    const elapsedBeats = elapsedS / spb;
    const currentBar = Math.floor(elapsedBeats / this.beatsPerBar);
    const beatsLeftInBar = (currentBar + 1) * this.beatsPerBar - elapsedBeats;

    let targetBars: number;
    if (extraBars <= 0) {
      targetBars = beatsLeftInBar >= minLeadBeats ? currentBar + 1 : currentBar + 2;
    } else {
      const base = beatsLeftInBar < 0.75 ? currentBar + 2 : currentBar + 1;
      targetBars = base + extraBars;
    }
    targetBars = Math.max(1, targetBars);
    const timeS = this.cycleStartTime + targetBars * barDur;
    return { timeS, frame: Math.round(timeS * raw.sampleRate), totalBars: targetBars };
  }

  private blockForCycle(cycleIndex: number): ArrangementBlock | null {
    if (!this.arrangementMode || this.arrangementBlocks.length === 0) return null;
    if (this.soloBlockId) {
      const solo = this.arrangementBlocks.find((b) => b.id === this.soloBlockId);
      if (solo) return solo;
    }
    return resolveArrangementCycle(this.arrangementBlocks, cycleIndex)?.block ?? null;
  }

  /** Current heard playhead phase for smooth 60 fps ring, waveform & arrangement cursor animation. */
  getTransportPhase(): TransportPhase {
    const raw = this.rawCtx;
    if (!raw || !this.transportPlaying) {
      return {
        playing: false,
        countingIn: false,
        countInBeat: 0,
        countInBeats: this.countInBeats,
        cycle: 0,
        phase: 0,
        beatInLoop: 0,
        beatInBar: 0,
        barIndex: 0,
        heardTimeS: 0,
        arrangementBlockIndex: -1,
        arrangementRepeatIndex: 0,
        arrangementTotalCycles: 0,
      };
    }
    const heard = heardTime(raw);
    if (heard < this.cycleStartTime) {
      const spb = 60 / this.bpm;
      const sinceCount = Math.max(0, heard - this.countInStartTime);
      const countBeat = Math.min(Math.max(0, this.countInBeats - 1), Math.floor(sinceCount / spb));
      return {
        playing: true,
        countingIn: true,
        countInBeat: countBeat,
        countInBeats: this.countInBeats,
        cycle: -1,
        phase: 0,
        beatInLoop: 0,
        beatInBar: countBeat % this.beatsPerBar,
        barIndex: 0,
        heardTimeS: heard,
        arrangementBlockIndex: -1,
        arrangementRepeatIndex: 0,
        arrangementTotalCycles: 0,
      };
    }
    const elapsed = Math.max(0, heard - this.cycleStartTime);
    const dur = Math.max(0.05, this.loopDurationS);
    const cycle = Math.floor(elapsed / dur);
    const inLoop = elapsed - cycle * dur;
    const phase = Math.max(0, Math.min(1, inLoop / dur));
    const beatFloat = phase * this.totalBeats;
    const beatInLoop = Math.min(this.totalBeats - 1, Math.floor(beatFloat));

    let arrangementBlockIndex = -1;
    let arrangementRepeatIndex = 0;
    let arrangementTotalCycles = 0;
    if (this.arrangementMode && this.arrangementBlocks.length > 0) {
      if (this.soloBlockId) {
        const idx = this.arrangementBlocks.findIndex((b) => b.id === this.soloBlockId);
        if (idx >= 0) {
          arrangementBlockIndex = idx;
          arrangementRepeatIndex = cycle % Math.max(1, this.arrangementBlocks[idx].repeats);
          arrangementTotalCycles = this.arrangementBlocks[idx].repeats;
        }
      } else {
        const resolved = resolveArrangementCycle(this.arrangementBlocks, cycle);
        if (resolved) {
          arrangementBlockIndex = resolved.blockIndex;
          arrangementRepeatIndex = resolved.repeatIndex;
          arrangementTotalCycles = resolved.totalCycles;
        }
      }
    }

    return {
      playing: true,
      countingIn: false,
      countInBeat: 0,
      countInBeats: 0,
      cycle,
      phase,
      beatInLoop,
      beatInBar: beatInLoop % this.beatsPerBar,
      barIndex: Math.floor(beatInLoop / this.beatsPerBar),
      heardTimeS: heard,
      arrangementBlockIndex,
      arrangementRepeatIndex,
      arrangementTotalCycles,
    };
  }

  setGroove(style: GrooveStyle, muted = false, gain = 0.65): void {
    this.grooveStyle = style;
    this.grooveMuted = muted;
    this.grooveGain = Math.max(0, Math.min(1, gain));
  }

  /** Add or hot-swap a layer's audio buffer, locked sample-accurately to the loop clock. */
  upsertLayer(config: LayerPlaybackConfig): void {
    const raw = this.rawCtx;
    if (!raw || !this.masterGain) return;
    const sr = raw.sampleRate;
    const audioBuffer = raw.createBuffer(1, Math.max(1, config.samples.length), sr);
    audioBuffer.getChannelData(0).set(config.samples);
    const fx = config.fx ?? defaultLayerFx(config.tone);

    const existing = this.layers.get(config.id);
    if (existing) {
      existing.samples = config.samples;
      existing.audioBuffer = audioBuffer;
      existing.volume = config.volume;
      existing.pan = config.pan;
      existing.tone = config.tone;
      existing.muted = config.muted;
      existing.fx = { ...fx };
      this.applyToneStrip(existing);
      this.applyLayerFx(existing);
      this.applyLayerGains();
      this.applyImmediateArrangementGates();
      if (this.transportPlaying) {
        this.hotSwapLayerSource(existing);
      }
      return;
    }

    // Minimal zero-overhead clean path by default:
    // xfade -> hpf -> lowShelf -> midPeak -> highFilter -> fxIn -> fxOut -> volumeGain -> arrangeGain -> panner -> masterGain
    const xfade = raw.createGain();
    xfade.gain.value = 1;
    const hpf = raw.createBiquadFilter();
    const lowShelf = raw.createBiquadFilter();
    const midPeak = raw.createBiquadFilter();
    const highFilter = raw.createBiquadFilter();
    const fxIn = raw.createGain();
    const fxOut = raw.createGain();
    const volumeGain = raw.createGain();
    const arrangeGain = raw.createGain();
    arrangeGain.gain.value = 1;
    const panner = typeof raw.createStereoPanner === "function" ? raw.createStereoPanner() : null;

    xfade.connect(hpf);
    hpf.connect(lowShelf);
    lowShelf.connect(midPeak);
    midPeak.connect(highFilter);
    highFilter.connect(fxIn);
    fxIn.connect(fxOut);
    fxOut.connect(volumeGain);
    volumeGain.connect(arrangeGain);
    const tail: AudioNode = panner ? (arrangeGain.connect(panner), panner) : arrangeGain;
    tail.connect(this.masterGain);

    const channel: LayerChannel = {
      id: config.id,
      samples: config.samples,
      audioBuffer,
      source: null,
      sourceGain: null,
      xfade,
      hpf,
      lowShelf,
      midPeak,
      highFilter,
      fxIn,
      fxOut,
      drivePre: null,
      driveShaper: null,
      driveCab: null,
      drivePost: null,
      driveActive: false,
      lastDriveVal: -1,
      comp: null,
      compMakeup: null,
      compActive: false,
      lofiHp: null,
      lofiLp: null,
      lofiActive: false,
      chorusDelay: null,
      chorusLfo: null,
      chorusDepth: null,
      chorusWet: null,
      chorusActive: false,
      delayNode: null,
      delayTone: null,
      delayFb: null,
      delayWet: null,
      delayActive: false,
      volumeGain,
      arrangeGain,
      panner,
      roomTap: null,
      volume: config.volume,
      pan: config.pan,
      tone: config.tone,
      muted: config.muted,
      fx: { ...fx },
    };
    this.applyToneStrip(channel);
    this.applyLayerFx(channel);
    this.layers.set(config.id, channel);
    this.applyLayerGains();
    this.applyImmediateArrangementGates();
    if (this.transportPlaying) {
      this.hotSwapLayerSource(channel);
    }
  }

  updateLayerMix(
    id: string,
    patch: { volume?: number; pan?: number; tone?: LayerTone; muted?: boolean; fx?: Partial<LayerFx> },
  ): void {
    const ch = this.layers.get(id);
    if (!ch) return;
    if (patch.volume !== undefined) ch.volume = patch.volume;
    if (patch.pan !== undefined) ch.pan = patch.pan;
    if (patch.tone !== undefined) ch.tone = patch.tone;
    if (patch.muted !== undefined) ch.muted = patch.muted;
    if (patch.fx) ch.fx = { ...ch.fx, ...patch.fx };
    this.applyToneStrip(ch);
    this.applyLayerFx(ch);
    this.applyLayerGains();
  }

  setSolo(id: string | null): void {
    this.soloId = id;
    this.applyLayerGains();
  }

  removeLayer(id: string): void {
    const ch = this.layers.get(id);
    if (!ch) return;
    this.stopLayerSource(ch);
    try { ch.chorusLfo?.stop(); } catch { /* ignore */ }
    for (const node of [
      ch.xfade,
      ch.hpf,
      ch.lowShelf,
      ch.midPeak,
      ch.highFilter,
      ch.fxIn,
      ch.fxOut,
      ch.drivePre,
      ch.driveShaper,
      ch.driveCab,
      ch.drivePost,
      ch.comp,
      ch.compMakeup,
      ch.lofiHp,
      ch.lofiLp,
      ch.chorusDelay,
      ch.chorusLfo,
      ch.chorusDepth,
      ch.chorusWet,
      ch.delayNode,
      ch.delayTone,
      ch.delayFb,
      ch.delayWet,
      ch.volumeGain,
      ch.arrangeGain,
      ch.panner,
      ch.roomTap,
    ]) {
      try { node?.disconnect(); } catch { /* ignore */ }
    }
    this.layers.delete(id);
    if (this.soloId === id) {
      this.soloId = null;
      this.applyLayerGains();
    }
  }

  clearLayers(): void {
    for (const id of [...this.layers.keys()]) {
      this.removeLayer(id);
    }
    this.soloId = null;
  }

  /** Mix all audible layers (or full arranged song blocks) into a stereo 16-bit PCM WAV byte array. */
  exportMixWav(repeats = 2, blocks?: readonly ArrangementBlock[]): Uint8Array | null {
    if (this.loopSamples <= 0 || this.layers.size === 0) return null;
    const useBlocks = blocks && blocks.length > 0;
    const totalCycles = useBlocks ? totalArrangementCycles(blocks) : Math.max(1, repeats);
    if (totalCycles <= 0) return null;
    const total = this.loopSamples * totalCycles;
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    const edgeFade = Math.min(Math.round(this.sampleRate * 0.01), Math.floor(this.loopSamples / 8));
    let anyAudible = false;

    for (let cyc = 0; cyc < totalCycles; cyc++) {
      const blk = useBlocks ? resolveArrangementCycle(blocks, cyc)?.block ?? null : null;
      const base = cyc * this.loopSamples;

      for (const ch of this.layers.values()) {
        const trackAudible = this.soloId ? ch.id === this.soloId : !ch.muted;
        const blockAudible = !blk || blk.activeLayerIds.includes(ch.id);
        if (!trackAudible || !blockAudible) continue;
        anyAudible = true;

        const preset = TONE_PRESETS[ch.tone];
        const gain = ch.volume * preset.gainTrim;
        const panAngle = ((ch.pan + 1) * Math.PI) / 4;
        const gL = Math.cos(panAngle) * gain;
        const gR = Math.sin(panAngle) * gain;
        const src = ch.samples;
        const len = Math.min(this.loopSamples, src.length);

        const prevBlk = useBlocks && cyc > 0 ? resolveArrangementCycle(blocks, cyc - 1)?.block ?? null : null;
        const nextBlk = useBlocks && cyc + 1 < totalCycles ? resolveArrangementCycle(blocks, cyc + 1)?.block ?? null : null;
        const fadeIn = useBlocks && prevBlk !== null && !prevBlk.activeLayerIds.includes(ch.id);
        const fadeOut = useBlocks && nextBlk !== null && !nextBlk.activeLayerIds.includes(ch.id);

        for (let i = 0; i < len; i++) {
          let env = 1;
          if (fadeIn && i < edgeFade) env = i / edgeFade;
          else if (fadeOut && i >= len - edgeFade) env = (len - 1 - i) / edgeFade;
          const s = src[i] * env;
          left[base + i] += s * gL;
          right[base + i] += s * gR;
        }
      }
    }

    if (!anyAudible) return null;
    normalizeStereoMix(left, right);
    return encodeWavStereo(left, right, this.sampleRate);
  }

  /** High-fidelity OfflineAudioContext WAV export rendering all active per-track FX, room reverb & Song Blocks. */
  async exportMixWavWithFx(repeats = 2, blocks?: readonly ArrangementBlock[]): Promise<Uint8Array | null> {
    if (this.loopSamples <= 0 || this.layers.size === 0) return null;
    if (typeof OfflineAudioContext === "undefined") {
      return this.exportMixWav(repeats, blocks);
    }
    const useBlocks = blocks && blocks.length > 0;
    const totalCycles = useBlocks ? totalArrangementCycles(blocks) : Math.max(1, repeats);
    if (totalCycles <= 0) return null;

    const sr = this.sampleRate;
    let hasTailFx = false;
    let hasReverb = false;
    for (const ch of this.layers.values()) {
      const trackAudible = this.soloId ? ch.id === this.soloId : !ch.muted;
      if (!trackAudible) continue;
      if (ch.fx.delay > 1 || ch.fx.reverb > 1) hasTailFx = true;
      if (ch.fx.reverb > 1) hasReverb = true;
    }
    // Only add a ring-out tail when a track actually has delay or reverb; dry loops export seamlessly with zero dead silence.
    const tailSamples = hasTailFx ? Math.round(sr * 1.2) : 0;
    const totalSamples = this.loopSamples * totalCycles + tailSamples;
    const loopDur = this.loopSamples / sr;

    try {
      const off = new OfflineAudioContext(2, totalSamples, sr);
      const master = off.createGain();
      let offlineRoomSend: GainNode | null = null;
      if (hasReverb && typeof off.createConvolver === "function") {
        offlineRoomSend = off.createGain();
        offlineRoomSend.gain.value = 1;
        const conv = off.createConvolver();
        conv.normalize = false;
        conv.buffer = roomIrBuffer(off);
        offlineRoomSend.connect(conv);
        conv.connect(master);
      }
      let audibleLayers = 0;
      for (const ch of this.layers.values()) {
        const trackAudible = this.soloId ? ch.id === this.soloId : !ch.muted;
        if (!trackAudible) continue;
        audibleLayers++;

        const buf = off.createBuffer(1, Math.max(1, ch.samples.length), sr);
        buf.getChannelData(0).set(ch.samples);
        const src = off.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.loopStart = 0;
        src.loopEnd = Math.min(loopDur, buf.duration);

        const p = TONE_PRESETS[ch.tone];
        const hpf = off.createBiquadFilter();
        hpf.type = "highpass";
        hpf.frequency.value = p.hpfHz;
        const lowShelf = off.createBiquadFilter();
        lowShelf.type = "lowshelf";
        lowShelf.frequency.value = p.lowShelfHz;
        lowShelf.gain.value = p.lowShelfDb;
        const midPeak = off.createBiquadFilter();
        midPeak.type = "peaking";
        midPeak.frequency.value = p.midHz;
        midPeak.Q.value = p.midQ;
        midPeak.gain.value = p.midDb;
        const highFilter = off.createBiquadFilter();
        highFilter.type = p.highFilterType;
        highFilter.frequency.value = p.highHz;
        if (p.highFilterType === "highshelf") highFilter.gain.value = p.highDb;

        src.connect(hpf);
        hpf.connect(lowShelf);
        lowShelf.connect(midPeak);
        midPeak.connect(highFilter);
        let cur: AudioNode = highFilter;

        // Drive only if > 0
        if (ch.fx.drive > 1) {
          const driveAmt = ch.fx.drive / 100;
          const drivePre = off.createGain();
          drivePre.gain.value = 1 + driveAmt * 2.4;
          const shaper = off.createWaveShaper();
          shaper.curve = makeDriveCurve(ch.fx.drive);
          shaper.oversample = "2x";
          const cab = off.createBiquadFilter();
          cab.type = "lowpass";
          cab.frequency.value = 15000 - driveAmt * 9800;
          const drivePost = off.createGain();
          drivePost.gain.value = 1 / (1 + driveAmt * 0.55);
          cur.connect(drivePre);
          drivePre.connect(shaper);
          shaper.connect(cab);
          cab.connect(drivePost);
          cur = drivePost;
        }

        // Comp only if > 0
        if (ch.fx.comp > 1) {
          const compAmt = ch.fx.comp / 100;
          const comp = off.createDynamicsCompressor();
          comp.threshold.value = -4 - compAmt * 22;
          comp.ratio.value = 1.2 + compAmt * 4.2;
          comp.knee.value = 12;
          comp.attack.value = 0.008;
          comp.release.value = 0.14;
          const compMakeup = off.createGain();
          compMakeup.gain.value = 1 + compAmt * 0.35;
          cur.connect(comp);
          comp.connect(compMakeup);
          cur = compMakeup;
        }

        // Radio / Lo-Fi telephone bandpass only if > 0
        if (ch.fx.lofi > 1) {
          const lf = ch.fx.lofi / 100;
          const hp = off.createBiquadFilter();
          hp.type = "highpass";
          hp.frequency.value = 120 + lf * 340;
          hp.Q.value = 0.9;
          const lp = off.createBiquadFilter();
          lp.type = "lowpass";
          lp.frequency.value = 9500 - lf * 6700;
          lp.Q.value = 1.1;
          cur.connect(hp);
          hp.connect(lp);
          cur = lp;
        }

        const fxSum = off.createGain();
        cur.connect(fxSum);

        // Chorus only if > 0
        if (ch.fx.chorus > 1) {
          const chorusAmt = ch.fx.chorus / 100;
          const cDelay = off.createDelay(0.1);
          cDelay.delayTime.value = 0.017;
          const lfo = off.createOscillator();
          lfo.frequency.value = 0.55;
          const depth = off.createGain();
          depth.gain.value = 0.002 + chorusAmt * 0.0035;
          lfo.connect(depth);
          depth.connect(cDelay.delayTime);
          lfo.start(0);
          const cWet = off.createGain();
          cWet.gain.value = chorusAmt * 0.52;
          cur.connect(cDelay);
          cDelay.connect(cWet);
          cWet.connect(fxSum);
        }

        // Tempo-synced delay only if > 0
        if (ch.fx.delay > 1) {
          const delayAmt = ch.fx.delay / 100;
          const dNode = off.createDelay(2.0);
          dNode.delayTime.value = Math.max(0.05, Math.min(1.8, (60 / this.bpm) * delayDivisionBeats(ch.fx.delayDiv)));
          const dTone = off.createBiquadFilter();
          dTone.type = "lowpass";
          dTone.frequency.value = 2600;
          const dFb = off.createGain();
          dFb.gain.value = 0.18 + delayAmt * 0.36;
          const dWet = off.createGain();
          dWet.gain.value = delayAmt * 0.55;
          cur.connect(dNode);
          dNode.connect(dTone);
          dTone.connect(dFb);
          dFb.connect(dNode);
          dTone.connect(dWet);
          dWet.connect(fxSum);
        }

        const vol = off.createGain();
        vol.gain.value = ch.volume * p.gainTrim;
        const gate = off.createGain();
        if (useBlocks) {
          for (let cyc = 0; cyc < totalCycles; cyc++) {
            const blk = resolveArrangementCycle(blocks, cyc)?.block;
            const on = !blk || blk.activeLayerIds.includes(ch.id);
            const t = cyc * loopDur;
            if (cyc === 0) gate.gain.setValueAtTime(on ? 1 : 0, 0);
            else {
              gate.gain.setValueAtTime(on ? 0 : 1, Math.max(0, t - 0.006));
              gate.gain.linearRampToValueAtTime(on ? 1 : 0, t + 0.006);
            }
          }
        } else {
          gate.gain.value = 1;
        }
        const songEndS = totalCycles * loopDur;
        gate.gain.setValueAtTime(1, Math.max(0, songEndS - 0.012));
        gate.gain.linearRampToValueAtTime(0, songEndS);

        const panner = off.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, ch.pan));

        fxSum.connect(vol);
        vol.connect(gate);
        gate.connect(panner);
        panner.connect(master);
        if (offlineRoomSend && ch.fx.reverb > 1) {
          const revTap = off.createGain();
          revTap.gain.value = (ch.fx.reverb / 100) * 0.9;
          panner.connect(revTap);
          revTap.connect(offlineRoomSend);
        }

        src.start(0);
        src.stop(songEndS + 0.02);
      }

      if (audibleLayers === 0) return null;
      master.gain.value = audibleLayers > 1 ? 1 / Math.sqrt(audibleLayers * 0.78) : 0.96;
      master.connect(off.destination);

      const rendered = await off.startRendering();
      const outL = new Float32Array(rendered.getChannelData(0));
      const outR = new Float32Array(rendered.getChannelData(1));
      normalizeStereoMix(outL, outR);
      return encodeWavStereo(outL, outR, sr);
    } catch {
      return this.exportMixWav(repeats, blocks);
    }
  }

  dispose(): void {
    this.stopTransport();
    this.clearLayers();
    this.detachInputStream();
    try { this.masterGain?.disconnect(); } catch { /* ignore */ }
    this.grooveBus?.dispose();
    this.masterGain = null;
    this.grooveBus = null;
  }

  private applyToneStrip(ch: LayerChannel): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    const p = TONE_PRESETS[ch.tone];

    ch.hpf.type = "highpass";
    ch.hpf.frequency.setTargetAtTime(p.hpfHz, now, 0.015);
    ch.hpf.Q.value = 0.707;

    ch.lowShelf.type = "lowshelf";
    ch.lowShelf.frequency.setTargetAtTime(p.lowShelfHz, now, 0.015);
    ch.lowShelf.gain.setTargetAtTime(p.lowShelfDb, now, 0.015);

    ch.midPeak.type = "peaking";
    ch.midPeak.frequency.setTargetAtTime(p.midHz, now, 0.015);
    ch.midPeak.Q.value = p.midQ;
    ch.midPeak.gain.setTargetAtTime(p.midDb, now, 0.015);

    ch.highFilter.type = p.highFilterType;
    ch.highFilter.frequency.setTargetAtTime(p.highHz, now, 0.015);
    if (p.highFilterType === "highshelf") {
      ch.highFilter.gain.setTargetAtTime(p.highDb, now, 0.015);
    } else {
      ch.highFilter.Q.value = 0.707;
    }

    if (ch.panner) {
      ch.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, ch.pan)), now, 0.015);
    }
  }

  /** Rewire serial/parallel FX chain only when an effect transitions between bypassed (0) and active (>0). */
  private rewireFxGraph(ch: LayerChannel): void {
    try { ch.fxIn.disconnect(); } catch { /* ignore */ }
    try { ch.drivePost?.disconnect(); } catch { /* ignore */ }
    try { ch.compMakeup?.disconnect(); } catch { /* ignore */ }
    try { ch.lofiLp?.disconnect(); } catch { /* ignore */ }

    let serialOut: AudioNode = ch.fxIn;

    if (ch.driveActive && ch.drivePre && ch.drivePost) {
      serialOut.connect(ch.drivePre);
      serialOut = ch.drivePost;
    }
    if (ch.compActive && ch.comp && ch.compMakeup) {
      serialOut.connect(ch.comp);
      serialOut = ch.compMakeup;
    }
    if (ch.lofiActive && ch.lofiHp && ch.lofiLp) {
      serialOut.connect(ch.lofiHp);
      serialOut = ch.lofiLp;
    }

    // Dry path into fxOut
    serialOut.connect(ch.fxOut);

    // Parallel Chorus
    if (ch.chorusActive && ch.chorusDelay) {
      serialOut.connect(ch.chorusDelay);
    }
    // Parallel Delay
    if (ch.delayActive && ch.delayNode) {
      serialOut.connect(ch.delayNode);
    }
  }

  private applyLayerFx(ch: LayerChannel): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    const fx = ch.fx;
    let topologyChanged = false;

    // 1. Lazy Drive stage (true bypass at 0 -> zero WaveShaper oversampling CPU!)
    const wantDrive = fx.drive > 1 && typeof raw.createWaveShaper === "function";
    if (wantDrive && !ch.driveShaper) {
      ch.drivePre = raw.createGain();
      ch.driveShaper = raw.createWaveShaper();
      ch.driveShaper.oversample = "2x";
      ch.driveCab = raw.createBiquadFilter();
      ch.driveCab.type = "lowpass";
      ch.drivePost = raw.createGain();
      ch.drivePre.connect(ch.driveShaper);
      ch.driveShaper.connect(ch.driveCab);
      ch.driveCab.connect(ch.drivePost);
    }
    if (wantDrive !== ch.driveActive) {
      ch.driveActive = wantDrive;
      topologyChanged = true;
    }
    if (ch.driveActive && ch.drivePre && ch.driveShaper && ch.driveCab && ch.drivePost) {
      const driveAmt = Math.max(0, Math.min(1, fx.drive / 100));
      ch.drivePre.gain.setTargetAtTime(1 + driveAmt * 2.4, now, 0.015);
      if (ch.lastDriveVal !== fx.drive) {
        ch.lastDriveVal = fx.drive;
        ch.driveShaper.curve = makeDriveCurve(fx.drive);
      }
      ch.driveCab.frequency.setTargetAtTime(15000 - driveAmt * 9800, now, 0.02);
      ch.drivePost.gain.setTargetAtTime(1 / (1 + driveAmt * 0.55), now, 0.015);
    }

    // 2. Lazy Compression stage (true bypass at 0)
    const wantComp = fx.comp > 1 && typeof raw.createDynamicsCompressor === "function";
    if (wantComp && !ch.comp) {
      ch.comp = raw.createDynamicsCompressor();
      ch.compMakeup = raw.createGain();
      ch.comp.connect(ch.compMakeup);
    }
    if (wantComp !== ch.compActive) {
      ch.compActive = wantComp;
      topologyChanged = true;
    }
    if (ch.compActive && ch.comp && ch.compMakeup) {
      const compAmt = Math.max(0, Math.min(1, fx.comp / 100));
      ch.comp.threshold.setTargetAtTime(-4 - compAmt * 22, now, 0.02);
      ch.comp.ratio.setTargetAtTime(1.2 + compAmt * 4.2, now, 0.02);
      ch.comp.knee.setTargetAtTime(12, now, 0.02);
      ch.comp.attack.setTargetAtTime(0.008, now, 0.02);
      ch.comp.release.setTargetAtTime(0.14, now, 0.02);
      ch.compMakeup.gain.setTargetAtTime(1 + compAmt * 0.35, now, 0.02);
    }

    // 2.5. Lazy Radio / Lo-Fi Bandpass stage (true bypass at 0)
    const wantLofi = fx.lofi > 1;
    if (wantLofi && (!ch.lofiHp || !ch.lofiLp)) {
      ch.lofiHp = raw.createBiquadFilter();
      ch.lofiHp.type = "highpass";
      ch.lofiHp.Q.value = 0.9;
      ch.lofiLp = raw.createBiquadFilter();
      ch.lofiLp.type = "lowpass";
      ch.lofiLp.Q.value = 1.1;
      ch.lofiHp.connect(ch.lofiLp);
    }
    if (wantLofi !== ch.lofiActive) {
      ch.lofiActive = wantLofi;
      topologyChanged = true;
    }
    if (ch.lofiActive && ch.lofiHp && ch.lofiLp) {
      const lf = Math.max(0, Math.min(1, fx.lofi / 100));
      ch.lofiHp.frequency.setTargetAtTime(120 + lf * 340, now, 0.02);
      ch.lofiLp.frequency.setTargetAtTime(9500 - lf * 6700, now, 0.02);
    }

    // 3. Lazy Chorus stage (no oscillator or delay node until chorus > 0!)
    const wantChorus = fx.chorus > 1 && typeof raw.createDelay === "function";
    if (wantChorus && !ch.chorusDelay) {
      ch.chorusDelay = raw.createDelay(0.1);
      ch.chorusDelay.delayTime.value = 0.017;
      ch.chorusWet = raw.createGain();
      ch.chorusWet.gain.value = 0;
      ch.chorusDelay.connect(ch.chorusWet);
      ch.chorusWet.connect(ch.fxOut);
      if (typeof raw.createOscillator === "function") {
        ch.chorusLfo = raw.createOscillator();
        ch.chorusLfo.type = "sine";
        ch.chorusLfo.frequency.value = 0.55;
        ch.chorusDepth = raw.createGain();
        ch.chorusDepth.gain.value = 0.003;
        ch.chorusLfo.connect(ch.chorusDepth);
        ch.chorusDepth.connect(ch.chorusDelay.delayTime);
        ch.chorusLfo.start();
      }
    }
    if (wantChorus !== ch.chorusActive) {
      ch.chorusActive = wantChorus;
      topologyChanged = true;
      if (!wantChorus && ch.chorusWet) ch.chorusWet.gain.setTargetAtTime(0, now, 0.015);
    }
    if (ch.chorusActive && ch.chorusWet) {
      const chorusAmt = Math.max(0, Math.min(1, fx.chorus / 100));
      ch.chorusWet.gain.setTargetAtTime(chorusAmt * 0.52, now, 0.02);
      ch.chorusDepth?.gain.setTargetAtTime(0.002 + chorusAmt * 0.0035, now, 0.02);
    }

    // 4. Lazy Tempo-Synced Tape Delay (no DelayNode until delay > 0!)
    const wantDelay = fx.delay > 1 && typeof raw.createDelay === "function";
    if (wantDelay && !ch.delayNode) {
      ch.delayNode = raw.createDelay(2.0);
      ch.delayTone = raw.createBiquadFilter();
      ch.delayTone.type = "lowpass";
      ch.delayTone.frequency.value = 2600;
      ch.delayFb = raw.createGain();
      ch.delayFb.gain.value = 0;
      ch.delayWet = raw.createGain();
      ch.delayWet.gain.value = 0;
      ch.delayNode.connect(ch.delayTone);
      ch.delayTone.connect(ch.delayFb);
      ch.delayFb.connect(ch.delayNode);
      ch.delayTone.connect(ch.delayWet);
      ch.delayWet.connect(ch.fxOut);
    }
    if (wantDelay !== ch.delayActive) {
      ch.delayActive = wantDelay;
      topologyChanged = true;
      if (!wantDelay) {
        ch.delayFb?.gain.setTargetAtTime(0, now, 0.015);
        ch.delayWet?.gain.setTargetAtTime(0, now, 0.015);
      }
    }
    if (ch.delayActive && ch.delayNode && ch.delayFb && ch.delayWet) {
      const delayAmt = Math.max(0, Math.min(1, fx.delay / 100));
      const delayS = Math.max(0.05, Math.min(1.8, (60 / this.bpm) * delayDivisionBeats(fx.delayDiv)));
      ch.delayNode.delayTime.setTargetAtTime(delayS, now, 0.03);
      ch.delayFb.gain.setTargetAtTime(0.18 + delayAmt * 0.36, now, 0.02);
      ch.delayWet.gain.setTargetAtTime(delayAmt * 0.55, now, 0.02);
    }

    if (topologyChanged) {
      this.rewireFxGraph(ch);
    }

    // 5. Lazy Studio Room Reverb Send (only attach Convolver tap when reverb > 0!)
    const revAmt = Math.max(0, Math.min(1, fx.reverb / 100));
    if (revAmt > 0.01) {
      if (!ch.roomTap) {
        const sendDest = roomSend(raw);
        if (sendDest) {
          const tail: AudioNode = ch.panner ?? ch.arrangeGain;
          ch.roomTap = raw.createGain();
          ch.roomTap.gain.value = 0;
          tail.connect(ch.roomTap);
          ch.roomTap.connect(sendDest);
        }
      }
      ch.roomTap?.gain.setTargetAtTime(revAmt * 0.9, now, 0.02);
    } else if (ch.roomTap) {
      ch.roomTap.gain.setTargetAtTime(0, now, 0.02);
    }
  }

  private applyLayerGains(): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    for (const ch of this.layers.values()) {
      const audible = this.soloId ? ch.id === this.soloId : !ch.muted;
      const target = audible ? ch.volume * TONE_PRESETS[ch.tone].gainTrim : 0;
      ch.volumeGain.gain.setTargetAtTime(target, now, 0.012);
    }
  }

  private applyImmediateArrangementGates(): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    const phase = this.getTransportPhase();
    const blk = this.arrangementMode && this.arrangementBlocks.length > 0
      ? this.blockForCycle(Math.max(0, phase.cycle))
      : null;

    for (const ch of this.layers.values()) {
      const on = !blk || blk.activeLayerIds.includes(ch.id);
      ch.arrangeGain.gain.cancelScheduledValues(now);
      ch.arrangeGain.gain.setTargetAtTime(on ? 1 : 0, now, 0.014);
    }
  }

  private scheduleArrangementForCycle(cycleIndex: number, atS: number): void {
    const raw = this.rawCtx;
    if (!raw || !this.arrangementMode || this.arrangementBlocks.length === 0) return;
    if (cycleIndex === this.scheduledArrangeCycle) return;
    this.scheduledArrangeCycle = cycleIndex;

    const blk = this.blockForCycle(cycleIndex);
    if (!blk) return;
    const t = Math.max(raw.currentTime, atS);
    for (const ch of this.layers.values()) {
      const on = blk.activeLayerIds.includes(ch.id);
      ch.arrangeGain.gain.setTargetAtTime(on ? 1 : 0, t, 0.008);
    }
  }

  private stopLayerSource(ch: LayerChannel): void {
    const old = ch.source;
    const oldGain = ch.sourceGain;
    ch.source = null;
    ch.sourceGain = null;
    if (old) {
      try {
        old.onended = null;
        old.stop();
        old.disconnect();
      } catch {
        /* already stopped */
      }
    }
    if (oldGain) {
      try { oldGain.disconnect(); } catch { /* ignore */ }
    }
  }

  private restartAllLayerSources(startAt: number): void {
    const raw = this.rawCtx;
    if (!raw || this.loopDurationS <= 0) return;
    const now = raw.currentTime;
    for (const ch of this.layers.values()) {
      this.stopLayerSource(ch);
      const src = raw.createBufferSource();
      src.buffer = ch.audioBuffer;
      src.loop = true;
      src.loopStart = 0;
      src.loopEnd = Math.min(this.loopDurationS, ch.audioBuffer.duration);
      src.connect(ch.xfade);
      if (startAt >= now) {
        src.start(startAt, 0);
      } else {
        const phase = ((now - startAt) % this.loopDurationS + this.loopDurationS) % this.loopDurationS;
        src.start(now, phase);
      }
      ch.source = src;
    }
  }

  private hotSwapLayerSource(ch: LayerChannel): void {
    const raw = this.rawCtx;
    if (!raw || this.loopDurationS <= 0) return;
    const now = raw.currentTime;
    const swapAt = Math.max(now + 0.015, this.cycleStartTime);
    const old = ch.source;
    const oldGain = ch.sourceGain;

    const src = raw.createBufferSource();
    src.buffer = ch.audioBuffer;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = Math.min(this.loopDurationS, ch.audioBuffer.duration);

    const fadeIn = raw.createGain();
    fadeIn.gain.setValueAtTime(0.0001, swapAt);
    fadeIn.gain.linearRampToValueAtTime(1, swapAt + 0.012);
    src.connect(fadeIn);
    fadeIn.connect(ch.xfade);

    const elapsed = swapAt - this.cycleStartTime;
    const offset = elapsed <= 0 ? 0 : ((elapsed % this.loopDurationS) + this.loopDurationS) % this.loopDurationS;
    src.start(swapAt, offset);
    ch.source = src;
    ch.sourceGain = fadeIn;

    if (old) {
      try {
        old.stop(swapAt + 0.014);
        old.onended = () => {
          try { old.disconnect(); } catch { /* ignore */ }
          try { oldGain?.disconnect(); } catch { /* ignore */ }
        };
      } catch {
        try { old.disconnect(); } catch { /* ignore */ }
        try { oldGain?.disconnect(); } catch { /* ignore */ }
      }
    }
  }

  private startGrooveScheduler(): void {
    this.stopGrooveScheduler();
    const raw = this.rawCtx;
    if (!raw || !this.grooveBus) return;

    const spb = 60 / this.bpm;
    const stepS = spb / 2;
    const now = raw.currentTime;
    const firstStepTime = this.countInBeats > 0 ? this.countInStartTime : this.cycleStartTime;
    const startIndex = this.countInBeats > 0 ? -this.countInBeats * 2 : 0;

    const elapsedSteps = Math.floor((now - firstStepTime) / stepS);
    this.nextScheduledStep = Math.max(startIndex, startIndex + Math.max(0, elapsedSteps));

    const schedule = () => {
      if (!this.transportPlaying || !this.rawCtx || !this.grooveBus) return;
      const grooveOut = this.grooveBus.node;
      const roomScale = categoryRoomScale("band");
      const grooveRoom = (room: number, pan?: number) => {
        const scaled = room * roomScale;
        return scaled > 1e-4 ? (pan !== undefined ? { pan, room: scaled } : { room: scaled }) : pan !== undefined ? { pan } : undefined;
      };
      const horizon = this.rawCtx.currentTime + 0.22;
      const curSpb = 60 / this.bpm;
      const curStepS = curSpb / 2;

      while (true) {
        const step = this.nextScheduledStep;
        const isOffbeat = Math.abs(step) % 2 === 1;
        const swingOffset = this.grooveStyle === "swing" && isOffbeat && step >= 0 ? curSpb * 0.13 : 0;
        const t = this.cycleStartTime + step * curStepS + swingOffset;
        if (t > horizon) break;
        this.nextScheduledStep++;
        if (t < this.rawCtx.currentTime - 0.04) continue;

        const counting = step < 0;
        const beatNum = Math.floor(step / 2);
        const beatInBar = ((beatNum % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar;

        const countOutEnd = this.countOutEndTimeS;
        const countOutBarStart = countOutEnd !== null ? countOutEnd - this.beatsPerBar * curSpb - 0.03 : null;
        const inCountOutBar =
          !counting &&
          countOutEnd !== null &&
          countOutBarStart !== null &&
          t >= countOutBarStart &&
          t < countOutEnd - 0.03;

        if (!isOffbeat) {
          this.onBeatCallback?.({ index: beatInBar, counting, countOut: inCountOutBar, atS: t });
        }

        let blockAllowsGroove = true;
        if (!counting && this.arrangementMode && this.arrangementBlocks.length > 0 && this.totalBeats > 0) {
          const cyc = Math.floor(beatNum / this.totalBeats);
          if (!isOffbeat && beatNum % this.totalBeats === 0) {
            this.scheduleArrangementForCycle(cyc, t);
          }
          const blk = this.blockForCycle(cyc);
          if (blk && !blk.groove) blockAllowsGroove = false;
        }

        if (counting) {
          if (!isOffbeat) {
            const accent = beatInBar === 0;
            this.shots.play(clickBuffer(accent), grooveOut, t, accent ? 0.72 : 0.48, undefined, 0.03, grooveRoom(0.06));
          }
          continue;
        }

        if (inCountOutBar && !isOffbeat) {
          const accent = beatInBar === 0;
          this.shots.play(clickBuffer(accent), grooveOut, t, accent ? 0.62 : 0.42, undefined, 0.03, grooveRoom(0.06));
        }

        if (this.grooveMuted || this.grooveStyle === "off" || !blockAllowsGroove) continue;
        const g = this.grooveGain;

        if (this.grooveStyle === "click") {
          if (!isOffbeat) {
            const accent = beatInBar === 0;
            this.shots.play(clickBuffer(accent), grooveOut, t, (accent ? 0.65 : 0.4) * g, undefined, 0.03, grooveRoom(0.05));
          }
        } else if (this.grooveStyle === "drums") {
          if (!isOffbeat) {
            if (beatInBar === 0 || (this.beatsPerBar >= 4 && beatInBar === 2)) {
              playDrum(this.shots, "kick", grooveOut, t, (beatInBar === 0 ? 0.78 : 0.54) * g, 0.06, grooveRoom(0.05));
            }
            const backbeat = beatInBar === 1 || beatInBar === 3;
            if (backbeat) {
              playDrum(this.shots, "rim", grooveOut, t, 0.38 * g, 0.05, grooveRoom(0.16, 0.12));
            }
            playDrum(this.shots, backbeat ? "hat" : "hatSoft", grooveOut, t, (backbeat ? 0.44 : 0.28) * g, 0.04, grooveRoom(0.14, -0.16));
          } else {
            playDrum(this.shots, "shaker", grooveOut, t, 0.22 * g, 0.03, grooveRoom(0.14, -0.18));
          }
        } else if (this.grooveStyle === "swing") {
          if (!isOffbeat) {
            playDrum(this.shots, "ride", grooveOut, t, (beatInBar === 0 ? 0.52 : 0.36) * g, 0.08, grooveRoom(0.18, 0.18));
            if (beatInBar === 0) {
              playDrum(this.shots, "kick", grooveOut, t, 0.5 * g, 0.06, grooveRoom(0.05));
            }
            if (beatInBar === 1 || beatInBar === 3) {
              playDrum(this.shots, "hat", grooveOut, t, 0.36 * g, 0.04, grooveRoom(0.12, -0.2));
            }
          } else if (beatInBar === 1 || beatInBar === 3) {
            playDrum(this.shots, "ride", grooveOut, t, 0.26 * g, 0.06, grooveRoom(0.18, 0.18));
          }
        }
      }
    };

    schedule();
    this.grooveTimer = window.setInterval(schedule, 30);
  }

  private stopGrooveScheduler(): void {
    if (this.grooveTimer !== null) {
      window.clearInterval(this.grooveTimer);
      this.grooveTimer = null;
    }
  }
}
