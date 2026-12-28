// Recording from the microphone or interface, for the looper and the studio alike: on the audio thread, on the
// hardware's own sample clock, with a ScriptProcessor where there are no worklets. Two-input interfaces deliver
// a stereo stream with the guitar on one side; what is recorded is the side that is played.

import { directMonitorGain, subscribeAudioVolume } from "./volume";

export type CaptureChannel = "auto" | "ch1" | "ch2" | "sum";

export interface CaptureKind {
  /** The processor's name in the worklet, one per kind. */
  name: string;
  /** Samples per message to the page. */
  chunk: number;
  /** "auto": how slowly the levels of the two inputs are followed, per block of 128 samples… */
  smooth: number;
  /** …and how much louder the other one has to be to take over. */
  ratio: number;
  /** Source of `class Processor extends Capture`, for a kind that listens for something of its own on the way. */
  processor?: string;
}

/** What the page hears from the worklet. Kinds with a processor of their own send more. */
export type CaptureChunk = { type: "chunk"; startFrame: number; data: Float32Array };

/** Under this neither input decides: between notes hiss alone would, and the next attack came from the wrong one. */
const PICK_FLOOR = 0.002;
const BLOCK = 128;
/** Fast attack smoothing so switching inputs in "auto" catches the first transient instead of chopping 30–50 ms. */
const AUTO_ATTACK_SMOOTH = 0.45;

/** The input to record, block by block. The worklet has the same class in its own language below. */
export class ChannelPicker {
  mode: CaptureChannel = "auto";
  private avg0 = 0;
  private avg1 = 0;
  private pick = 0;
  private prev = 0;
  private mix = new Float32Array(BLOCK);

  constructor(private readonly smooth: number, private readonly ratio: number) {}

  /** The block to record. It may be the picker's own buffer: copy it before the next one. */
  read(ch0: Float32Array, ch1: Float32Array | null): Float32Array {
    const n = ch0.length;
    if (!ch1) this.pick = 0;
    else if (this.mode === "auto") {
      let s0 = 0;
      let s1 = 0;
      for (let i = 0; i < n; i++) { s0 += ch0[i] * ch0[i]; s1 += ch1[i] * ch1[i]; }
      const r0 = Math.sqrt(s0 / n);
      const r1 = Math.sqrt(s1 / n);
      const a0 = r0 > this.avg0 ? AUTO_ATTACK_SMOOTH : this.smooth;
      const a1 = r1 > this.avg1 ? AUTO_ATTACK_SMOOTH : this.smooth;
      this.avg0 = this.avg0 * a0 + r0 * (1 - a0);
      this.avg1 = this.avg1 * a1 + r1 * (1 - a1);
      if (this.avg1 > PICK_FLOOR && this.avg1 > this.avg0 * this.ratio) this.pick = 1;
      else if (this.avg0 > PICK_FLOOR && this.avg0 > this.avg1 * this.ratio) this.pick = 0;
    } else this.pick = this.mode === "ch2" ? 1 : 0; // "auto" goes on from here
    let src = this.pick === 1 && ch1 ? ch1 : ch0;
    if (ch1 && (this.mode === "sum" || this.pick !== this.prev)) {
      if (this.mix.length !== n) this.mix = new Float32Array(n);
      const from = this.prev === 1 ? ch1 : ch0;
      for (let i = 0; i < n; i++) {
        const w = (i + 1) / n; // a short fade between the inputs, so the change is not a click
        this.mix[i] = this.mode === "sum" ? (ch0[i] + ch1[i]) * 0.5 : from[i] * (1 - w) + src[i] * w;
      }
      src = this.mix;
    }
    this.prev = this.pick;
    return src;
  }
}

