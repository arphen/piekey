import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { inputLag, nativeContext, heardTime } from "../audio/latency";
import { roomSend } from "../audio/room";
import { clickBuffer, OneShots } from "../audio/samples";
import { playDrum } from "../audio/voices";
import { categoryRoomScale, createBus, type ManagedBus } from "../audio/volume";
import { encodeWavStereo } from "./dsp";
import { TONE_PRESETS, type GrooveStyle, type LayerTone } from "./presets";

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
    this.buf = new Float32Array(1024);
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
        this.buf = new Float32Array(1024);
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
  volumeGain: GainNode;
  panner: StereoPannerNode | null;
  roomTap: GainNode | null;
  volume: number;
  pan: number;
  tone: LayerTone;
  muted: boolean;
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

  // Multi-track layer strips.
  private layers = new Map<string, LayerChannel>();
  private soloId: string | null = null;

  // Master transport state.
  private transportPlaying = false;
  private cycleStartTime = 0; // AudioContext time of Cycle 0 Beat 1
  private countInStartTime = 0;
  private countInBeats = 0;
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
  private onBeatCallback: ((info: { index: number; counting: boolean; atS: number }) => void) | null = null;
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
   * Automatic round-trip latency estimate in milliseconds:
   * Web Audio reported outputLatency + baseLatency + Piekey's measured/default inputLag.
   */
  estimatedRoundTripMs(): number {
    const native = this.nativeCtx;
    const outS = native ? (native.outputLatency || 0) + (native.baseLatency || 0) || 0.045 : 0.045;
    return Math.round(outS * 1000 + inputLag());
  }

  setBeatListener(fn: ((info: { index: number; counting: boolean; atS: number }) => void) | null): void {
    this.onBeatCallback = fn;
  }

  setInputRmsListener(fn: ((rms: number, endFrame: number) => void) | null): void {
    this.onInputRmsCallback = fn;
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
      const proc = native.createScriptProcessor(1024, 2, 1);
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
    this.restartAllLayerSources(this.cycleStartTime);
    this.startGrooveScheduler();

    return {
      cycleStartTime: this.cycleStartTime,
      cycleStartFrame: Math.round(this.cycleStartTime * sr),
      countInStartTime: this.countInStartTime,
    };
  }

  /** Update loop length cleanly (e.g. after Free-mode first loop closes) without stopping groove. */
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
    this.cycleStartTime = opts.cycleStartTime;
    this.countInStartTime = opts.cycleStartTime;
    this.transportPlaying = true;
    this.restartAllLayerSources(this.cycleStartTime);
    this.startGrooveScheduler();
  }

  stopTransport(): void {
    this.transportPlaying = false;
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

  /** Current heard playhead phase for smooth 60 fps ring & waveform cursor animation. */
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
      };
    }
    const elapsed = Math.max(0, heard - this.cycleStartTime);
    const dur = Math.max(0.05, this.loopDurationS);
    const cycle = Math.floor(elapsed / dur);
    const inLoop = elapsed - cycle * dur;
    const phase = Math.max(0, Math.min(1, inLoop / dur));
    const beatFloat = phase * this.totalBeats;
    const beatInLoop = Math.min(this.totalBeats - 1, Math.floor(beatFloat));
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

    const existing = this.layers.get(config.id);
    if (existing) {
      existing.samples = config.samples;
      existing.audioBuffer = audioBuffer;
      existing.volume = config.volume;
      existing.pan = config.pan;
      existing.tone = config.tone;
      existing.muted = config.muted;
      this.applyToneStrip(existing);
      this.applyLayerGains();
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
    const volumeGain = raw.createGain();
    const panner = typeof raw.createStereoPanner === "function" ? raw.createStereoPanner() : null;

    xfade.connect(hpf);
    hpf.connect(lowShelf);
    lowShelf.connect(midPeak);
    midPeak.connect(highFilter);
    highFilter.connect(volumeGain);
    const tail: AudioNode = panner ? (volumeGain.connect(panner), panner) : volumeGain;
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
      volumeGain,
      panner,
      roomTap,
      volume: config.volume,
      pan: config.pan,
      tone: config.tone,
      muted: config.muted,
    };
    this.applyToneStrip(channel);
    this.layers.set(config.id, channel);
    this.applyLayerGains();
    if (this.transportPlaying) {
      this.hotSwapLayerSource(channel);
    }
  }

  updateLayerMix(id: string, patch: { volume?: number; pan?: number; tone?: LayerTone; muted?: boolean }): void {
    const ch = this.layers.get(id);
    if (!ch) return;
    if (patch.volume !== undefined) ch.volume = patch.volume;
    if (patch.pan !== undefined) ch.pan = patch.pan;
    if (patch.tone !== undefined) ch.tone = patch.tone;
    if (patch.muted !== undefined) ch.muted = patch.muted;
    this.applyToneStrip(ch);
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
    for (const node of [ch.xfade, ch.hpf, ch.lowShelf, ch.midPeak, ch.highFilter, ch.volumeGain, ch.panner, ch.roomTap]) {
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

  /** Mix all audible layers into a stereo 16-bit PCM WAV byte array for download. */
  exportMixWav(repeats = 2): Uint8Array | null {
    if (this.loopSamples <= 0 || this.layers.size === 0) return null;
    const total = this.loopSamples * Math.max(1, repeats);
    const left = new Float32Array(total);
    const right = new Float32Array(total);
    let audibleCount = 0;

    for (const ch of this.layers.values()) {
      const audible = this.soloId ? ch.id === this.soloId : !ch.muted;
      if (!audible) continue;
      audibleCount++;
      const preset = TONE_PRESETS[ch.tone];
      const gain = ch.volume * preset.gainTrim;
      const panAngle = ((ch.pan + 1) * Math.PI) / 4;
      const gL = Math.cos(panAngle) * gain;
      const gR = Math.sin(panAngle) * gain;
      const src = ch.samples;
      const len = Math.min(this.loopSamples, src.length);
      for (let rep = 0; rep < repeats; rep++) {
        const base = rep * this.loopSamples;
        for (let i = 0; i < len; i++) {
          const s = src[i];
          left[base + i] += s * gL;
          right[base + i] += s * gR;
        }
      }
    }

    if (audibleCount === 0) return null;
    // Gentle headroom scaling when multiple tracks sum together.
    const norm = audibleCount > 1 ? 1 / Math.sqrt(audibleCount * 0.75) : 1;
    for (let i = 0; i < total; i++) {
      left[i] *= norm;
      right[i] *= norm;
    }
    return encodeWavStereo(left, right, this.sampleRate);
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
    if (ch.roomTap) {
      ch.roomTap.gain.setTargetAtTime(p.room, now, 0.02);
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

        if (!isOffbeat) {
          this.onBeatCallback?.({ index: beatInBar, counting, atS: t });
        }

        // Count-in ALWAYS clicks so the player can enter cleanly, even if groove is muted/off!
        if (counting) {
          if (!isOffbeat) {
            const accent = beatInBar === 0;
            this.shots.play(clickBuffer(accent), grooveOut, t, accent ? 0.72 : 0.48, undefined, 0.03, grooveRoom(0.06));
          }
          continue;
        }

        if (this.grooveMuted || this.grooveStyle === "off") continue;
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
