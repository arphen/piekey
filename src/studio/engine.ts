// Sample-accurate studio capture & multi-track playback engine on Piekey's shared AudioContext.
// Captures clean uncompressed PCM via AudioWorklet (with ScriptProcessor fallback), automatically
// choosing the active channel on 2-input audio interfaces (e.g. Scarlett 2i2) so guitar recordings
// never end up stuck on one ear.

import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { inputLag, nativeContext } from "../audio/latency";
import { roomSend } from "../audio/room";
import { clickBuffer, OneShots } from "../audio/samples";
import { createBus, directMonitorGain, MAKEUP_TRIM, subscribeAudioVolume, type ManagedBus } from "../audio/volume";
import { loadLooperRoundTripMs } from "../looper/presets";
import {
  mixTrim,
  STUDIO_TONES,
  type InputChannelMode,
  type StudioTone,
  type WaveformPeak,
} from "./model";

const WORKLET_NAME = "piekey-studio-capture";
export const WORKLET_CODE = `
class PiekeyStudioCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.mode = "auto";
    this.avg0 = 0;
    this.avg1 = 0;
    this.pick = 0;
    this.prev = 0;
    this.mix = new Float32Array(128);
    this.buf = new Float32Array(1024);
    this.fill = 0;
    this.startFrame = 0;
    this.nextFrame = 0;
    this.closed = false;
    this.port.onmessage = (e) => {
      if (e.data && typeof e.data.mode === "string") this.mode = e.data.mode;
      if (e.data && e.data.close) this.closed = true;
    };
  }
  process(inputs) {
    if (this.closed) return false;
    const input = inputs[0];
    if (!input || input.length === 0) return true;
    const ch0 = input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 && input[1] && input[1].length === ch0.length ? input[1] : null;

    if (this.mode === "auto" && ch1) {
      let s0 = 0, s1 = 0;
      for (let i = 0; i < ch0.length; i++) { s0 += ch0[i] * ch0[i]; s1 += ch1[i] * ch1[i]; }
      this.avg0 = this.avg0 * 0.92 + Math.sqrt(s0 / ch0.length) * 0.08;
      this.avg1 = this.avg1 * 0.92 + Math.sqrt(s1 / ch1.length) * 0.08;
      // Only a channel with a signal may take over: between notes, hiss alone would decide, and the next
      // note's attack would be recorded from the wrong input
      if (this.avg1 > 0.002 && this.avg1 > this.avg0 * 1.65) this.pick = 1;
      else if (this.avg0 > 0.002 && this.avg0 > this.avg1 * 1.65) this.pick = 0;
    }

    // Chrome sometimes gives a block the number of the one before it; blocks only ever follow on
    const frame = Math.max(currentFrame, this.nextFrame);
    this.nextFrame = frame + ch0.length;

    const n = ch0.length;
    const use = ch1 && (this.mode === "ch2" || (this.mode === "auto" && this.pick === 1)) ? 1 : 0;
    let src = use === 1 ? ch1 : ch0;
    if (ch1 && (this.mode === "sum" || use !== this.prev)) {
      if (this.mix.length !== n) this.mix = new Float32Array(n);
      const from = this.prev === 1 ? ch1 : ch0;
      for (let i = 0; i < n; i++) {
        const w = (i + 1) / n; // a short fade between channels, so the change is not a click
        this.mix[i] = this.mode === "sum" ? (ch0[i] + ch1[i]) * 0.5 : from[i] * (1 - w) + src[i] * w;
      }
      src = this.mix;
    }
    this.prev = use;

    if (this.fill === 0) this.startFrame = frame;
    let offset = 0;
    while (offset < n) {
      const take = Math.min(this.buf.length - this.fill, n - offset);
      this.buf.set(src.subarray(offset, offset + take), this.fill);
      this.fill += take;
      offset += take;
      if (this.fill >= this.buf.length) {
        const out = this.buf;
        this.port.postMessage({ startFrame: this.startFrame, data: out }, [out.buffer]);
        this.buf = new Float32Array(1024);
        this.fill = 0;
        this.startFrame = frame + offset;
      }
    }
    return true;
  }
}
try { registerProcessor("${WORKLET_NAME}", PiekeyStudioCapture); } catch (_) {}
`;