/** The module that runs on the audio thread. `capture.test.ts` checks its picker against the one above. */
export const captureWorklet = (kind: CaptureKind): string => `
class ChannelPicker {
  constructor() {
    this.mode = "auto";
    this.avg0 = 0; this.avg1 = 0; this.pick = 0; this.prev = 0;
    this.mix = new Float32Array(${BLOCK});
  }
  read(ch0, ch1) {
    const n = ch0.length;
    if (!ch1) this.pick = 0;
    else if (this.mode === "auto") {
      let s0 = 0, s1 = 0;
      for (let i = 0; i < n; i++) { s0 += ch0[i] * ch0[i]; s1 += ch1[i] * ch1[i]; }
      const r0 = Math.sqrt(s0 / n);
      const r1 = Math.sqrt(s1 / n);
      const a0 = r0 > this.avg0 ? ${AUTO_ATTACK_SMOOTH} : ${kind.smooth};
      const a1 = r1 > this.avg1 ? ${AUTO_ATTACK_SMOOTH} : ${kind.smooth};
      this.avg0 = this.avg0 * a0 + r0 * (1 - a0);
      this.avg1 = this.avg1 * a1 + r1 * (1 - a1);
      if (this.avg1 > ${PICK_FLOOR} && this.avg1 > this.avg0 * ${kind.ratio}) this.pick = 1;
      else if (this.avg0 > ${PICK_FLOOR} && this.avg0 > this.avg1 * ${kind.ratio}) this.pick = 0;
    } else this.pick = this.mode === "ch2" ? 1 : 0;
    let src = this.pick === 1 && ch1 ? ch1 : ch0;
    if (ch1 && (this.mode === "sum" || this.pick !== this.prev)) {
      if (this.mix.length !== n) this.mix = new Float32Array(n);
      const from = this.prev === 1 ? ch1 : ch0;
      for (let i = 0; i < n; i++) {
        const w = (i + 1) / n;
        this.mix[i] = this.mode === "sum" ? (ch0[i] + ch1[i]) * 0.5 : from[i] * (1 - w) + src[i] * w;
      }
      src = this.mix;
    }
    this.prev = this.pick;
    return src;
  }
}

class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.picker = new ChannelPicker();
    this.buf = new Float32Array(${kind.chunk});
    this.fill = 0;
    this.startFrame = 0;
    this.nextFrame = 0;
    this.closed = false;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (!m) return;
      if (m.cmd === "channel") this.picker.mode = m.mode || "auto";
      else if (m.cmd === "close") this.closed = true;
      else this.command(m);
    };
  }
  command(m) {}
  listen(frame, recorded, ch0) {}
  process(inputs) {
    if (this.closed) return false;
    const input = inputs[0];
    const ch0 = input && input[0];
    if (!ch0 || ch0.length === 0) return true;
    const ch1 = input.length > 1 && input[1] && input[1].length === ch0.length ? input[1] : null;
    // Chrome sometimes gives a block the number of the one before it. Blocks only ever follow on, so count
    // along for short repeats; if currentFrame jumped far back (clock reset), re-sync instead of drifting.
    const expected = this.nextFrame;
    const frame = currentFrame < expected && expected - currentFrame <= 2048 ? expected : currentFrame;
    // On an audio-thread dropout (forward jump mid-chunk), flush what we have so post-gap samples stay aligned.
    if (this.fill > 0 && frame > expected) {
      const part = this.buf.slice(0, this.fill);
      this.port.postMessage({ type: "chunk", startFrame: this.startFrame, data: part }, [part.buffer]);
      this.fill = 0;
      this.startFrame = frame;
    }
    this.nextFrame = frame + ch0.length;
    const src = this.picker.read(ch0, ch1);
    this.listen(frame, src, ch0);

    if (this.fill === 0) this.startFrame = frame;
    let offset = 0;
    while (offset < src.length) {
      const take = Math.min(this.buf.length - this.fill, src.length - offset);
      this.buf.set(src.subarray(offset, offset + take), this.fill);
      this.fill += take;
      offset += take;
      if (this.fill >= this.buf.length) {
        const out = this.buf;
        this.port.postMessage({ type: "chunk", startFrame: this.startFrame, data: out }, [out.buffer]);
        this.buf = new Float32Array(${kind.chunk});
        this.fill = 0;
        this.startFrame = frame + offset;
      }
    }
    return true;
  }
}
${kind.processor ?? "class Processor extends Capture {}"}
try { registerProcessor("${kind.name}", Processor); } catch (_) {}
`;

