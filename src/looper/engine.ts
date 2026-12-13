import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { inputLag, nativeContext, heardTime } from "../audio/latency";
import { roomSend } from "../audio/room";
import { clickBuffer, OneShots } from "../audio/samples";
import { playDrum } from "../audio/voices";
import { categoryRoomScale, createBus, type ManagedBus } from "../audio/volume";
import { resolveArrangementCycle, totalArrangementCycles, type ArrangementBlock } from "./arrangement";
import { encodeWavStereo } from "./dsp";
import {
  defaultLayerFx,
  delayDivisionBeats,
  TONE_PRESETS,
  type GrooveStyle,
  type LayerFx,
  type LayerTone,
} from "./presets";
import {
  createSwitchDetector,
  type SwitchDetector,
  type SwitchFlipEvent,
  type SwitchSensitivity,
} from "./switchDetector";

// Sample-accurate multi-track guitar looper audio engine on Piekey's shared AudioContext.
// Capture runs on the audio thread (AudioWorklet with ScriptProcessor fallback) using the
// exact same sample clock as playback, eliminating MediaRecorder codec lag and drift.

const WORKLET_NAME = "piekey-looper-capture";
const WORKLET_CODE = `
class PiekeyLooperCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.avg0 = 0;
    this.avg1 = 0;
    this.pick = 0;
    this.buf = new Float32Array(512);
    this.fill = 0;
    this.startFrame = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 && input[1] && input[1].length === ch0.length ? input[1] : null;
    if (ch1) {
      let s0 = 0, s1 = 0;
      for (let i = 0; i < ch0.length; i++) { s0 += ch0[i] * ch0[i]; s1 += ch1[i] * ch1[i]; }
      this.avg0 = this.avg0 * 0.92 + Math.sqrt(s0 / ch0.length) * 0.08;
      this.avg1 = this.avg1 * 0.92 + Math.sqrt(s1 / ch0.length) * 0.08;
      if (this.avg1 > this.avg0 * 1.65) this.pick = 1;
      else if (this.avg0 > this.avg1 * 1.65) this.pick = 0;
    } else {
      this.pick = 0;
    }
    const src = this.pick === 1 && ch1 ? ch1 : ch0;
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
        this.port.postMessage({ startFrame: this.startFrame, data: out }, [out.buffer]);
        this.buf = new Float32Array(512);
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

function makeDriveCurve(drivePct: number): Float32Array<ArrayBuffer> {
  const n = 513;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const amt = Math.max(0, Math.min(1, drivePct / 100));
  if (amt < 0.01) {
    for (let i = 0; i < n; i++) curve[i] = (i * 2) / (n - 1) - 1;
    return curve;
  }
  // Warm asymmetric tube-style soft saturation.
  const k = 1 + amt * 11;
  const asym = amt * 0.12;
  const norm = Math.tanh(k + asym);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = (Math.tanh(k * x + asym) - Math.tanh(asym)) / Math.max(0.25, norm);
  }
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
  xfade: GainNode;
  hpf: BiquadFilterNode;
  lowShelf: BiquadFilterNode;
  midPeak: BiquadFilterNode;
  highFilter: BiquadFilterNode;
  // Per-track FX chain
  drivePre: GainNode;
  driveShaper: WaveShaperNode | null;
  driveCab: BiquadFilterNode;
  drivePost: GainNode;
  comp: DynamicsCompressorNode | null;
  compMakeup: GainNode;
  chorusDelay: DelayNode | null;
  chorusLfo: OscillatorNode | null;
  chorusDepth: GainNode | null;
  chorusWet: GainNode | null;
  delayNode: DelayNode | null;
  delayTone: BiquadFilterNode | null;
  delayFb: GainNode | null;
  delayWet: GainNode | null;
  fxSum: GainNode;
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
  private captureSink: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private monitorEnabled = false;

  // Frame-indexed capture ring buffer.
  private chunks: CaptureChunk[] = [];
  private retainFromFrame: number | null = null;
  private latestFrame = 0;
  private inputPeak = 0;

  // Pickup-switch impulse detector + history for automatic de-clicking.
  private switchDetector: SwitchDetector | null = null;
  private switchSensitivity: SwitchSensitivity = "balanced";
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

    if (!this.switchDetector) {
      this.switchDetector = createSwitchDetector(native.sampleRate || raw.sampleRate, this.switchSensitivity);
    }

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
   * Automatic round-trip latency estimate in milliseconds:
   * Web Audio reported outputLatency + baseLatency + Piekey's measured/default inputLag.
   */
  estimatedRoundTripMs(): number {
    const native = this.nativeCtx;
    const outS = native ? (native.outputLatency || 0) + (native.baseLatency || 0) || 0.045 : 0.045;
    return Math.round(outS * 1000 + inputLag());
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
    this.switchDetector?.setSensitivity(sensitivity);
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

    this.switchDetector = createSwitchDetector(native.sampleRate, this.switchSensitivity);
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
        worklet.port.onmessage = (event: MessageEvent<{ startFrame: number; data: Float32Array }>) => {
          const msg = event.data;
          if (!msg || !msg.data) return;
          this.ingestChunk(msg.startFrame, msg.data);
        };
        src.connect(worklet);
        worklet.connect(sink);
        this.captureNode = worklet;
        attachedWorklet = true;
      } catch {
        attachedWorklet = false;
      }
    }

    if (!attachedWorklet && typeof native.createScriptProcessor === "function") {
      const proc = native.createScriptProcessor(512, 2, 1);
      let avg0 = 0;
      let avg1 = 0;
      let pick = 0;
      proc.onaudioprocess = (ev) => {
        const inBuf = ev.inputBuffer;
        const ch0 = inBuf.getChannelData(0);
        const ch1 = inBuf.numberOfChannels > 1 ? inBuf.getChannelData(1) : null;
        if (ch1) {
          let s0 = 0;
          let s1 = 0;
          for (let i = 0; i < ch0.length; i++) {
            s0 += ch0[i] * ch0[i];
            s1 += ch1[i] * ch1[i];
          }
          avg0 = avg0 * 0.92 + Math.sqrt(s0 / ch0.length) * 0.08;
          avg1 = avg1 * 0.92 + Math.sqrt(s1 / ch0.length) * 0.08;
          if (avg1 > avg0 * 1.65) pick = 1;
          else if (avg0 > avg1 * 1.65) pick = 0;
        }
        const chosen = pick === 1 && ch1 ? ch1 : ch0;
        const copy = new Float32Array(chosen);
        const endFrame = Math.round(native.currentTime * native.sampleRate);
        this.ingestChunk(endFrame - copy.length, copy);
      };
      src.connect(proc);
      proc.connect(sink);
      this.captureNode = proc;
    }

    return this.captureNode !== null;
  }

  detachInputStream(): void {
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
    this.switchDetector?.reset();
  }

  setMonitor(enabled: boolean): void {
    this.monitorEnabled = enabled;
    if (this.monitorGain && this.nativeCtx) {
      this.monitorGain.gain.setTargetAtTime(enabled ? 0.8 : 0, this.nativeCtx.currentTime, 0.015);
    }
  }

  private ingestChunk(startFrame: number, data: Float32Array): void {
    this.chunks.push({ startFrame, data });
    const endFrame = startFrame + data.length;
    this.latestFrame = endFrame;

    // Detect electrical pickup-switch impulses on the unfiltered capture stream.
    const sw = this.switchDetector?.process(data, startFrame) ?? null;
    if (sw) {
      this.recentSwitchFrames.push(sw.frame);
      if (this.recentSwitchFrames.length > 64) this.recentSwitchFrames.shift();
      this.onSwitchFlipCallback?.(sw);
    }

    // Fast RMS calculation for armed-on-strum detection and input meter.
    let sum = 0;
    for (let i = 0; i < data.length; i++) sum += data[i] * data[i];
    const rms = Math.sqrt(sum / Math.max(1, data.length));
    this.inputPeak = Math.min(1, Math.sqrt(rms) * 2.2);
    this.onInputRmsCallback?.(rms, endFrame);

    // Prune old chunks beyond retention window (keep 4 seconds of pre-roll when idle).
    const sr = this.sampleRate;
    const minKeep = this.retainFromFrame !== null
      ? Math.min(this.retainFromFrame, endFrame - sr * 4)
      : endFrame - sr * 4;
    while (this.chunks.length > 2 && this.chunks[0].startFrame + this.chunks[0].data.length < minKeep) {
      this.chunks.shift();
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
    // Update tempo-synced delays across all tracks.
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

  /** Update loop length cleanly (e.g. after Free-mode or count-out loop closes) without stopping groove. */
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
    // Require at least 65 ms lead time so scheduling never misses Beat 1.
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
      // Smart "End of bar": finish current bar if comfortable lead remains, else give 1 full bar.
      targetBars = beatsLeftInBar >= minLeadBeats ? currentBar + 1 : currentBar + 2;
    } else {
      // Count out `extraBars` full bars after the current bar (or from next bar if nearly at bar end).
      const base = beatsLeftInBar < 0.75 ? currentBar + 2 : currentBar + 1;
      targetBars = base + extraBars;
    }
    targetBars = Math.max(1, targetBars);
    const timeS = this.cycleStartTime + targetBars * barDur;
    return { timeS, frame: Math.round(timeS * raw.sampleRate), totalBars: targetBars };
  }

  /** Resolve which arrangement block governs a given cycle index. */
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

  /** Add or hot-swap a layer's processed audio buffer, locked sample-accurately to the loop clock. */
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

    const xfade = raw.createGain();
    xfade.gain.value = 1;
    const hpf = raw.createBiquadFilter();
    const lowShelf = raw.createBiquadFilter();
    const midPeak = raw.createBiquadFilter();
    const highFilter = raw.createBiquadFilter();

    // Drive stage
    const drivePre = raw.createGain();
    const driveShaper = typeof raw.createWaveShaper === "function" ? raw.createWaveShaper() : null;
    if (driveShaper) driveShaper.oversample = "2x";
    const driveCab = raw.createBiquadFilter();
    driveCab.type = "lowpass";
    driveCab.frequency.value = 18000;
    const drivePost = raw.createGain();

    // Compression stage
    const comp = typeof raw.createDynamicsCompressor === "function" ? raw.createDynamicsCompressor() : null;
    const compMakeup = raw.createGain();

    // Parallel Modulation (Chorus) & Tempo-Synced Tape Delay
    const fxSum = raw.createGain();
    let chorusDelay: DelayNode | null = null;
    let chorusLfo: OscillatorNode | null = null;
    let chorusDepth: GainNode | null = null;
    let chorusWet: GainNode | null = null;
    let delayNode: DelayNode | null = null;
    let delayTone: BiquadFilterNode | null = null;
    let delayFb: GainNode | null = null;
    let delayWet: GainNode | null = null;

    if (typeof raw.createDelay === "function") {
      chorusDelay = raw.createDelay(0.1);
      chorusDelay.delayTime.value = 0.017;
      chorusWet = raw.createGain();
      chorusWet.gain.value = 0;
      if (typeof raw.createOscillator === "function") {
        chorusLfo = raw.createOscillator();
        chorusLfo.type = "sine";
        chorusLfo.frequency.value = 0.55;
        chorusDepth = raw.createGain();
        chorusDepth.gain.value = 0.003;
        chorusLfo.connect(chorusDepth);
        chorusDepth.connect(chorusDelay.delayTime);
        chorusLfo.start();
      }
      delayNode = raw.createDelay(2.0);
      delayNode.delayTime.value = 0.35;
      delayTone = raw.createBiquadFilter();
      delayTone.type = "lowpass";
      delayTone.frequency.value = 2600;
      delayFb = raw.createGain();
      delayFb.gain.value = 0;
      delayWet = raw.createGain();
      delayWet.gain.value = 0;
    }

    const volumeGain = raw.createGain();
    const arrangeGain = raw.createGain();
    arrangeGain.gain.value = 1;
    const panner = typeof raw.createStereoPanner === "function" ? raw.createStereoPanner() : null;

    // Wire EQ -> Drive -> Comp -> Parallel FX -> Volume -> ArrangeGate -> Pan -> Master + Reverb
    xfade.connect(hpf);
    hpf.connect(lowShelf);
    lowShelf.connect(midPeak);
    midPeak.connect(highFilter);
    highFilter.connect(drivePre);
    if (driveShaper) {
      drivePre.connect(driveShaper);
      driveShaper.connect(driveCab);
    } else {
      drivePre.connect(driveCab);
    }
    driveCab.connect(drivePost);
    if (comp) {
      drivePost.connect(comp);
      comp.connect(compMakeup);
    } else {
      drivePost.connect(compMakeup);
    }

    // Dry path
    compMakeup.connect(fxSum);

    // Chorus parallel path
    if (chorusDelay && chorusWet) {
      compMakeup.connect(chorusDelay);
      chorusDelay.connect(chorusWet);
      chorusWet.connect(fxSum);
    }

    // Tempo-synced tape delay parallel path
    if (delayNode && delayTone && delayFb && delayWet) {
      compMakeup.connect(delayNode);
      delayNode.connect(delayTone);
      delayTone.connect(delayFb);
      delayFb.connect(delayNode);
      delayTone.connect(delayWet);
      delayWet.connect(fxSum);
    }

    fxSum.connect(volumeGain);
    volumeGain.connect(arrangeGain);
    const tail: AudioNode = panner ? (arrangeGain.connect(panner), panner) : arrangeGain;
    tail.connect(this.masterGain);

    const sendDest = roomSend(raw);
    let roomTap: GainNode | null = null;
    if (sendDest) {
      roomTap = raw.createGain();
      roomTap.gain.value = 0.2;
      tail.connect(roomTap);
      roomTap.connect(sendDest);
    }

    const channel: LayerChannel = {
      id: config.id,
      samples: config.samples,
      audioBuffer,
      source: null,
      xfade,
      hpf,
      lowShelf,
      midPeak,
      highFilter,
      drivePre,
      driveShaper,
      driveCab,
      drivePost,
      comp,
      compMakeup,
      chorusDelay,
      chorusLfo,
      chorusDepth,
      chorusWet,
      delayNode,
      delayTone,
      delayFb,
      delayWet,
      fxSum,
      volumeGain,
      arrangeGain,
      panner,
      roomTap,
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
      ch.drivePre,
      ch.driveShaper,
      ch.driveCab,
      ch.drivePost,
      ch.comp,
      ch.compMakeup,
      ch.chorusDelay,
      ch.chorusLfo,
      ch.chorusDepth,
      ch.chorusWet,
      ch.delayNode,
      ch.delayTone,
      ch.delayFb,
      ch.delayWet,
      ch.fxSum,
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

  /**
   * Mix all audible layers (or full arranged song blocks) into a stereo 16-bit PCM WAV byte array.
   * Synchronous path used directly or as fallback when OfflineAudioContext isn't available.
   */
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
    let maxConcurrent = 1;

    for (let cyc = 0; cyc < totalCycles; cyc++) {
      const blk = useBlocks ? resolveArrangementCycle(blocks, cyc)?.block ?? null : null;
      const base = cyc * this.loopSamples;
      let cycleCount = 0;

      for (const ch of this.layers.values()) {
        const trackAudible = this.soloId ? ch.id === this.soloId : !ch.muted;
        const blockAudible = !blk || blk.activeLayerIds.includes(ch.id);
        if (!trackAudible || !blockAudible) continue;
        anyAudible = true;
        cycleCount++;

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
      if (cycleCount > maxConcurrent) maxConcurrent = cycleCount;
    }

    if (!anyAudible) return null;
    const norm = maxConcurrent > 1 ? 1 / Math.sqrt(maxConcurrent * 0.75) : 1;
    for (let i = 0; i < total; i++) {
      left[i] *= norm;
      right[i] *= norm;
    }
    return encodeWavStereo(left, right, this.sampleRate);
  }

  /**
   * High-fidelity OfflineAudioContext WAV export that renders the full per-track FX chain
   * (EQ, Drive, Compression, Chorus, Tempo-Synced Delay) and Song Arrangement blocks.
   */
  async exportMixWavWithFx(repeats = 2, blocks?: readonly ArrangementBlock[]): Promise<Uint8Array | null> {
    if (this.loopSamples <= 0 || this.layers.size === 0) return null;
    if (typeof OfflineAudioContext === "undefined") {
      return this.exportMixWav(repeats, blocks);
    }
    const useBlocks = blocks && blocks.length > 0;
    const totalCycles = useBlocks ? totalArrangementCycles(blocks) : Math.max(1, repeats);
    if (totalCycles <= 0) return null;

    const sr = this.sampleRate;
    const tailSamples = Math.round(sr * 1.2); // Let delay tails finish smoothly
    const totalSamples = this.loopSamples * totalCycles + tailSamples;
    const loopDur = this.loopSamples / sr;

    try {
      const off = new OfflineAudioContext(2, totalSamples, sr);
      const master = off.createGain();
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

        // Drive
        const driveAmt = ch.fx.drive / 100;
        const drivePre = off.createGain();
        drivePre.gain.value = 1 + driveAmt * 2.4;
        const shaper = off.createWaveShaper();
        shaper.curve = makeDriveCurve(ch.fx.drive);
        shaper.oversample = "2x";
        const cab = off.createBiquadFilter();
        cab.type = "lowpass";
        cab.frequency.value = driveAmt > 0.02 ? 15000 - driveAmt * 9800 : 18000;
        const drivePost = off.createGain();
        drivePost.gain.value = 1 / (1 + driveAmt * 0.55);

        // Comp
        const compAmt = ch.fx.comp / 100;
        const comp = off.createDynamicsCompressor();
        comp.threshold.value = compAmt < 0.02 ? 0 : -4 - compAmt * 22;
        comp.ratio.value = compAmt < 0.02 ? 1 : 1.2 + compAmt * 4.2;
        comp.knee.value = 12;
        comp.attack.value = 0.008;
        comp.release.value = 0.14;
        const compMakeup = off.createGain();
        compMakeup.gain.value = 1 + compAmt * 0.35;

        const fxSum = off.createGain();
        src.connect(hpf);
        hpf.connect(lowShelf);
        lowShelf.connect(midPeak);
        midPeak.connect(highFilter);
        highFilter.connect(drivePre);
        drivePre.connect(shaper);
        shaper.connect(cab);
        cab.connect(drivePost);
        drivePost.connect(comp);
        comp.connect(compMakeup);
        compMakeup.connect(fxSum);

        // Chorus
        const chorusAmt = ch.fx.chorus / 100;
        if (chorusAmt > 0.01) {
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
          compMakeup.connect(cDelay);
          cDelay.connect(cWet);
          cWet.connect(fxSum);
        }

        // Tempo-synced tape delay
        const delayAmt = ch.fx.delay / 100;
        if (delayAmt > 0.01) {
          const dNode = off.createDelay(2.0);
          dNode.delayTime.value = Math.max(0.05, Math.min(1.8, (60 / this.bpm) * delayDivisionBeats(ch.fx.delayDiv)));
          const dTone = off.createBiquadFilter();
          dTone.type = "lowpass";
          dTone.frequency.value = 2600;
          const dFb = off.createGain();
          dFb.gain.value = 0.18 + delayAmt * 0.36;
          const dWet = off.createGain();
          dWet.gain.value = delayAmt * 0.55;
          compMakeup.connect(dNode);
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
        // Smooth end fade at song end
        const songEndS = totalCycles * loopDur;
        gate.gain.setValueAtTime(1, Math.max(0, songEndS - 0.012));
        gate.gain.linearRampToValueAtTime(0, songEndS);

        const panner = off.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, ch.pan));

        fxSum.connect(vol);
        vol.connect(gate);
        gate.connect(panner);
        panner.connect(master);

        src.start(0);
        src.stop(songEndS + 0.02);
      }

      if (audibleLayers === 0) return null;
      master.gain.value = audibleLayers > 1 ? 1 / Math.sqrt(audibleLayers * 0.78) : 0.96;
      master.connect(off.destination);

      const rendered = await off.startRendering();
      return encodeWavStereo(rendered.getChannelData(0), rendered.getChannelData(1), sr);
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

  private applyLayerFx(ch: LayerChannel): void {
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    const fx = ch.fx;

    // 1. Warm tube Drive
    const driveAmt = Math.max(0, Math.min(1, fx.drive / 100));
    ch.drivePre.gain.setTargetAtTime(1 + driveAmt * 2.4, now, 0.015);
    if (ch.driveShaper) {
      ch.driveShaper.curve = makeDriveCurve(fx.drive);
    }
    ch.driveCab.frequency.setTargetAtTime(driveAmt > 0.02 ? 15000 - driveAmt * 9800 : 18000, now, 0.02);
    ch.drivePost.gain.setTargetAtTime(1 / (1 + driveAmt * 0.55), now, 0.015);

    // 2. Dynamics glue / sustain
    const compAmt = Math.max(0, Math.min(1, fx.comp / 100));
    if (ch.comp) {
      ch.comp.threshold.setTargetAtTime(compAmt < 0.02 ? 0 : -4 - compAmt * 22, now, 0.02);
      ch.comp.ratio.setTargetAtTime(compAmt < 0.02 ? 1 : 1.2 + compAmt * 4.2, now, 0.02);
      ch.comp.knee.setTargetAtTime(12, now, 0.02);
      ch.comp.attack.setTargetAtTime(0.008, now, 0.02);
      ch.comp.release.setTargetAtTime(0.14, now, 0.02);
    }
    ch.compMakeup.gain.setTargetAtTime(1 + compAmt * 0.35, now, 0.02);

    // 3. Modulated Chorus
    const chorusAmt = Math.max(0, Math.min(1, fx.chorus / 100));
    if (ch.chorusWet) ch.chorusWet.gain.setTargetAtTime(chorusAmt * 0.52, now, 0.02);
    if (ch.chorusDepth) ch.chorusDepth.gain.setTargetAtTime(0.002 + chorusAmt * 0.0035, now, 0.02);

    // 4. Tempo-synced Tape Delay
    const delayAmt = Math.max(0, Math.min(1, fx.delay / 100));
    if (ch.delayNode) {
      const delayS = Math.max(0.05, Math.min(1.8, (60 / this.bpm) * delayDivisionBeats(fx.delayDiv)));
      ch.delayNode.delayTime.setTargetAtTime(delayS, now, 0.03);
    }
    if (ch.delayFb) ch.delayFb.gain.setTargetAtTime(delayAmt > 0.01 ? 0.18 + delayAmt * 0.36 : 0, now, 0.02);
    if (ch.delayWet) ch.delayWet.gain.setTargetAtTime(delayAmt * 0.55, now, 0.02);

    // 5. Studio Room Reverb Send
    if (ch.roomTap) {
      const revAmt = Math.max(0, Math.min(1, fx.reverb / 100));
      ch.roomTap.gain.setTargetAtTime(revAmt * 0.95, now, 0.02);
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

  /** Immediately update arrangement track gates for the current cycle (e.g. when toggling a cell live). */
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

  /** Schedule sample-accurate arrangement gate ramps right at an upcoming cycle boundary `atS`. */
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
    ch.source = null;
    if (!old) return;
    try {
      old.onended = null;
      old.stop();
      old.disconnect();
    } catch {
      /* already stopped */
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

    if (old) {
      try {
        old.stop(swapAt + 0.014);
        old.onended = () => {
          try { old.disconnect(); } catch { /* ignore */ }
        };
      } catch {
        try { old.disconnect(); } catch { /* ignore */ }
      }
    }
  }

  private startGrooveScheduler(): void {
    this.stopGrooveScheduler();
    const raw = this.rawCtx;
    if (!raw || !this.grooveBus) return;

    // Step resolution = eighth notes (2 steps per beat) so drums/swing feel alive.
    const spb = 60 / this.bpm;
    const stepS = spb / 2;
    const now = raw.currentTime;
    const firstStepTime = this.countInBeats > 0 ? this.countInStartTime : this.cycleStartTime;
    const startIndex = this.countInBeats > 0 ? -this.countInBeats * 2 : 0;

    // Catch up nextScheduledStep if starting mid-stream.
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
        // Swing delays off-beats to 63% of the beat.
        const swingOffset = this.grooveStyle === "swing" && isOffbeat && step >= 0 ? curSpb * 0.13 : 0;
        const t = this.cycleStartTime + step * curStepS + swingOffset;
        if (t > horizon) break;
        this.nextScheduledStep++;
        if (t < this.rawCtx.currentTime - 0.04) continue;

        const counting = step < 0;
        const beatNum = Math.floor(step / 2);
        const beatInBar = ((beatNum % this.beatsPerBar) + this.beatsPerBar) % this.beatsPerBar;

        // Check if we're in the final bar before a switch-triggered count-out boundary.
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

        // Schedule exact Beat-1 arrangement track gates when crossing into a new loop cycle.
        let blockAllowsGroove = true;
        if (!counting && this.arrangementMode && this.arrangementBlocks.length > 0 && this.totalBeats > 0) {
          const cyc = Math.floor(beatNum / this.totalBeats);
          if (!isOffbeat && beatNum % this.totalBeats === 0) {
            this.scheduleArrangementForCycle(cyc, t);
          }
          const blk = this.blockForCycle(cyc);
          if (blk && !blk.groove) blockAllowsGroove = false;
        }

        // Count-in ALWAYS clicks so the player can enter cleanly, even if groove is muted/off!
        if (counting) {
          if (!isOffbeat) {
            const accent = beatInBar === 0;
            this.shots.play(clickBuffer(accent), grooveOut, t, accent ? 0.72 : 0.48, undefined, 0.03, grooveRoom(0.06));
          }
          continue;
        }

        // Count-out cue clicks on the final bar so you feel Beat 1 closing hands-free.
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
            // Classic jazz skip note on the "a" of 2 and 4.
            playDrum(this.shots, "ride", grooveOut, t, 0.26 * g, 0.06, grooveRoom(0.18, 0.18));
          }
        }
      }
    };

    schedule();
    this.grooveTimer = window.setInterval(schedule, 25);
  }

  private stopGrooveScheduler(): void {
    if (this.grooveTimer !== null) {
      window.clearInterval(this.grooveTimer);
      this.grooveTimer = null;
    }
  }
}