const registeredWorklets = new WeakSet<AudioContext>();

export interface StudioTrackPlayback {
  id: string;
  samples: Float32Array;
  sampleRate: number;
  offsetS: number;
  volume: number;
  pan: number;
  tone: StudioTone;
  muted: boolean;
}

interface PlayingChannel {
  id: string;
  source: AudioBufferSourceNode;
  hpf: BiquadFilterNode;
  lowShelf: BiquadFilterNode;
  midPeak: BiquadFilterNode;
  highShelf: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode | null;
  roomTap: GainNode | null;
  volume: number;
  muted: boolean;
}

/** Playback is booked this far ahead: the audio thread works in bursts of up to ~25 ms. */
const START_LEAD_S = 0.05;
const COUNT_LEAD_S = 0.04;
/** Recording starts this long before Beat 1, so an early pick is in the take. */
const CAPTURE_AHEAD_S = 0.08;
export const clickBeatS = (bpm: number) => 60 / Math.max(40, Math.min(240, bpm));

export interface LiveInputMeter {
  rms: number;
  peak: number;
  clipped: boolean;
}

export class StudioAudioEngine {
  private rawCtx: AudioContext | null = null;
  private nativeCtx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private roomGain: GainNode | null = null; // the tracks' room, turned down along with masterGain
  private clickBus: ManagedBus | null = null;
  private shots = new OneShots();

  // Capture graph
  private captureStream: MediaStream | null = null;
  private captureGen = 0; // bumped by every attach and detach, so an overtaken attach can tell and give up
  private attaching: { stream: MediaStream; done: Promise<boolean> } | null = null;
  private captureSource: MediaStreamAudioSourceNode | null = null;
  private captureNode: AudioNode | null = null;
  private captureSink: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private monitorEnabled = false;
  private unfollowVolume: (() => void) | null = null;
  private channelMode: InputChannelMode = "auto";
  private spAvg0 = 0;
  private spAvg1 = 0;
  private spPick = 0;

  // Live capture state
  private capturing = false;
  private capturePaused = false;
  private capturedChunks: Float32Array[] = [];
  private capturedSamples = 0;
  private captureStartFrame = 0; // when the take's first sample came in, on the context's clock
  private captureAgainstS: number | null = null; // when the tracks being played along to started
  private livePeaks: WaveformPeak[] = [];
  private peakAccMin = 0;
  private peakAccMax = 0;
  private peakAccCount = 0;
  private meter: LiveInputMeter = { rms: 0, peak: 0, clipped: false };

  // Playback state
  private playing = false;
  private playGen = 0; // bumped by every start and stop, so an overtaken start can tell and give up
  private playStartCtxTime = 0;
  private playStartProjectS = 0;
  private playEndProjectS = 0;
  private playChannels = new Map<string, PlayingChannel>();
  private playEndTimer: number | null = null;
  private soloId: string | null = null;
  private onPlaybackEnded: (() => void) | null = null;

  // Click / count-in scheduler
  private clickTimer: number | null = null;
  private countInTimer: number | null = null;
  private nextClickTime = 0;
  private clickBeat = 0;
  private beatOneAtS: number | null = null; // audio clock