const registered = new WeakMap<AudioContext, Set<string>>();

async function register(ctx: AudioContext, kind: CaptureKind): Promise<void> {
  const names = registered.get(ctx) ?? new Set<string>();
  registered.set(ctx, names);
  if (names.has(kind.name)) return;
  const url = URL.createObjectURL(new Blob([captureWorklet(kind)], { type: "application/javascript" }));
  try {
    await ctx.audioWorklet.addModule(url);
    names.add(kind.name);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export interface CaptureListener {
  /** The next samples. `onThread` false: from the ScriptProcessor, so the kind's own processor heard nothing. */
  chunk(startFrame: number, data: Float32Array, onThread: boolean): void;
  /** Whatever else the kind's processor sends. */
  message?(message: { type: string }): void;
  /** A worklet is about to run: the settings it starts with. */
  settings?(): object[];
  /** The input was let go, also right before another is opened. */
  closed?(): void;
}

const drop = (node: AudioNode | null) => { try { node?.disconnect(); } catch { /* it was not connected */ } };

/** One open input: recorded, and heard directly if asked for. */
export class MicCapture {
  private stream: MediaStream | null = null;
  private gen = 0; // bumped by every attach and detach, so an overtaken attach can tell and give up
  private attaching: { stream: MediaStream; done: Promise<boolean> } | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private preGain: GainNode | null = null;
  private node: AudioNode | null = null;
  private worklet: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private monitorGain: GainNode | null = null;
  private monitorEnabled = false;
  private inputBoost = 1;
  private unfollowVolume: (() => void) | null = null;
  private channel: CaptureChannel = "auto";
  private ctx: AudioContext | null = null;

  /** `open` gives the context whose clock the recording runs on, once it is awake. */
  constructor(private readonly kind: CaptureKind, private readonly open: () => Promise<AudioContext | null>, private readonly on: CaptureListener) {}

  /** Tell the kind's processor something. Nothing happens without a worklet. */
  post(message: object): void {
    this.worklet?.port.postMessage(message);
  }

  setChannel(mode: CaptureChannel): void {
    this.channel = mode;
    this.post({ cmd: "channel", mode });
  }

  setMonitor(enabled: boolean): void {
    this.monitorEnabled = enabled;
    this.applyMonitor();
  }

  /** Clean pre-capture float32 gain boost (e.g. +9 dB for quiet raw WebRTC phone mics). */
  setInputBoost(gain: number): void {
    const next = Number.isFinite(gain) ? Math.max(0.25, Math.min(6, gain)) : 1;
    this.inputBoost = next;
    if (this.preGain && this.ctx) {
      this.preGain.gain.setTargetAtTime(next, this.ctx.currentTime, 0.015);
    }
  }

  private monitorLevel(): number {
    return this.monitorEnabled ? directMonitorGain() : 0;
  }

  private applyMonitor(): void {
    if (this.monitorGain && this.ctx) this.monitorGain.gain.setTargetAtTime(this.monitorLevel(), this.ctx.currentTime, 0.015);
  }

  attach(stream: MediaStream | null): Promise<boolean> {
    if (!stream) {
      this.detach();
      return Promise.resolve(false);
    }
    if (this.stream === stream && this.node) return Promise.resolve(true);
    // Opening takes a moment and is asked for from several places. Two captures at once would write
    // alternating slices of two differently delayed recordings into the same take.
    if (this.attaching?.stream === stream) return this.attaching.done;
    const job = { stream, done: this.start(stream) };
    this.attaching = job;
    void job.done.catch(() => undefined).then(() => {
      if (this.attaching === job) this.attaching = null;
    });
    return job.done;
  }

  private async start(stream: MediaStream): Promise<boolean> {
    this.detach();
    const gen = this.gen;
    const ctx = await this.open();
    if (!ctx || gen !== this.gen) return false;

    this.ctx = ctx;
    this.stream = stream;
    const source = this.source = ctx.createMediaStreamSource(stream);
    const preGain = this.preGain = ctx.createGain();
    preGain.gain.value = this.inputBoost;
    source.connect(preGain);
    const sink = this.sink = ctx.createGain();
    sink.gain.value = 0;
    sink.connect(ctx.destination);

    // Hearing the input directly is off unless asked for: over speakers it feeds back
    const monitor = this.monitorGain = ctx.createGain();
    monitor.gain.value = this.monitorLevel();
    preGain.connect(monitor);
    monitor.connect(ctx.destination);
    this.unfollowVolume = subscribeAudioVolume(() => this.applyMonitor());

    let node: AudioNode | null = null;
    if (ctx.audioWorklet && typeof AudioWorkletNode !== "undefined") {
      try {
        await register(ctx, this.kind);
        if (gen !== this.gen) return false; // detached or replaced meanwhile
        node = this.worklet = this.openWorklet(ctx);
      } catch { /* the older way below */ }
    }
    if (gen !== this.gen) return false; // also when the worklet failed to load after being replaced
    if (!node && typeof ctx.createScriptProcessor === "function") node = this.openScriptProcessor(ctx);
    if (!node) return false;
    preGain.connect(node);
    node.connect(sink);
    this.node = node;
    return true;
  }

  private openWorklet(ctx: AudioContext): AudioWorkletNode {
    const node = new AudioWorkletNode(ctx, this.kind.name, { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: "explicit" });
    for (const message of [{ cmd: "channel", mode: this.channel }, ...this.on.settings?.() ?? []]) node.port.postMessage(message);
    node.port.onmessage = (event: MessageEvent<{ type: string }>) => {
      const message = event.data;
      if (message?.type === "chunk") {
        const { startFrame, data } = message as CaptureChunk;
        this.on.chunk(startFrame, data, true);
      } else if (message) this.on.message?.(message);
    };
    return node;
  }

  private openScriptProcessor(ctx: AudioContext): AudioNode {
    const node = ctx.createScriptProcessor(2048, 2, 1);
    const picker = new ChannelPicker(this.kind.smooth, this.kind.ratio);
    let nextFrame: number | null = null;
    node.onaudioprocess = ({ inputBuffer }) => {
      const ch0 = inputBuffer.getChannelData(0);
      const ch1 = inputBuffer.numberOfChannels > 1 ? inputBuffer.getChannelData(1) : null;
      picker.mode = this.channel;
      const out = new Float32Array(ch0.length);
      for (let i = 0; i < out.length; i += BLOCK) out.set(picker.read(ch0.subarray(i, i + BLOCK), ch1?.subarray(i, i + BLOCK) ?? null), i);
      const clockFrame = Math.round(ctx.currentTime * ctx.sampleRate) - out.length;
      const startFrame = nextFrame === null || Math.abs(clockFrame - nextFrame) > 4096 ? clockFrame : nextFrame;
      nextFrame = startFrame + out.length;
      this.on.chunk(startFrame, out, false);
    };
    return node;
  }

  detach(): void {
    this.gen++;
    this.attaching = null;
    this.unfollowVolume?.();
    this.unfollowVolume = null;
    if (this.worklet) {
      this.worklet.port.onmessage = null;
      this.post({ cmd: "close" }); // it would keep running unheard otherwise
    } else if (this.node && "onaudioprocess" in this.node) (this.node as ScriptProcessorNode).onaudioprocess = null;
    for (const node of [this.source, this.preGain, this.node, this.sink, this.monitorGain]) drop(node);
    this.source = null;
    this.preGain = null;
    this.node = null;
    this.worklet = null;
    this.sink = null;
    this.monitorGain = null;
    this.stream = null;
    this.on.closed?.();
  }
}
