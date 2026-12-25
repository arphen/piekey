import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { inputLag, nativeContext, heardTime } from "../audio/latency";
import { clickBuffer, OneShots } from "../audio/samples";
import { playDrum } from "../audio/voices";
import {
  categoryRoomScale,
  createBus,
  MAKEUP_TRIM,
  directMonitorGain,
  subscribeAudioVolume,
  type ManagedBus,
} from "../audio/volume";
import { resolveArrangementCycle, totalArrangementCycles, type ArrangementBlock } from "./arrangement";
import { encodeWavStereo, normalizeStereoMix } from "./dsp";
import type { ReverbType } from "./fxDsp";
import { ampLatencySamples, measureDriveLatency } from "./fxBlocks";
import { buildLayerFx, buildReverbBus, layerFxKey, layerReverbSend, layerReverbType, type LayerFxGraph } from "./layerFx";
import {
  defaultLayerFx,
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

const WORKLET_NAME = "piekey-looper-capture-v7";
export const WORKLET_CODE = `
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
    this.closed = false;
    this.nextFrame = 0;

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
      } else if (m.cmd === "close") {
        this.closed = true;
      }
    };
  }
  process(inputs) {
    if (this.closed) return false;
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
    // Chrome sometimes gives a block the number of the one before it. Blocks only ever follow on, so count
    // along: a chunk filed one block early would leave a hole, heard as a click, in the take.
    const frame = Math.max(currentFrame, this.nextFrame);
    this.nextFrame = frame + ch0.length;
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
        const evFrame = frame + peakIdx;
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

    if (this.fill === 0) this.startFrame = frame;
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
        this.startFrame = frame + offset;
      }
    }
    return true;
  }
}
try { registerProcessor("${WORKLET_NAME}", PiekeyLooperCapture); } catch (_) {}
`;

const registeredWorklets = new WeakSet<AudioContext>();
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

export interface ExportPartSection {
  layers: readonly LayerPlaybackConfig[];
  loopSamples: number;
  repeats: number;
}

interface LayerChannel {
  id: string;
  samples: Float32Array;
  audioBuffer: AudioBuffer;
  source: AudioBufferSourceNode | null;
  sourceGain: GainNode | null;
  sourceStartS: number;
  sourceFadesIn: boolean;
  /** Set while only the opening of a take is playing (see `queueTakeStart`): when it starts and runs out. */
  opening: { startS: number; endS: number } | null;
  xfade: GainNode;
  hpf: BiquadFilterNode;
  lowShelf: BiquadFilterNode;
  midPeak: BiquadFilterNode;
  highFilter: BiquadFilterNode;
  fxIn: GainNode;
  fxOut: GainNode;
  fxGraph: LayerFxGraph | null;
  fxFade: GainNode | null;
  fxFadeStartS: number;
  volumeGain: GainNode;
  arrangeGain: GainNode;
  panner: StereoPannerNode | null;
  roomTap: GainNode | null;
  reverbTapType: ReverbType | null;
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

/** Crossfade between two versions of a playing track, and the fade when a track stops. */
const SWAP_FADE_S = 0.012;
const GROOVE_DB = -2;
/** Changes to playing audio are booked this far ahead: the audio thread works in bursts of up to ~25 ms. */
const SWAP_LEAD_S = 0.04;

/** A driven track comes out of its effects this many samples late, so its audio has to go in that much early. */
function fxLeadSamples(fx: LayerFx): number {
  return fx.drive > 1 ? ampLatencySamples({ drive: { type: fx.driveType ?? "od", gain: fx.drive, tone: 55 }, cab: "direct" }) : 0;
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
  private countShots = new OneShots(); // count-in clicks, apart so a cancelled count can be silenced
  private reverbs = new Map<ReverbType, { input: GainNode; output: AudioNode }>();

  // Capture graph (runs on nativeCtx so AudioWorklet and MediaStreamSource share the exact hardware clock).
  private captureStream: MediaStream | null = null;
  private captureGen = 0; // bumped by every attach and detach, so an overtaken attach can tell and give up
  private attaching: { stream: MediaStream; done: Promise<boolean> } | null = null;
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private captureNode: AudioNode | null = null;
  private captureWorklet: AudioWorkletNode | null = null;
  private captureSink: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private monitorEnabled = false;
  private unfollowVolume: (() => void) | null = null;

  // Frame-indexed capture ring buffer.
  private chunks: CaptureChunk[] = [];
  private retainFromFrame: number | null = null;
  private holds: { fromFrame: number; untilFrame: number }[] = [];
  private latestFrame = 0;
  private inputPeak = 0;
  private outputDelays: number[] = []; // recent readings, for a steady median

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
  private jamOnly = false;
  private partGrooveAllowed = true;
  private cleanups = new Map<number, () => void>();
  private cycleStartTime = 0; // AudioContext time of Cycle 0 Beat 1
  private countInStartTime = 0;
  private countInBeats = 0;
  /** The count runs on top of drums that were already rolling, instead of replacing them. */
  private countOverGroove = false;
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
    void measureDriveLatency();
    ensureAudio();
    await Tone.start();
    const raw = Tone.getContext().rawContext as AudioContext;
    const native = nativeContext(raw);
    // Not only "suspended": iOS leaves it "interrupted" after a call. While that lasts it refuses, no reason to give up
    if (raw.state !== "running") await raw.resume().catch(() => undefined);
    this.rawCtx = raw;
    this.nativeCtx = native;

    if (!this.masterGain) {
      const g = raw.createGain();
      // One recorded layer plays back as loud as the live rig
      g.gain.value = MAKEUP_TRIM;
      Tone.connect(g, Tone.getDestination());
      this.masterGain = g;
    }
    if (!this.grooveBus) {
      this.grooveBus = createBus("band", GROOVE_DB);
    }
    return raw.sampleRate;
  }

  get sampleRate(): number {
    if (this.rawCtx) return this.rawCtx.sampleRate;
    // Asked before anything has played, when a saved loop is opened: the device decides, not a guess. A loop
    // fitted to the wrong rate plays slow and flat.
    try {
      ensureAudio();
      return Tone.getContext().rawContext.sampleRate || 48000;
    } catch {
      return 48000;
    }
  }

  /** Current integer sample frame on the shared AudioContext clock. */
  get currentFrame(): number {
    const ctx = this.nativeCtx ?? this.rawCtx;
    if (!ctx) return this.latestFrame;
    return Math.round(ctx.currentTime * ctx.sampleRate);
  }

  /** Everything before this frame has reached the capture buffer. */
  get capturedUntil(): number {
    return this.latestFrame;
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
      // One reading depends on where in its buffer the output happens to be; the median does not
      this.outputDelays.push(Math.max(propOutS, validLive) || 0.045);
      if (this.outputDelays.length > 41) this.outputDelays.shift();
      const sorted = [...this.outputDelays].sort((a, b) => a - b);
      outS = sorted[sorted.length >> 1];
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
  attachInputStream(stream: MediaStream | null): Promise<boolean> {
    if (!stream) {
      this.detachInputStream();
      return Promise.resolve(false);
    }
    if (this.captureStream === stream && this.captureNode) return Promise.resolve(true);
    // Opening takes a moment and is asked for from several places. Two captures at once would write
    // alternating slices of two differently delayed recordings into the same take.
    if (this.attaching?.stream === stream) return this.attaching.done;
    const done = this.openCapture(stream);
    const job = { stream, done };
    this.attaching = job;
    void done.catch(() => undefined).then(() => {
      if (this.attaching === job) this.attaching = null;
    });
    return done;
  }

  private async openCapture(stream: MediaStream): Promise<boolean> {
    this.detachInputStream();
    const gen = this.captureGen;
    await this.init();
    const native = this.nativeCtx;
    if (!native || gen !== this.captureGen) return false;

    this.captureStream = stream;
    const src = native.createMediaStreamSource(stream);
    const sink = native.createGain();
    sink.gain.value = 0;
    sink.connect(native.destination);
    this.captureSource = src;
    this.captureSink = sink;

    // Optional live direct monitoring (OFF by default to prevent speaker feedback).
    const mon = native.createGain();
    mon.gain.value = this.monitorEnabled ? directMonitorGain() : 0;
    src.connect(mon);
    mon.connect(native.destination);
    this.monitorGain = mon;
    this.unfollowVolume = subscribeAudioVolume(() => this.applyMonitorLevel());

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
        if (gen !== this.captureGen) return false; // detached or replaced meanwhile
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
    if (gen !== this.captureGen) return false; // also when the worklet failed to load after being replaced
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
    this.captureGen++;
    this.attaching = null;
    this.unfollowVolume?.();
    this.unfollowVolume = null;
    if (this.captureWorklet) {
      this.captureWorklet.port.onmessage = null;
      this.captureWorklet.port.postMessage({ cmd: "close" }); // it would keep running unheard otherwise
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
    this.holds = [];
    this.inputPeak = 0;
    this.fallbackSwitchDetector?.reset();
  }

  setMonitor(enabled: boolean): void {
    this.monitorEnabled = enabled;
    this.applyMonitorLevel();
  }

  private applyMonitorLevel(): void {
    if (this.monitorGain && this.nativeCtx) {
      this.monitorGain.gain.setTargetAtTime(this.monitorEnabled ? directMonitorGain() : 0, this.nativeCtx.currentTime, 0.015);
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
    this.holds = this.holds.filter((h) => h.untilFrame > endFrame);
    const minKeep = Math.min(endFrame - sr * 2, this.retainFromFrame ?? Infinity, ...this.holds.map((h) => h.fromFrame));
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

  /** Keep a finished take's audio for a while longer, whatever is recorded next. */
  holdCapture(fromFrame: number, forS: number): void {
    this.holds.push({ fromFrame, untilFrame: this.latestFrame + Math.round(forS * this.sampleRate) });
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

  /**
   * Tempo of the loop as recorded. Displayed tempos are whole numbers; drums run from this one, or they
   * would creep away from a loop whose real tempo lies between two of them.
   */
  private setLoop(opts: { bpm: number; beatsPerBar: number; totalBeats: number; loopSamples: number }): void {
    const sr = this.sampleRate;
    this.beatsPerBar = opts.beatsPerBar;
    this.totalBeats = opts.totalBeats;
    this.loopSamples = Math.max(1, Math.round(opts.loopSamples));
    this.loopDurationS = this.loopSamples / sr;
    const exact = (opts.totalBeats * 60 * sr) / this.loopSamples;
    // Only a rounding apart: anything further off is not the same loop
    this.bpm = Math.abs(exact - opts.bpm) < 1 ? exact : opts.bpm;
  }

  /** Audio starts on whole samples: in between, the browser interpolates every sample and dulls the sound. */
  private onSample(timeS: number): number {
    return Math.round(timeS * this.sampleRate) / this.sampleRate;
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
    this.setLoop(opts);
    this.countInBeats = opts.countInBeats ?? 0;
    this.countOverGroove = false;
    this.scheduledArrangeCycle = -1;

    const spb = 60 / this.bpm;
    const now = raw.currentTime;
    if (opts.anchorTimeS !== undefined) {
      this.cycleStartTime = this.onSample(opts.anchorTimeS);
      this.countInStartTime = this.cycleStartTime - this.countInBeats * spb;
    } else {
      const lead = 0.08;
      this.cycleStartTime = this.onSample(now + lead + this.countInBeats * spb);
      this.countInStartTime = this.cycleStartTime - this.countInBeats * spb;
    }

    this.transportPlaying = true;
    this.jamOnly = false;
    this.partGrooveAllowed = true;
    for (const ch of this.layers.values()) this.applyLayerFx(ch);
    this.applyImmediateArrangementGates();
    for (const ch of this.layers.values()) this.playLayerSource(ch);
    this.startGrooveScheduler();

    return {
      cycleStartTime: this.cycleStartTime,
      cycleStartFrame: Math.round(this.cycleStartTime * sr),
      countInStartTime: this.countInStartTime,
    };
  }

  isTransportPlaying(): boolean {
    return this.transportPlaying;
  }

  isJamOnly(): boolean {
    return this.transportPlaying && this.jamOnly;
  }

  getCycleStartTime(): number {
    return this.cycleStartTime;
  }

  setPartGrooveAllowed(allowed: boolean): void {
    this.partGrooveAllowed = allowed;
  }

  /** Start an independent drum/groove jam beat with zero recorded loops so the player can noodle freely first. */
  startGrooveJam(opts: { bpm: number; beatsPerBar: number; style?: GrooveStyle; gain?: number }): void {
    const raw = this.rawCtx;
    if (!raw) throw new Error("Audio engine not initialized");
    const sr = raw.sampleRate;
    this.bpm = opts.bpm;
    this.beatsPerBar = opts.beatsPerBar;
    this.totalBeats = opts.beatsPerBar;
    this.loopSamples = Math.max(1, Math.round(opts.beatsPerBar * (60 / this.bpm) * sr));
    this.loopDurationS = this.loopSamples / sr;
    this.countInBeats = 0;
    this.countOverGroove = false;
    this.countOutEndTimeS = null;
    this.scheduledArrangeCycle = -1;
    this.partGrooveAllowed = true;
    if (opts.style !== undefined) this.grooveStyle = opts.style;
    if (this.grooveStyle === "off") this.grooveStyle = "drums";
    if (opts.gain !== undefined) this.grooveGain = Math.max(0, Math.min(1, opts.gain));
    this.grooveMuted = false;

    const startS = raw.currentTime + 0.06;
    this.cycleStartTime = startS;
    this.countInStartTime = startS;
    this.transportPlaying = true;
    this.jamOnly = true;
    this.startGrooveScheduler();
  }

  /** Update tempo & meter smoothly while jamming on drums with 0 recorded tracks. */
  updateJamTempo(bpm: number, beatsPerBar: number): void {
    const raw = this.rawCtx;
    if (!raw || !this.transportPlaying || !this.jamOnly) return;
    const oldSpb = 60 / this.bpm;
    const oldBarDur = Math.max(0.05, oldSpb * this.beatsPerBar);
    const now = raw.currentTime;
    const elapsed = Math.max(0, now - this.cycleStartTime);
    const beatFrac = (elapsed % oldBarDur) / oldBarDur;

    this.bpm = bpm;
    this.beatsPerBar = beatsPerBar;
    this.totalBeats = beatsPerBar;
    this.loopSamples = Math.max(1, Math.round(beatsPerBar * (60 / bpm) * raw.sampleRate));
    this.loopDurationS = this.loopSamples / raw.sampleRate;
    this.cycleStartTime = now - beatFrac * this.loopDurationS;
    this.countInStartTime = this.cycleStartTime;
    this.startGrooveScheduler();
  }

  /** Exact AudioContext time & sample frame of the upcoming Beat 1 bar boundary while drums/loop are rolling. */
  nextBarBoundary(minLeadBeats = 1.0): { timeS: number; frame: number; beatsUntil: number } {
    const raw = this.rawCtx;
    if (!raw) return { timeS: 0, frame: 0, beatsUntil: 0 };
    const spb = 60 / this.bpm;
    const barDur = spb * this.beatsPerBar;
    const elapsedS = raw.currentTime - this.cycleStartTime;
    const elapsedBeats = elapsedS / spb;
    const curBar = Math.floor(elapsedBeats / this.beatsPerBar);
    const beatsLeft = (curBar + 1) * this.beatsPerBar - elapsedBeats;
    const targetBar = beatsLeft >= minLeadBeats ? curBar + 1 : curBar + 2;
    const timeS = this.cycleStartTime + targetBar * barDur;
    const beatsUntil = Math.max(0, (timeS - raw.currentTime) / spb);
    return { timeS, frame: Math.round(timeS * raw.sampleRate), beatsUntil };
  }

  /**
   * Turn a live drum jam into a recorded loop anchored at `cycleStartTime`. The drums keep playing, and the
   * last bar before it is counted on top of them.
   */
  attachToRunningGroove(opts: {
    bpm: number;
    beatsPerBar: number;
    totalBeats: number;
    loopSamples: number;
    cycleStartTime: number;
  }): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const spb = 60 / opts.bpm;
    const stepS = spb / 2;
    const oldStart = this.cycleStartTime;
    const deltaSteps = Math.round((opts.cycleStartTime - oldStart) / stepS);
    this.setLoop(opts);
    this.countInBeats = opts.beatsPerBar;
    this.countOverGroove = true;
    this.countOutEndTimeS = null;
    this.cycleStartTime = this.onSample(opts.cycleStartTime);
    this.countInStartTime = opts.cycleStartTime - opts.beatsPerBar * spb;
    this.transportPlaying = true;
    this.jamOnly = false;
    this.partGrooveAllowed = true;
    this.scheduledArrangeCycle = -1;
    // Shift scheduled step cursor by exact deltaSteps so the rolling drum scheduler keeps every beat phase-locked!
    this.nextScheduledStep -= deltaSteps;
    if (this.grooveTimer === null) {
      this.startGrooveScheduler();
      return;
    }
    // The drums are scheduled a little ahead: count the beats that are already queued but not yet heard.
    for (let step = -this.countInBeats * 2; step < this.nextScheduledStep; step += 2) {
      const t = this.cycleStartTime + step * stepS;
      if (t > raw.currentTime) this.playCountClick(step === -this.countInBeats * 2, t);
    }
  }

  /** Calling off a count over rolling drums: they carry on in time, with nothing being recorded. */
  returnToJam(): boolean {
    const raw = this.rawCtx;
    if (!raw || !this.transportPlaying || !this.countOverGroove || raw.currentTime >= this.cycleStartTime) return false;
    const bars = Math.ceil((this.cycleStartTime - raw.currentTime) / ((60 / this.bpm) * this.beatsPerBar));
    this.cycleStartTime -= bars * this.beatsPerBar * (60 / this.bpm);
    this.nextScheduledStep += bars * this.beatsPerBar * 2;
    this.countInStartTime = this.cycleStartTime;
    this.countInBeats = 0;
    this.countOverGroove = false;
    this.totalBeats = this.beatsPerBar;
    this.loopSamples = Math.max(1, Math.round(this.beatsPerBar * (60 / this.bpm) * raw.sampleRate));
    this.loopDurationS = this.loopSamples / raw.sampleRate;
    this.jamOnly = true;
    this.countShots.stopAll(); // clicks are booked ahead; the drums carry on without them
    return true;
  }

  /**
   * Reverb return for the tracks. It comes back in under the same bus trim as the dry sound, as it does in
   * the live rig and in exports; straight into the master it would get the make-up gain on top, and more with every track.
   */
  private reverbInput(type: ReverbType): GainNode | null {
    const raw = this.rawCtx;
    if (!raw || !this.masterGain || typeof raw.createConvolver !== "function") return null;
    let bus = this.reverbs.get(type);
    if (!bus) {
      bus = buildReverbBus(raw, type);
      bus.output.connect(this.masterGain);
      this.reverbs.set(type, bus);
    }
    return bus.input;
  }

  private playCountClick(accent: boolean, t: number): void {
    if (!this.grooveBus) return;
    const room = 0.06 * categoryRoomScale("band", GROOVE_DB);
    this.countShots.play(clickBuffer(accent), this.grooveBus.node, t, accent ? 0.72 : 0.48, undefined, 0.03, room > 1e-4 ? { room } : undefined);
  }

  /**
   * Sample-accurate live swap to another Song Part right on Beat 1 (`boundaryTimeS`) without stopping drums!
   * Old part audio keeps playing right up to `boundaryTimeS` (10 ms fade-out) while new part audio starts
   * cleanly at `boundaryTimeS` (8 ms fade-in).
   */
  swapToPartAtBoundary(opts: {
    layers: readonly LayerPlaybackConfig[];
    bpm: number;
    beatsPerBar: number;
    totalBeats: number;
    loopSamples: number;
    boundaryTimeS: number;
    grooveAllowed?: boolean;
  }): void {
    const raw = this.rawCtx;
    if (!raw || !this.masterGain) return;
    const now = raw.currentTime;
    const swapAt = Math.max(now + 0.008, opts.boundaryTimeS);
    const stepS = 60 / opts.bpm / 2;
    const deltaSteps = Math.round((opts.boundaryTimeS - this.cycleStartTime) / stepS);

    // Gracefully retire old part channels AT swapAt (never cutting off the tail before Beat 1!).
    const retiring = [...this.layers.values()];
    this.layers.clear();
    this.soloId = null;

    for (const ch of retiring) {
      try {
        ch.xfade.gain.cancelScheduledValues(now);
        ch.xfade.gain.setValueAtTime(1, Math.max(now, swapAt - 0.002));
        ch.xfade.gain.linearRampToValueAtTime(0.0001, swapAt + 0.01);
        ch.source?.stop(swapAt + 0.015);
      } catch {
        /* ignore */
      }
    }
    if (retiring.length > 0) {
      const cleanupDelayMs = Math.max(120, Math.round((swapAt - now) * 1000) + 220);
      this.later(cleanupDelayMs, () => {
        for (const ch of retiring) this.releaseLayerNodes(ch);
      });
    }

    // Re-anchor loop clock to exact Beat 1 while preserving rolling drum phase!
    this.setLoop(opts);
    this.countInBeats = 0;
    this.countOverGroove = false;
    this.countOutEndTimeS = null;
    this.cycleStartTime = this.onSample(opts.boundaryTimeS);
    this.countInStartTime = opts.boundaryTimeS;
    this.transportPlaying = true;
    this.jamOnly = false;
    this.partGrooveAllowed = opts.grooveAllowed ?? true;
    this.scheduledArrangeCycle = -1;
    this.nextScheduledStep -= deltaSteps;

    // Build and schedule all new part channels starting cleanly at `swapAt`!
    for (const cfg of opts.layers) {
      const ch = this.createLayerChannel(cfg);
      if (ch) this.playLayerSource(ch);
    }
    this.applyLayerGains();
    this.applyImmediateArrangementGates();
    if (this.grooveTimer === null) {
      this.startGrooveScheduler();
    }
  }

  /** Replace loaded part layers immediately while transport is stopped. */
  loadPartLayers(
    layers: readonly LayerPlaybackConfig[],
    opts: { bpm: number; beatsPerBar: number; totalBeats: number; loopSamples: number; grooveAllowed?: boolean },
  ): void {
    this.clearLayers();
    this.setLoop(opts);
    this.partGrooveAllowed = opts.grooveAllowed ?? true;
    for (const cfg of layers) {
      this.upsertLayer(cfg);
    }
  }

  /**
   * Update loop length (e.g. after a dynamic cut or multi-cycle overdub) without stopping the groove. Playing
   * tracks carry on; the caller hands over each one's audio for the new length with `upsertLayer`.
   */
  reanchorLoop(opts: {
    bpm: number;
    beatsPerBar: number;
    totalBeats: number;
    loopSamples: number;
    cycleStartTime: number;
  }): void {
    const raw = this.rawCtx;
    if (!raw) return;
    this.setLoop(opts);
    this.countInBeats = 0;
    this.countOverGroove = false;
    this.countOutEndTimeS = null;
    this.cycleStartTime = this.onSample(opts.cycleStartTime);
    this.countInStartTime = opts.cycleStartTime;
    this.transportPlaying = true;
    this.jamOnly = false;
    this.scheduledArrangeCycle = -1;
    for (const ch of this.layers.values()) this.applyLayerFx(ch);
    this.applyImmediateArrangementGates();
    this.startGrooveScheduler();
  }

  stopTransport(): void {
    this.transportPlaying = false;
    this.jamOnly = false;
    this.countOutEndTimeS = null;
    this.scheduledArrangeCycle = -1;
    this.stopGrooveScheduler();
    this.shots.stopAll();
    this.countShots.stopAll();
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
      // Drums still finishing their bar: the count has not begun
      const waiting = this.countOverGroove && heard < this.countInStartTime;
      const sinceCount = Math.max(0, heard - this.countInStartTime);
      const countBeat = Math.min(Math.max(0, this.countInBeats - 1), Math.floor(sinceCount / spb));
      return {
        playing: true,
        countingIn: true,
        countInBeat: waiting ? -1 : countBeat,
        countInBeats: this.countInBeats,
        cycle: -1,
        phase: 0,
        beatInLoop: 0,
        beatInBar: waiting
          ? ((Math.floor((heard - this.countInStartTime) / spb) % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar
          : countBeat % this.beatsPerBar,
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

  private createLayerChannel(config: LayerPlaybackConfig): LayerChannel | null {
    const raw = this.rawCtx;
    if (!raw || !this.masterGain) return null;
    const sr = raw.sampleRate;
    const audioBuffer = raw.createBuffer(1, Math.max(1, config.samples.length), sr);
    audioBuffer.getChannelData(0).set(config.samples);
    const fx = config.fx ?? defaultLayerFx(config.tone);

    // Minimal zero-overhead clean path by default:
    // xfade -> hpf -> lowShelf -> midPeak -> highFilter -> fxIn -> [layerFx] -> fxOut -> volumeGain -> arrangeGain -> panner -> masterGain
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
    fxOut.connect(volumeGain);
    volumeGain.connect(arrangeGain);
    volumeGain.gain.value = config.muted ? 0 : config.volume * TONE_PRESETS[config.tone].gainTrim;
    const tail: AudioNode = panner ? (arrangeGain.connect(panner), panner) : arrangeGain;
    tail.connect(this.masterGain);

    const channel: LayerChannel = {
      id: config.id,
      samples: config.samples,
      audioBuffer,
      source: null,
      sourceGain: null,
      sourceStartS: 0,
      sourceFadesIn: false,
      opening: null,
      xfade,
      hpf,
      lowShelf,
      midPeak,
      highFilter,
      fxIn,
      fxOut,
      fxGraph: null,
      fxFade: null,
      fxFadeStartS: -1,
      volumeGain,
      arrangeGain,
      panner,
      roomTap: null,
      reverbTapType: null,
      volume: config.volume,
      pan: config.pan,
      tone: config.tone,
      muted: config.muted,
      fx: { ...fx },
    };
    this.applyToneStrip(channel);
    this.applyLayerFx(channel);
    this.layers.set(config.id, channel);

    return channel;
  }

  /** Add or hot-swap a layer's audio buffer, locked sample-accurately to the loop clock. */
  upsertLayer(config: LayerPlaybackConfig): void {
    const raw = this.rawCtx;
    if (!raw || !this.masterGain) return;
    const sr = raw.sampleRate;
    const fx = config.fx ?? defaultLayerFx(config.tone);

    const existing = this.layers.get(config.id);
    if (existing) {
      const audioBuffer = raw.createBuffer(1, Math.max(1, config.samples.length), sr);
      audioBuffer.getChannelData(0).set(config.samples);
      existing.samples = config.samples;
      existing.audioBuffer = audioBuffer;
      existing.volume = config.volume;
      existing.pan = config.pan;
      existing.tone = config.tone;
      existing.muted = config.muted;
      existing.fx = { ...fx };
      existing.opening = null;
      this.applyToneStrip(existing);
      this.applyLayerFx(existing);
      this.applyLayerGains();
      this.applyImmediateArrangementGates();
      if (this.transportPlaying && !this.jamOnly) {
        this.playLayerSource(existing);
      }
      return;
    }

    const channel = this.createLayerChannel(config);
    this.applyLayerGains();
    this.applyImmediateArrangementGates();
    if (channel && this.transportPlaying && !this.jamOnly) {
      this.playLayerSource(channel);
    }
  }

  /**
   * Book the opening of a take that is still being recorded, so the loop comes round on Beat 1. The end of
   * the take arrives only after the round trip through the hardware, too late for its own first beat; the
   * opening was recorded long before. `upsertLayer` with the same id fades over to the finished take.
   */
  queueTakeStart(config: LayerPlaybackConfig, startFrame: number): boolean {
    const raw = this.rawCtx;
    if (!raw || !this.transportPlaying || config.samples.length === 0 || this.layers.has(config.id)) return false;
    const startS = (startFrame - fxLeadSamples(config.fx ?? defaultLayerFx(config.tone))) / raw.sampleRate;
    if (startS < raw.currentTime + 0.012) return false;
    const ch = this.createLayerChannel(config);
    if (!ch) return false;
    // Building the track takes a moment too: give up rather than come in late
    if (startS < raw.currentTime + 0.004) {
      this.removeLayer(config.id);
      return false;
    }
    const src = raw.createBufferSource();
    src.buffer = ch.audioBuffer;
    const gain = raw.createGain();
    src.connect(gain);
    gain.connect(ch.xfade);
    src.start(startS);
    ch.source = src;
    ch.sourceGain = gain;
    ch.sourceStartS = startS;
    ch.sourceFadesIn = false;
    ch.opening = { startS, endS: startS + config.samples.length / raw.sampleRate };
    this.applyLayerGains(); // another track may be on solo
    this.applyImmediateArrangementGates();
    return true;
  }

  /** Seconds of a take's opening left to play, or null when the track is not playing just its opening. */
  openingLeftS(id: string): number | null {
    const opening = this.layers.get(id)?.opening;
    return opening && this.rawCtx ? opening.endS - this.rawCtx.currentTime : null;
  }

  hasLayer(id: string): boolean {
    return this.layers.has(id);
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
    const lead = fxLeadSamples(ch.fx);
    if (patch.fx) ch.fx = { ...ch.fx, ...patch.fx };
    this.applyToneStrip(ch);
    this.applyLayerFx(ch);
    this.applyLayerGains();
    // Drive went on or off while playing: back in step with the others
    if (fxLeadSamples(ch.fx) !== lead && ch.source && !ch.opening) this.playLayerSource(ch);
  }

  setSolo(id: string | null): void {
    this.soloId = id;
    this.applyLayerGains();
  }

  private disconnectLayerChannel(ch: LayerChannel): void {
    this.stopLayerSource(ch);
    // Let the short fade finish before the wires are pulled
    this.later(90, () => this.releaseLayerNodes(ch));
  }

  private later(ms: number, run: () => void): void {
    const timer = window.setTimeout(() => {
      this.cleanups.delete(timer);
      run();
    }, ms);
    this.cleanups.set(timer, run);
  }

  private releaseLayerNodes(ch: LayerChannel): void {
    ch.fxGraph?.dispose();
    for (const node of [
      ch.xfade,
      ch.hpf,
      ch.lowShelf,
      ch.midPeak,
      ch.highFilter,
      ch.fxIn,
      ch.fxOut,
      ch.fxFade,
      ch.volumeGain,
      ch.arrangeGain,
      ch.panner,
      ch.roomTap,
    ]) {
      try { node?.disconnect(); } catch { /* ignore */ }
    }
    try { ch.source?.disconnect(); } catch { /* ignore */ }
    try { ch.sourceGain?.disconnect(); } catch { /* ignore */ }
  }

  removeLayer(id: string): void {
    const ch = this.layers.get(id);
    if (!ch) return;
    this.disconnectLayerChannel(ch);
    this.layers.delete(id);
    if (this.soloId === id) {
      this.soloId = null;
    }
    this.applyLayerGains();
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

  /** One track rendered as it plays live (tone strip, effects, level, pan, reverb), for `[fromS, toS)`. */
  private renderTrackOffline(
    off: OfflineAudioContext,
    layer: { samples: Float32Array; volume: number; pan: number; tone: LayerTone; fx: LayerFx },
    loopDurS: number,
    fromS: number,
    toS: number,
    master: AudioNode,
    reverbBus: (type: ReverbType) => AudioNode,
    shapeGate: (gate: AudioParam) => void,
  ): void {
    const buf = off.createBuffer(1, Math.max(1, layer.samples.length), off.sampleRate);
    buf.getChannelData(0).set(layer.samples);
    const src = off.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = Math.min(loopDurS, buf.duration);

    const p = TONE_PRESETS[layer.tone];
    const hpf = off.createBiquadFilter();
    hpf.type = "highpass";
    hpf.frequency.value = p.hpfHz;
    hpf.Q.value = 0.707;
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
    else highFilter.Q.value = 0.707;

    // The gate sits before the effects, so echoes ring on past the end of a section
    const gate = off.createGain();
    shapeGate(gate.gain);
    const fx = buildLayerFx(off, layer.fx, layer.tone, this.bpm, fromS);
    const vol = off.createGain();
    vol.gain.value = layer.volume * p.gainTrim;
    const panner = off.createStereoPanner();
    // As playback's panner, which always works in stereo: by itself this one takes 3 dB off a mono track
    panner.channelCount = 2;
    panner.channelCountMode = "explicit";
    panner.pan.value = Math.max(-1, Math.min(1, layer.pan));

    src.connect(hpf);
    hpf.connect(lowShelf);
    lowShelf.connect(midPeak);
    midPeak.connect(highFilter);
    highFilter.connect(gate);
    gate.connect(fx.input);
    fx.output.connect(vol);
    vol.connect(panner);
    panner.connect(master);
    const send = layerReverbSend(layer.fx);
    if (send > 0) {
      const tap = off.createGain();
      tap.gain.value = send;
      panner.connect(tap);
      tap.connect(reverbBus(layerReverbType(layer.fx, layer.tone)));
    }
    src.start(fromS);
    src.stop(toS + 0.02);
  }

  /** Reverb buses created on first use and shared by every exported track. */
  private offlineReverbs(off: OfflineAudioContext, master: AudioNode): (type: ReverbType) => AudioNode {
    const buses = new Map<ReverbType, AudioNode>();
    return (type) => {
      let bus = buses.get(type);
      if (!bus) {
        const built = buildReverbBus(off, type);
        built.output.connect(master);
        bus = built.input;
        buses.set(type, bus);
      }
      return bus;
    };
  }

  /** Seconds of ring-out to add after the last bar: none for dry loops, so they still loop seamlessly. */
  private exportTailS(layers: readonly { fx: LayerFx; tone: LayerTone }[]): number {
    let tail = 0;
    for (const { fx, tone } of layers) {
      if (fx.delay > 1) tail = Math.max(tail, 3);
      if (layerReverbSend(fx) > 0) tail = Math.max(tail, layerReverbType(fx, tone) === "hall" ? 3.7 : 2.4); // as long as they ring (fxDsp.ts)
    }
    return tail;
  }

  /** Whatever still rings when the file ends goes out over the last stretch of the tail instead of being cut off. */
  private fadeOut(channels: readonly Float32Array[], tailS: number): void {
    const n = Math.round(this.sampleRate * Math.min(0.6, tailS / 3));
    for (const ch of channels) for (let i = 0; i < n; i++) ch[ch.length - n + i] *= 0.5 * (1 + Math.cos((Math.PI * (i + 1)) / n));
  }

  /** WAV export with every per-track effect, reverb and Song Blocks. */
  async exportMixWavWithFx(repeats = 2, blocks?: readonly ArrangementBlock[]): Promise<Uint8Array | null> {
    if (this.loopSamples <= 0 || this.layers.size === 0) return null;
    if (typeof OfflineAudioContext === "undefined") {
      return this.exportMixWav(repeats, blocks);
    }
    const useBlocks = blocks && blocks.length > 0;
    const totalCycles = useBlocks ? totalArrangementCycles(blocks) : Math.max(1, repeats);
    if (totalCycles <= 0) return null;
    const audible = [...this.layers.values()].filter((ch) => (this.soloId ? ch.id === this.soloId : !ch.muted));
    if (audible.length === 0) return null;

    const sr = this.sampleRate;
    const loopDur = this.loopSamples / sr;
    // Room before Beat 1 for driven tracks to start early in; cut off again below
    const pre = Math.max(0, ...audible.map((ch) => fxLeadSamples(ch.fx)));
    try {
      const off = new OfflineAudioContext(2, pre + this.loopSamples * totalCycles + Math.round(sr * this.exportTailS(audible)), sr);
      const master = off.createGain();
      const reverb = this.offlineReverbs(off, master);
      for (const ch of audible) {
        const startS = (pre - fxLeadSamples(ch.fx)) / sr;
        const songEndS = startS + totalCycles * loopDur;
        this.renderTrackOffline(off, ch, loopDur, startS, songEndS, master, reverb, (gate) => {
          if (useBlocks) {
            for (let cyc = 0; cyc < totalCycles; cyc++) {
              const isOn = (c: number) => {
                const blk = resolveArrangementCycle(blocks, c)?.block;
                return !blk || blk.activeLayerIds.includes(ch.id) ? 1 : 0;
              };
              const t = startS + cyc * loopDur;
              if (cyc === 0) gate.setValueAtTime(isOn(0), 0);
              else if (isOn(cyc) !== isOn(cyc - 1)) {
                gate.setValueAtTime(isOn(cyc - 1), Math.max(0, t - 0.006));
                gate.linearRampToValueAtTime(isOn(cyc), t + 0.006);
              }
            }
            const last = resolveArrangementCycle(blocks, totalCycles - 1)?.block;
            if (last && !last.activeLayerIds.includes(ch.id)) return;
          }
          gate.setValueAtTime(1, Math.max(0, songEndS - 0.012));
          gate.linearRampToValueAtTime(0, songEndS);
        });
      }
      master.gain.value = audible.length > 1 ? 1 / Math.sqrt(audible.length * 0.78) : 0.96;
      master.connect(off.destination);

      const rendered = await off.startRendering();
      const outL = rendered.getChannelData(0).slice(pre);
      const outR = rendered.getChannelData(1).slice(pre);
      this.fadeOut([outL, outR], this.exportTailS(audible));
      normalizeStereoMix(outL, outR);
      return encodeWavStereo(outL, outR, sr);
    } catch {
      return this.exportMixWav(repeats, blocks);
    }
  }

  /** Direct PCM fallback for chaining multiple Song Parts of different bar lengths into one stereo WAV. */
  exportPartsWavPcm(sections: readonly ExportPartSection[]): Uint8Array | null {
    const valid = sections.filter((s) => s.loopSamples > 0 && s.repeats > 0 && s.layers.some((l) => !l.muted));
    if (valid.length === 0) return null;
    const total = valid.reduce((sum, s) => sum + s.loopSamples * s.repeats, 0);
    if (total <= 0) return null;
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    const fadeLen = Math.round(this.sampleRate * 0.008);
    let cursor = 0;

    for (const sec of valid) {
      const secTotal = sec.loopSamples * sec.repeats;
      for (const layer of sec.layers) {
        if (layer.muted) continue;
        const preset = TONE_PRESETS[layer.tone];
        const gain = layer.volume * preset.gainTrim;
        const panAngle = ((layer.pan + 1) * Math.PI) / 4;
        const gL = Math.cos(panAngle) * gain;
        const gR = Math.sin(panAngle) * gain;
        const len = Math.min(sec.loopSamples, layer.samples.length);
        for (let r = 0; r < sec.repeats; r++) {
          const base = cursor + r * sec.loopSamples;
          const isFirst = r === 0;
          const isLast = r === sec.repeats - 1;
          for (let i = 0; i < len; i++) {
            let env = 1;
            if (isFirst && i < fadeLen) env = i / Math.max(1, fadeLen);
            else if (isLast && i >= len - fadeLen) env = (len - 1 - i) / Math.max(1, fadeLen);
            const s = layer.samples[i] * env;
            left[base + i] += s * gL;
            right[base + i] += s * gR;
          }
        }
      }
      cursor += secTotal;
    }

    normalizeStereoMix(left, right);
    return encodeWavStereo(left, right, this.sampleRate);
  }

  /**
   * High-fidelity multi-section Song Parts WAV export (e.g. Part A Verse -> Part B Chorus -> Part C Bridge)
   * supporting different chords, layers, FX chains, and bar lengths per section with continuous stereo reverb tails.
   */
  async exportPartsWavWithFx(sections: readonly ExportPartSection[]): Promise<Uint8Array | null> {
    const valid = sections.filter((s) => s.loopSamples > 0 && s.repeats > 0 && s.layers.some((l) => !l.muted));
    if (valid.length === 0) return null;
    if (typeof OfflineAudioContext === "undefined") {
      return this.exportPartsWavPcm(valid);
    }

    const sr = this.sampleRate;
    const tracks = valid.map((sec) => sec.layers.filter((l) => !l.muted).map((l) => ({ ...l, fx: l.fx ?? defaultLayerFx(l.tone) })));
    const bodySamples = valid.reduce((sum, sec) => sum + sec.loopSamples * sec.repeats, 0);
    const busiest = Math.max(...tracks.map((t) => t.length));
    // Room before the first bar for driven tracks to start early in; cut off again below
    const pre = Math.max(0, ...tracks.flat().map((t) => fxLeadSamples(t.fx)));

    try {
      const off = new OfflineAudioContext(2, pre + bodySamples + Math.round(sr * this.exportTailS(tracks.flat())), sr);
      const master = off.createGain();
      const reverb = this.offlineReverbs(off, master);
      let fromS = 0;
      valid.forEach((sec, i) => {
        const loopDur = sec.loopSamples / sr;
        const lengthS = loopDur * sec.repeats;
        for (const layer of tracks[i]) {
          const start = fromS + (pre - fxLeadSamples(layer.fx)) / sr;
          const end = start + lengthS;
          this.renderTrackOffline(off, layer, loopDur, start, end, master, reverb, (gate) => {
            gate.setValueAtTime(0, start);
            gate.linearRampToValueAtTime(1, start + 0.008);
            gate.setValueAtTime(1, Math.max(start + 0.01, end - 0.01));
            gate.linearRampToValueAtTime(0, end);
          });
        }
        fromS += lengthS;
      });
      master.gain.value = busiest > 1 ? 1 / Math.sqrt(busiest * 0.78) : 0.96;
      master.connect(off.destination);

      const rendered = await off.startRendering();
      const outL = rendered.getChannelData(0).slice(pre);
      const outR = rendered.getChannelData(1).slice(pre);
      this.fadeOut([outL, outR], this.exportTailS(tracks.flat()));
      normalizeStereoMix(outL, outR);
      return encodeWavStereo(outL, outR, sr);
    } catch {
      return this.exportPartsWavPcm(valid);
    }
  }

  dispose(): void {
    this.stopTransport();
    this.clearLayers();
    for (const [timer, run] of this.cleanups) {
      window.clearTimeout(timer);
      run();
    }
    this.cleanups.clear();
    this.detachInputStream();
    try { this.masterGain?.disconnect(); } catch { /* ignore */ }
    for (const bus of this.reverbs.values()) {
      try { bus.output.disconnect(); } catch { /* ignore */ }
    }
    this.reverbs.clear();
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

  /** Move the track's effects to their settings; rewire, with a short crossfade, only when one goes on or off. */
  private applyLayerFx(ch: LayerChannel): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    if (ch.fxGraph && ch.fxGraph.key === layerFxKey(ch.fx, ch.tone)) {
      ch.fxGraph.update(ch.fx, this.bpm);
    } else {
      const old = ch.fxGraph;
      const oldFade = ch.fxFade;
      const next = buildLayerFx(raw, ch.fx, ch.tone, this.bpm, now);
      const fade = raw.createGain();
      ch.fxIn.connect(next.input);
      next.output.connect(fade);
      fade.connect(ch.fxOut);
      ch.fxGraph = next;
      ch.fxFade = fade;
      if (old && oldFade) {
        fade.gain.setValueAtTime(0, now);
        fade.gain.linearRampToValueAtTime(1, now + 0.02);
        // The old graph may itself still be fading in: go on from where it is
        oldFade.gain.cancelScheduledValues(now);
        oldFade.gain.setValueAtTime(Math.max(0, Math.min(1, (now - ch.fxFadeStartS) / 0.02)), now);
        oldFade.gain.linearRampToValueAtTime(0, now + 0.02);
        this.later(80, () => {
          try { ch.fxIn.disconnect(old.input); } catch { /* ignore */ }
          old.dispose();
          oldFade.disconnect();
        });
      }
      ch.fxFadeStartS = old ? now : -1;
    }

    const send = layerReverbSend(ch.fx);
    const type = layerReverbType(ch.fx, ch.tone);
    if (send > 0 && (!ch.roomTap || ch.reverbTapType !== type)) {
      const bus = this.reverbInput(type);
      const from = ch.panner ?? ch.arrangeGain;
      const old = ch.roomTap;
      if (old) {
        // The other room fades in as this one fades out
        old.gain.cancelScheduledValues(now);
        old.gain.setTargetAtTime(0, now, 0.02);
        ch.roomTap = null;
        this.later(140, () => {
          try { from.disconnect(old); } catch { /* ignore */ }
          old.disconnect();
        });
      }
      if (bus) {
        ch.roomTap = raw.createGain();
        ch.roomTap.gain.value = 0;
        (ch.panner ?? ch.arrangeGain).connect(ch.roomTap);
        ch.roomTap.connect(bus);
        ch.reverbTapType = type;
      }
    }
    ch.roomTap?.gain.setTargetAtTime(send, now, 0.02);
  }

  private applyLayerGains(): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    let audibleCount = 0;
    for (const ch of this.layers.values()) {
      const audible = this.soloId ? ch.id === this.soloId : !ch.muted;
      const waiting = ch.opening !== null && ch.opening.startS > now;
      if (audible && !waiting) audibleCount++;
      const target = audible ? ch.volume * TONE_PRESETS[ch.tone].gainTrim : 0;
      ch.volumeGain.gain.setTargetAtTime(target, now, 0.012);
    }
    if (this.masterGain) {
      // One track plays at its recorded level; more of them come down gently instead of leaning on the limiter
      const busTrim = MAKEUP_TRIM / Math.sqrt(1 + Math.max(0, audibleCount - 1) * 0.35);
      this.masterGain.gain.setTargetAtTime(busTrim, now, 0.02);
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

  /** Fade a track's current audio out from `atS` and let it go. */
  private retireSource(ch: LayerChannel, atS: number): void {
    const { source, sourceGain, sourceStartS, sourceFadesIn } = ch;
    ch.source = null;
    ch.sourceGain = null;
    if (!source) return;
    const letGo = () => {
      try { source.disconnect(); } catch { /* ignore */ }
      try { sourceGain?.disconnect(); } catch { /* ignore */ }
    };
    try {
      if (sourceStartS >= atS) {
        // Replaced before it was ever heard
        source.stop();
        letGo();
        return;
      }
      const risen = sourceFadesIn ? Math.min(1, (atS - sourceStartS) / SWAP_FADE_S) : 1;
      if (sourceGain && risen < 1) {
        // Still fading in: up to where it gets by then, not a jump to full
        sourceGain.gain.cancelScheduledValues(atS);
        sourceGain.gain.linearRampToValueAtTime(risen, atS);
      } else sourceGain?.gain.setValueAtTime(1, atS);
      sourceGain?.gain.linearRampToValueAtTime(0, atS + SWAP_FADE_S);
      source.onended = letGo;
      source.stop(atS + SWAP_FADE_S + 0.004);
    } catch {
      letGo();
    }
  }

  private stopLayerSource(ch: LayerChannel): void {
    ch.opening = null;
    if (this.rawCtx) this.retireSource(ch, this.rawCtx.currentTime + 0.003);
  }

  /** Play a track's audio in step with the loop clock, crossfading from whatever it was playing. */
  private playLayerSource(ch: LayerChannel): void {
    const raw = this.rawCtx;
    if (!raw || this.loopSamples <= 0) return;
    const sr = raw.sampleRate;
    const cycleFrame = Math.round(this.cycleStartTime * sr) - fxLeadSamples(ch.fx);
    const soonest = Math.ceil((raw.currentTime + SWAP_LEAD_S) * sr);
    // Starting from silence on Beat 1 may cut it closer than a swap: a late start is moved into the loop below
    const frame = Math.max(cycleFrame, cycleFrame >= Math.ceil((raw.currentTime + 0.006) * sr) ? cycleFrame : soonest);
    const atS = frame / sr;
    const length = Math.min(this.loopSamples, ch.audioBuffer.length);

    const src = raw.createBufferSource();
    src.buffer = ch.audioBuffer;
    src.loop = true;
    src.loopStart = 0;
    src.loopEnd = length / sr;
    const gain = raw.createGain();
    if (frame > cycleFrame) {
      gain.gain.setValueAtTime(0, atS);
      gain.gain.linearRampToValueAtTime(1, atS + SWAP_FADE_S);
    }
    src.connect(gain);
    gain.connect(ch.xfade);
    src.start(atS, ((frame - cycleFrame) % length) / sr);

    this.retireSource(ch, atS);
    ch.source = src;
    ch.sourceGain = gain;
    ch.sourceStartS = atS;
    ch.sourceFadesIn = frame > cycleFrame;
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
    // Restarted on a new grid while playing: hits already booked for it must not sound as well, and the one just
    // heard is not played again
    this.shots.cancelFrom(firstStepTime - 0.05);
    const heardS = this.shots.lastStart();

    const schedule = () => {
      if (!this.transportPlaying || !this.rawCtx || !this.grooveBus) return;
      const grooveOut = this.grooveBus.node;
      const roomScale = categoryRoomScale("band", GROOVE_DB);
      const grooveRoom = (room: number, pan?: number) => {
        const scaled = room * roomScale;
        return scaled > 1e-4 ? (pan !== undefined ? { pan, room: scaled } : { room: scaled }) : pan !== undefined ? { pan } : undefined;
      };
      const horizon = this.rawCtx.currentTime + 0.32; // outlasts the page being busy for a moment
      const curSpb = 60 / this.bpm;
      const curStepS = curSpb / 2;

      while (true) {
        const step = this.nextScheduledStep;
        const isOffbeat = Math.abs(step) % 2 === 1;
        const swingOffset = this.grooveStyle === "swing" && isOffbeat && (step >= 0 || this.countOverGroove) ? curSpb * 0.13 : 0;
        const t = this.cycleStartTime + step * curStepS + swingOffset;
        if (t > horizon) break;
        this.nextScheduledStep++;
        if (t < this.rawCtx.currentTime - 0.04 || Math.abs(t - heardS) < 0.06) continue;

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
          if (!isOffbeat && step >= -this.countInBeats * 2) this.playCountClick(beatInBar === 0, t);
          if (!this.countOverGroove) continue;
        }

        if (inCountOutBar && !isOffbeat) {
          const accent = beatInBar === 0;
          this.shots.play(clickBuffer(accent), grooveOut, t, accent ? 0.62 : 0.42, undefined, 0.03, grooveRoom(0.06));
        }

        if (this.grooveMuted || this.grooveStyle === "off" || !blockAllowsGroove || !this.partGrooveAllowed) continue;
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