  async init(): Promise<number> {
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
      g.gain.value = MAKEUP_TRIM;
      Tone.connect(g, Tone.getDestination());
      this.masterGain = g;
      const send = roomSend(raw);
      if (send) {
        this.roomGain = raw.createGain();
        this.roomGain.gain.value = MAKEUP_TRIM;
        this.roomGain.connect(send);
      }
    }
    if (!this.clickBus) {
      this.clickBus = createBus("click", -4);
    }
    return raw.sampleRate;
  }

  get sampleRate(): number {
    return this.nativeCtx?.sampleRate ?? this.rawCtx?.sampleRate ?? 48000;
  }

  estimatedRoundTripS(): number {
    // Measured in the looper, which records through this same context
    const measured = loadLooperRoundTripMs();
    if (measured !== null) return measured / 1000;
    const native = this.nativeCtx;
    const outS = native ? (native.outputLatency || 0) + (native.baseLatency || 0) || 0.045 : 0.045;
    // This context's large input buffer holds the sound back longer than the listening one, see the looper
    return outS + Math.max(inputLag(), 35) / 1000;
  }

  setChannelMode(mode: InputChannelMode): void {
    this.channelMode = mode;
    if (this.captureNode && "port" in this.captureNode) {
      (this.captureNode as AudioWorkletNode).port.postMessage({ mode });
    }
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

  getLiveMeter(): LiveInputMeter {
    return this.meter;
  }

  getCapturedDurationS(): number {
    return this.capturedSamples / this.sampleRate;
  }

  getLivePeaks(): readonly WaveformPeak[] {
    return this.livePeaks;
  }

  attachInputStream(stream: MediaStream | null): Promise<boolean> {
    if (!stream) {
      this.detachInputStream();
      return Promise.resolve(false);
    }
    if (this.captureStream === stream && this.captureNode) return Promise.resolve(true);
    // Asked for by the room and again by Record: two captures at once would write alternating slices into
    // the same take.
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
        const node = new AudioWorkletNode(native, WORKLET_NAME, {
          numberOfInputs: 1,
          numberOfOutputs: 1,
          channelCount: 2,
        });
        node.port.postMessage({ mode: this.channelMode });
        node.port.onmessage = (event: MessageEvent<{ startFrame: number; data: Float32Array }>) => {
          if (event.data?.data) this.ingestChunk(event.data.startFrame, event.data.data);
        };
        src.connect(node);
        node.connect(sink);
        this.captureNode = node;
        attachedWorklet = true;
      } catch {
        attachedWorklet = false;
      }
    }

    if (gen !== this.captureGen) return false;
    if (!attachedWorklet) {
      const sp = native.createScriptProcessor(2048, 2, 1);
      sp.onaudioprocess = (event: AudioProcessingEvent) => {
        const ch0 = event.inputBuffer.getChannelData(0);
        const ch1 = event.inputBuffer.numberOfChannels > 1 ? event.inputBuffer.getChannelData(1) : null;
        const out = new Float32Array(ch0.length);
        if (this.channelMode === "sum" && ch1) {
          for (let i = 0; i < ch0.length; i++) out[i] = (ch0[i] + ch1[i]) * 0.5;
        } else if (this.channelMode === "ch2" && ch1) {
          out.set(ch1);
        } else if (this.channelMode === "auto" && ch1) {
          let s0 = 0;
          let s1 = 0;
          for (let i = 0; i < ch0.length; i++) { s0 += ch0[i] * ch0[i]; s1 += ch1[i] * ch1[i]; }
          this.spAvg0 = this.spAvg0 * 0.85 + Math.sqrt(s0 / ch0.length) * 0.15;
          this.spAvg1 = this.spAvg1 * 0.85 + Math.sqrt(s1 / ch1.length) * 0.15;
          if (this.spAvg1 > 0.002 && this.spAvg1 > this.spAvg0 * 1.65) this.spPick = 1;
          else if (this.spAvg0 > 0.002 && this.spAvg0 > this.spAvg1 * 1.65) this.spPick = 0;
          out.set(this.spPick === 1 ? ch1 : ch0);
        } else {
          out.set(ch0);
        }
        this.ingestChunk(Math.round(native.currentTime * native.sampleRate) - out.length, out);
      };
      src.connect(sp);
      sp.connect(sink);
      this.captureNode = sp;
    }

    return true;
  }

  detachInputStream(): void {
    this.captureGen++;
    this.attaching = null;
    this.unfollowVolume?.();
    this.unfollowVolume = null;
    if (this.captureNode && "port" in this.captureNode) {
      const { port } = this.captureNode as AudioWorkletNode;
      port.onmessage = null;
      port.postMessage({ close: true }); // it would keep running unheard otherwise
    }
    try { this.captureSource?.disconnect(); } catch { /* ignore */ }
    try { this.captureNode?.disconnect(); } catch { /* ignore */ }
    try { this.captureSink?.disconnect(); } catch { /* ignore */ }
    try { this.monitorGain?.disconnect(); } catch { /* ignore */ }
    if (this.captureNode && "onaudioprocess" in this.captureNode) {
      (this.captureNode as ScriptProcessorNode).onaudioprocess = null;
    }
    this.captureStream = null;
    this.captureSource = null;
    this.captureNode = null;
    this.captureSink = null;
    this.monitorGain = null;
    this.meter = { rms: 0, peak: 0, clipped: false };
  }

  private ingestChunk(startFrame: number, chunk: Float32Array): void {
    let sumSq = 0;
    let peak = 0;
    for (let i = 0; i < chunk.length; i++) {
      const s = chunk[i];
      sumSq += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, chunk.length));
    this.meter = {
      rms: this.meter.rms * 0.55 + rms * 0.45,
      peak: Math.max(peak, this.meter.peak * 0.86),
      clipped: peak >= 0.985,
    };

    if (!this.capturing || this.capturePaused) return;
    if (this.capturedSamples === 0) this.captureStartFrame = startFrame;
    this.capturedChunks.push(chunk);
    this.capturedSamples += chunk.length;

    // Accumulate ~12 live waveform peaks per second for smooth visual feedback while recording.
    const bucketSamples = Math.max(1024, Math.round(this.sampleRate / 12));
    for (let i = 0; i < chunk.length; i++) {
      const s = chunk[i];
      if (s < this.peakAccMin) this.peakAccMin = s;
      if (s > this.peakAccMax) this.peakAccMax = s;
      this.peakAccCount++;
      if (this.peakAccCount >= bucketSamples) {
        this.livePeaks.push({
          min: Math.round(this.peakAccMin * 1000) / 1000,
          max: Math.round(this.peakAccMax * 1000) / 1000,
        });
        this.peakAccMin = 0;
        this.peakAccMax = 0;
        this.peakAccCount = 0;
      }
    }
  }

  beginCapture(): void {
    this.capturedChunks = [];
    this.capturedSamples = 0;
    this.captureAgainstS = this.playing ? this.playStartCtxTime : null; // tracks can be booked before recording starts
    if (this.clickTimer === null) this.beatOneAtS = null;
    this.livePeaks = [];
    this.peakAccMin = 0;
    this.peakAccMax = 0;
    this.peakAccCount = 0;
    this.capturePaused = false;
    this.capturing = true;
  }

  setCapturePaused(paused: boolean): void {
    this.capturePaused = paused;
  }

  /** The audio clock, seconds. */
  get clockS(): number {
    return this.rawCtx?.currentTime ?? 0;
  }

  get isCapturing(): boolean {
    return this.capturing;
  }

  /**
   * The finished take. An overdub is cut to start where the tracks it was played along to started: those
   * come in a little after recording does, and what was played to them arrives a round trip later.
   */
  finishCapture(overdub = false): { sampleRate: number; samples: Float32Array; beatOneS?: number } {
    this.capturing = false;
    this.capturePaused = false;
    const total = this.capturedSamples;
    const joined = new Float32Array(total);
    let offset = 0;
    for (const c of this.capturedChunks) {
      joined.set(c, offset);
      offset += c.length;
    }
    this.capturedChunks = [];
    this.capturedSamples = 0;
    this.livePeaks = [];

    const sr = this.sampleRate;
    const ahead = this.captureAgainstS === null ? 0 : this.captureAgainstS * sr - this.captureStartFrame;
    const lead = overdub ? ahead + this.estimatedRoundTripS() * sr : 0;
    const cut = Math.max(0, Math.min(Math.max(0, joined.length - 1), Math.round(lead)));
    const trimmed = cut > 0 ? joined.subarray(cut) : joined;
    // Where the click's Beat 1 lies in the take, so a later overdub's click falls on it again
    const beatOneS = this.beatOneAtS === null ? undefined : this.beatOneAtS - (this.captureStartFrame + cut) / sr + this.estimatedRoundTripS();
    return { sampleRate: this.sampleRate, samples: new Float32Array(trimmed), ...(beatOneS === undefined ? {} : { beatOneS }) };
  }

  // ---------- Optional click & 1-bar count-in (never mixed into recorded guitar PCM) ----------

  /**
   * One bar of clicks. Returns when the bar is over (audio clock, seconds): what follows, the tracks played along
   * to and the click, is booked for that moment now, instead of started by a timer that comes late.
   * `onDone` runs just before it.
   */
  startCountIn(bpm: number, beats: number, onBeat: (beat: number) => void, onDone: () => void): number {
    this.stopClick();
    const raw = this.rawCtx;
    const bus = this.clickBus;
    const beatS = clickBeatS(bpm);
    const from = (raw?.currentTime ?? 0) + COUNT_LEAD_S;
    const until = from + beats * beatS;
    if (raw && bus) {
      for (let i = 0; i < beats; i++) {
        this.shots.play(clickBuffer(i === 0), bus.node, from + i * beatS, i === 0 ? 0.82 : 0.56);
      }
    }

    let step = 0;
    onBeat(0);
    const waitMs = (atS: number) => Math.max(0, (raw ? atS - raw.currentTime : beatS) * 1000);
    const tick = () => {
      step++;
      if (step >= beats) {
        this.countInTimer = null;
        onDone();
        return;
      }
      onBeat(step);
      this.countInTimer = window.setTimeout(tick, waitMs(step + 1 < beats ? from + (step + 1) * beatS : until - CAPTURE_AHEAD_S));
    };
    this.countInTimer = window.setTimeout(tick, waitMs(beats > 1 ? from + beatS : until - CAPTURE_AHEAD_S));
    return until;
  }

  /** The metronome, from `atS` on (or now), `beat` beats into a bar. Leaves a count-in under way alone. */
  startClick(bpm: number, beatsPerBar = 4, atS?: number, beat = 0): void {
    const raw = this.rawCtx;
    const bus = this.clickBus;
    if (!raw || !bus) return;
    if (atS === undefined) this.stopClick();
    else if (this.clickTimer !== null) window.clearInterval(this.clickTimer);
    const beatS = clickBeatS(bpm);
    this.nextClickTime = atS ?? raw.currentTime + 0.03;
    this.clickBeat = beat;
    this.beatOneAtS = this.nextClickTime - beat * beatS;

    const schedule = () => {
      if (!this.rawCtx || !this.clickBus) return;
      const horizon = this.rawCtx.currentTime + 0.14;
      while (this.nextClickTime < horizon) {
        const downbeat = this.clickBeat % beatsPerBar === 0;
        this.shots.play(
          clickBuffer(downbeat),
          this.clickBus.node,
          this.nextClickTime,
          downbeat ? 0.72 : 0.46,
        );
        this.nextClickTime += beatS;
        this.clickBeat++;
      }
    };
    schedule();
    this.clickTimer = window.setInterval(schedule, 45);
  }

  stopClick(): void {
    if (this.countInTimer !== null) {
      window.clearTimeout(this.countInTimer);
      this.countInTimer = null;
    }
    if (this.clickTimer !== null) {
      window.clearInterval(this.clickTimer);
      this.clickTimer = null;
    }
    this.shots.stopAll();
  }

  // ---------- Multi-track synchronized playback ----------

  async startPlayback(
    tracks: readonly StudioTrackPlayback[],
    fromS: number,
    endS: number,
    soloId: string | null,
    onEnded: () => void,
    atS?: number, // when to start (audio clock); as soon as possible without it
  ): Promise<void> {
    this.stopPlayback();
    const gen = this.playGen;
    await this.init();
    if (gen !== this.playGen) return; // stopped or started again meanwhile
    const raw = this.rawCtx;
    const master = this.masterGain;
    if (!raw || !master || endS <= fromS) {
      onEnded();
      return;
    }

    this.soloId = soloId;
    this.onPlaybackEnded = onEnded;
    this.playStartProjectS = fromS;
    this.playEndProjectS = endS;

    // In between samples the browser interpolates every one of them and dulls the sound
    const onSample = (timeS: number) => Math.round(timeS * raw.sampleRate) / raw.sampleRate;
    const starts: ((at: number) => void)[] = [];
    for (const t of tracks) {
      if (t.samples.length === 0) continue;
      const buf = raw.createBuffer(1, t.samples.length, t.sampleRate);
      buf.getChannelData(0).set(t.samples);
      const src = raw.createBufferSource();
      src.buffer = buf;

      const preset = STUDIO_TONES[t.tone];
      const hpf = raw.createBiquadFilter();
      hpf.type = "highpass";
      hpf.frequency.value = preset.hpfHz;

      const lowShelf = raw.createBiquadFilter();
      lowShelf.type = "lowshelf";
      lowShelf.frequency.value = 180;
      lowShelf.gain.value = preset.lowGainDb;

      const midPeak = raw.createBiquadFilter();
      midPeak.type = "peaking";
      midPeak.frequency.value = preset.midFreqHz;
      midPeak.Q.value = 1.1;
      midPeak.gain.value = preset.midGainDb;

      const highShelf = raw.createBiquadFilter();
      highShelf.type = "highshelf";
      highShelf.frequency.value = preset.highFreqHz;
      highShelf.gain.value = preset.highGainDb;

      const gain = raw.createGain();
      const audible = soloId ? t.id === soloId : !t.muted;
      gain.gain.value = audible ? Math.max(0, t.volume) : 0;

      src.connect(hpf);
      hpf.connect(lowShelf);
      lowShelf.connect(midPeak);
      midPeak.connect(highShelf);
      highShelf.connect(gain);

      let panner: StereoPannerNode | null = null;
      if (typeof raw.createStereoPanner === "function") {
        panner = raw.createStereoPanner();
        panner.pan.value = Math.max(-1, Math.min(1, t.pan));
        gain.connect(panner);
        panner.connect(master);
      } else {
        gain.connect(master);
      }

      let roomTap: GainNode | null = null;
      if (this.roomGain) {
        roomTap = raw.createGain();
        roomTap.gain.value = preset.roomSend;
        gain.connect(roomTap);
        roomTap.connect(this.roomGain);
      }

      const relStart = t.offsetS - fromS;
      const maxSpan = endS - fromS;
      if (relStart >= 0) {
        const dur = Math.max(0, Math.min(buf.duration, maxSpan - relStart));
        if (dur > 0.005) starts.push((at) => src.start(onSample(at + relStart), 0, dur));
      } else {
        const offsetInTrack = -relStart;
        const remaining = buf.duration - offsetInTrack;
        const dur = Math.max(0, Math.min(remaining, maxSpan));
        if (dur > 0.005) starts.push((at) => src.start(at, Math.round(offsetInTrack * t.sampleRate) / t.sampleRate, dur));
      }

      this.playChannels.set(t.id, {
        id: t.id,
        source: src,
        hpf,
        lowShelf,
        midPeak,
        highShelf,
        gain,
        panner,
        roomTap,
        volume: t.volume,
        muted: t.muted,
      });
    }

    this.applyMixTrim(true);

    // Only now that every track is built, which takes a while for long ones: they have to start together
    const startAt = onSample(Math.max(raw.currentTime + START_LEAD_S, atS ?? 0));
    this.playStartCtxTime = startAt;
    this.playing = true;
    for (const start of starts) start(startAt);
    if (this.capturing) this.captureAgainstS = startAt;

    const totalMs = Math.max(20, (endS - fromS + startAt - raw.currentTime) * 1000 + 40);
    this.playEndTimer = window.setTimeout(() => {
      this.playEndTimer = null;
      const cb = this.onPlaybackEnded;
      this.stopPlayback();
      cb?.();
    }, totalMs);
  }

  /** One track sounds at the level it was recorded; each further one turns the mix down a little, as in the looper. */
  private applyMixTrim(now = false): void {
    const raw = this.rawCtx;
    if (!raw) return;
    let audible = 0;
    for (const ch of this.playChannels.values()) if (this.soloId ? ch.id === this.soloId : !ch.muted) audible++;
    const level = MAKEUP_TRIM * mixTrim(audible);
    for (const node of [this.masterGain, this.roomGain]) {
      if (now) {
        node?.gain.cancelScheduledValues(raw.currentTime);
        node?.gain.setValueAtTime(level, raw.currentTime);
      } else node?.gain.setTargetAtTime(level, raw.currentTime, 0.02);
    }
  }

  updateLiveTrack(
    id: string,
    patch: { volume?: number; pan?: number; tone?: StudioTone; muted?: boolean },
  ): void {
    const ch = this.playChannels.get(id);
    const raw = this.rawCtx;
    if (!ch || !raw) return;
    const now = raw.currentTime;
    if (patch.volume !== undefined) ch.volume = patch.volume;
    if (patch.muted !== undefined) ch.muted = patch.muted;
    const audible = this.soloId ? ch.id === this.soloId : !ch.muted;
    ch.gain.gain.setTargetAtTime(audible ? Math.max(0, ch.volume) : 0, now, 0.015);
    if (patch.muted !== undefined) this.applyMixTrim();
    if (patch.pan !== undefined && ch.panner) {
      ch.panner.pan.setTargetAtTime(Math.max(-1, Math.min(1, patch.pan)), now, 0.015);
    }
    if (patch.tone !== undefined) {
      const p = STUDIO_TONES[patch.tone];
      ch.hpf.frequency.setTargetAtTime(p.hpfHz, now, 0.02);
      ch.lowShelf.gain.setTargetAtTime(p.lowGainDb, now, 0.02);
      ch.midPeak.frequency.setTargetAtTime(p.midFreqHz, now, 0.02);
      ch.midPeak.gain.setTargetAtTime(p.midGainDb, now, 0.02);
      ch.highShelf.frequency.setTargetAtTime(p.highFreqHz, now, 0.02);
      ch.highShelf.gain.setTargetAtTime(p.highGainDb, now, 0.02);
      if (ch.roomTap) ch.roomTap.gain.setTargetAtTime(p.roomSend, now, 0.02);
    }
  }

  setLiveSolo(soloId: string | null): void {
    this.soloId = soloId;
    const raw = this.rawCtx;
    if (!raw) return;
    const now = raw.currentTime;
    for (const ch of this.playChannels.values()) {
      const audible = soloId ? ch.id === soloId : !ch.muted;
      ch.gain.gain.setTargetAtTime(audible ? Math.max(0, ch.volume) : 0, now, 0.015);
    }
    this.applyMixTrim();
  }

  getPlayheadS(): number {
    if (!this.playing || !this.rawCtx) return this.playStartProjectS;
    const elapsed = Math.max(0, this.rawCtx.currentTime - this.playStartCtxTime);
    return Math.min(this.playEndProjectS, this.playStartProjectS + elapsed);
  }

  stopPlayback(): void {
    this.playGen++;
    this.playing = false;
    this.onPlaybackEnded = null;
    if (this.playEndTimer !== null) {
      window.clearTimeout(this.playEndTimer);
      this.playEndTimer = null;
    }
    for (const ch of this.playChannels.values()) {
      try { ch.source.stop(); } catch { /* already stopped */ }
      try { ch.source.disconnect(); } catch { /* ignore */ }
      try { ch.gain.disconnect(); } catch { /* ignore */ }
      try { ch.panner?.disconnect(); } catch { /* ignore */ }
      try { ch.roomTap?.disconnect(); } catch { /* ignore */ }
    }
    this.playChannels.clear();
  }

  /** Decode any browser-supported audio file (WAV, MP3, M4A, OGG, WebM) into mono Float32 PCM. */
  async decodeAudioFile(file: File): Promise<{ sampleRate: number; samples: Float32Array }> {
    await this.init();
    const raw = this.rawCtx;
    if (!raw) throw new Error("Audio engine could not start.");
    const arrayBuf = await file.arrayBuffer();
    const decoded = await raw.decodeAudioData(arrayBuf.slice(0));
    const len = decoded.length;
    const mono = new Float32Array(len);
    const chCount = decoded.numberOfChannels;
    for (let c = 0; c < chCount; c++) {
      const data = decoded.getChannelData(c);
      for (let i = 0; i < len; i++) mono[i] += data[i] / chCount;
    }
    return { sampleRate: decoded.sampleRate, samples: mono };
  }

  dispose(): void {
    this.capturing = false;
    this.stopPlayback();
    this.stopClick();
    this.detachInputStream();
    try { this.masterGain?.disconnect(); } catch { /* ignore */ }
    try { this.roomGain?.disconnect(); } catch { /* ignore */ }
    try { this.clickBus?.dispose(); } catch { /* ignore */ }
    this.masterGain = null;
    this.roomGain = null;
    this.clickBus = null;
  }
}
