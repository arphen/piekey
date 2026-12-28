// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Enough of an audio context to see what is wired up, started and set. */
const audio = vi.hoisted(() => {
  const param = (value = 0) => {
    const p = {
      value,
      setTargetAtTime: (v: number) => { p.value = v; },
      setValueAtTime: (v: number) => { p.value = v; },
      linearRampToValueAtTime: () => undefined,
      cancelScheduledValues: () => undefined,
    };
    return p;
  };
  const started: { when: number; offset: number }[] = [];
  const buses: { value: number }[] = [];
  const node = () => {
    const n: Record<string, unknown> = {
      connect: (to: unknown) => to,
      disconnect: () => undefined,
      start: (when: number, offset = 0) => { started.push({ when, offset }); },
      stop: () => undefined,
    };
    for (const k of ["gain", "frequency", "Q", "pan", "delayTime", "detune", "playbackRate"]) n[k] = param(1);
    return n;
  };
  const buffer = (_ch: number, length: number, sampleRate: number) => {
    const data = new Float32Array(length);
    return { length, sampleRate, duration: length / sampleRate, getChannelData: () => data };
  };
  const ctx = {
    currentTime: 1,
    sampleRate: 48000,
    state: "running",
    destination: {},
    resume: vi.fn(async () => undefined),
    createBuffer: buffer,
    createMediaStreamSource: node,
    audioWorklet: { addModule: () => new Promise((r) => setTimeout(r, 5)) },
    ...Object.fromEntries(
      ["Gain", "BiquadFilter", "StereoPanner", "BufferSource", "WaveShaper", "Delay", "Convolver", "Oscillator", "ChannelMerger", "ConstantSource"].map((k) => [`create${k}`, node]),
    ),
  };
  return { ctx, started, buses };
});

vi.mock("tone", () => ({
  start: async () => undefined,
  getContext: () => ({ rawContext: audio.ctx }),
  getDestination: () => ({}),
  connect: () => undefined,
  Volume: class {
    volume: { value: number };
    constructor(value: number) {
      this.volume = { value };
      audio.buses.push(this.volume);
    }
    toDestination() { return this; }
    dispose() { /* nothing to free */ }
  },
}));
vi.mock("../audio/context", () => ({ ensureAudio: vi.fn() }));

import { BASE_MAKEUP_DB, resetAudioVolumeForTests, setAudioVolume } from "../audio/volume";
import { LooperAudioEngine } from "../looper/engine";
import { defaultLayerFx } from "../looper/presets";
import { renderProjectMix } from "../studio/encode";
import { captureWorklet } from "../audio/capture";
import { StudioAudioEngine, STUDIO_CAPTURE, type StudioTrackPlayback } from "../studio/engine";
import type { StudioRecordingMeta } from "../studio/model";

const SR = 48000;
type Gain = { gain: { value: number } };
interface Insides {
  masterGain: Gain;
  capture: { monitorGain: Gain };
  input: { monitorGain: Gain };
  ingestChunk(startFrame: number, data: Float32Array): void;
}
const inside = (e: StudioAudioEngine | LooperAudioEngine) => e as unknown as Insides;
const track = (id: string, patch: Partial<StudioTrackPlayback> = {}): StudioTrackPlayback => ({
  id, samples: new Float32Array(SR).fill(0.1), sampleRate: SR, offsetS: 0, volume: 1, pan: 0, tone: "raw", muted: false, ...patch,
});

const worklets: unknown[] = [];
beforeEach(() => {
  localStorage.clear();
  resetAudioVolumeForTests();
  audio.ctx.currentTime = 1;
  audio.ctx.state = "running";
  audio.ctx.resume.mockClear();
  audio.started.length = 0;
  audio.buses.length = 0;
  worklets.length = 0;
  vi.stubGlobal("AudioWorkletNode", class {
    port = { onmessage: null, postMessage: vi.fn() };
    connect = vi.fn();
    disconnect = vi.fn();
    constructor() { worklets.push(this); }
  });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
});
afterEach(() => vi.unstubAllGlobals());

describe("studio playback", () => {
  it("plays one track at its recorded level, stacks gently, and has its click on the click balance", async () => {
    const e = new StudioAudioEngine();
    await e.init();
    setAudioVolume({ band: 0 });
    expect(audio.buses[0].value).toBe(-4);
    setAudioVolume({ click: 0 });
    expect(audio.buses[0].value).toBe(-Infinity);

    await e.startPlayback([track("a"), track("b", { muted: true })], 0, 1, null, () => undefined);
    expect(inside(e).masterGain.gain.value * 10 ** (BASE_MAKEUP_DB / 20)).toBeCloseTo(1, 5);
    e.updateLiveTrack("b", { muted: false });
    expect(inside(e).masterGain.gain.value * 10 ** (BASE_MAKEUP_DB / 20)).toBeCloseTo(1 / Math.sqrt(1.35), 5);
    e.dispose();
  });

  it("starts nothing when stopped while still opening", async () => {
    const e = new StudioAudioEngine();
    const starting = e.startPlayback([track("a")], 0, 1, null, () => undefined);
    e.stopPlayback();
    await starting;
    expect(audio.started).toHaveLength(0);
    e.dispose();
  });

  it("starts all tracks together however long they took to build", async () => {
    const e = new StudioAudioEngine();
    await e.init();
    const make = audio.ctx.createBuffer;
    audio.ctx.createBuffer = (...args) => { audio.ctx.currentTime += 0.03; return make(...args); };
    await e.startPlayback([track("a"), track("b")], 0, 1, null, () => undefined);
    audio.ctx.createBuffer = make;
    expect(audio.started[0].when).toBeGreaterThan(audio.ctx.currentTime);
    expect(audio.started[1].when).toBe(audio.started[0].when);
    e.dispose();
  });
});

describe("studio takes", () => {
  it("opens one capture for the room and Record together, none once detached", async () => {
    const e = new StudioAudioEngine();
    const stream = {} as MediaStream;
    expect(await Promise.all([e.attachInputStream(stream), e.attachInputStream(stream)])).toEqual([true, true]);
    expect(worklets).toHaveLength(1);
    const other = e.attachInputStream({} as MediaStream);
    e.detachInputStream();
    expect(await other).toBe(false);
    expect(worklets).toHaveLength(1);
  });

  it("cuts an overdub to where the tracks under it started", async () => {
    const e = new StudioAudioEngine();
    await e.init();
    e.estimatedRoundTripS = () => 0.1;
    e.beginCapture();
    inside(e).ingestChunk(SR, new Float32Array(1024)); // recording from 1.0 s on
    audio.ctx.currentTime = 1.2; // the tracks took a while to load
    await e.startPlayback([track("a")], 0, 1, null, () => undefined);
    const playedAt = Math.round(audio.started[0].when * SR) + 0.1 * SR;
    for (let f = SR + 1024; f < SR * 2; f += 1024) {
      inside(e).ingestChunk(f, Float32Array.from({ length: 1024 }, (_, i) => (f + i === playedAt ? 1 : 0)));
    }
    expect(e.finishCapture(true).samples[0]).toBe(1);
    e.dispose();
  });

  it("pads mid-take audio-thread dropout gaps so post-dropout audio stays aligned", async () => {
    const e = new StudioAudioEngine();
    await e.init();
    e.beginCapture();
    inside(e).ingestChunk(1000, new Float32Array(512).fill(0.25));
    // Simulate a 256-sample forward jump flushed by the capture worklet on dropout.
    inside(e).ingestChunk(1768, new Float32Array(512).fill(0.5));
    const take = e.finishCapture(false);
    expect(take.samples.length).toBe(1280);
    expect(take.samples[511]).toBe(0.25);
    expect(take.samples[512]).toBe(0);
    expect(take.samples[767]).toBe(0);
    expect(take.samples[768]).toBe(0.5);
    e.dispose();
  });

  it("numbers its blocks in a row and lets hiss alone not change the channel", () => {
    type Processor = { process(inputs: Float32Array[][]): boolean };
    const sent: { startFrame: number; data: Float32Array }[] = [];
    const scope: { currentFrame: number; made: (new () => Processor) | null } = { currentFrame: 0, made: null };
    class Base { port = { onmessage: null, postMessage: (m: (typeof sent)[number]) => sent.push(m) }; }
    const load = new Function("scope", "AudioWorkletProcessor", "registerProcessor", `with (scope) { ${captureWorklet(STUDIO_CAPTURE)} }`);
    load(scope, Base, (_: string, made: new () => Processor) => { scope.made = made; });
    const p = new scope.made!();
    for (let b = 0; b < 48; b++) {
      scope.currentFrame = b % 5 === 3 ? (b - 1) * 128 : b * 128; // Chrome repeats a number now and then
      const playing = b < 8 || b >= 32;
      p.process([[new Float32Array(128).fill(playing ? 0.3 : 0.0001), new Float32Array(128).fill(0.0004)]]);
    }
    expect(sent.map((m) => m.startFrame)).toEqual(sent.map((_, i) => i * 1024));
    expect(sent[4].data[0]).toBeCloseTo(0.3); // the note after the rest, from its first sample
  });
});

describe("live monitoring and waking up", () => {
  it.each([["studio", () => new StudioAudioEngine()], ["looper", () => new LooperAudioEngine()]] as const)(
    "%s: follows master volume and mute, never past full scale",
    async (_name, make) => {
      const e = make();
      e.setMonitor(true);
      await e.attachInputStream({} as MediaStream);
      const level = () => (_name === "studio" ? inside(e).input : inside(e).capture).monitorGain.gain.value;
      expect(level()).toBeCloseTo(1, 5); // as loud as a take of it plays back
      expect(inside(e).masterGain.gain.value * 10 ** (BASE_MAKEUP_DB / 20)).toBeCloseTo(1, 5);
      setAudioVolume({ master: 50 });
      expect(level()).toBeCloseTo(0.5 ** 1.8, 5);
      setAudioVolume({ master: 200 });
      expect(level()).toBe(1);
      setAudioVolume({ muted: true });
      expect(level()).toBe(0);
      e.dispose();
    },
  );

  it.each([["studio", () => new StudioAudioEngine()], ["looper", () => new LooperAudioEngine()]] as const)(
    "%s: wakes a context that iOS interrupted",
    async (_name, make) => {
      audio.ctx.state = "interrupted";
      audio.ctx.resume.mockRejectedValueOnce(new Error("still on the phone"));
      const e = make();
      await e.init();
      expect(audio.ctx.resume).toHaveBeenCalledTimes(1);
      e.dispose();
    },
  );
});

describe("looper tracks with drive", () => {
  it("go in early by what the drive takes, also when it is switched on while playing", async () => {
    const e = new LooperAudioEngine();
    await e.init();
    const dry = defaultLayerFx("clean");
    const layer = (id: string, drive: number) => ({ id, samples: new Float32Array(SR), volume: 1, pan: 0, tone: "clean" as const, muted: false, fx: { ...dry, drive } });
    const opts = { bpm: 240, beatsPerBar: 4, totalBeats: 4, loopSamples: SR };
    e.loadPartLayers([layer("dry", 0), layer("hot", 40)], opts);
    const { cycleStartFrame } = e.startTransport(opts);
    // the drums start after them
    expect(audio.started.slice(0, 2).map((s) => Math.round(s.when * SR) - cycleStartFrame)).toEqual([0, -192]);

    audio.ctx.currentTime = 1.5;
    e.updateLayerMix("dry", { fx: { drive: 40 } });
    const moved = audio.started[audio.started.length - 1];
    expect(Math.round((moved.offset - moved.when) * SR)).toBe(192 - cycleStartFrame);
    e.dispose();
  });
});

describe("studio export", () => {
  const peakOf = async (n: number, tone: "raw" | "room", pan = 0) => {
    const samples = Float32Array.from({ length: SR }, (_, i) => 0.2 * Math.sin((2 * Math.PI * 1000 * i) / SR));
    const tracks = Array.from({ length: n }, (_, i) => ({ ...track(`t${i}`, { tone, pan }), name: "", createdAt: 0, durationS: 1, peaks: [] }));
    const meta: StudioRecordingMeta = { id: "r", title: "", createdAt: 0, updatedAt: 0, sampleRate: SR, durationS: 1, trimStartS: 0, trimEndS: 1, normalize: false, bpm: null, tracks };
    const mix = await renderProjectMix(meta, new Map(tracks.map((t) => [t.id, { sampleRate: SR, samples }])));
    return {
      left: mix.left.reduce((m, v) => Math.max(m, Math.abs(v)), 0),
      right: mix.right ? mix.right.reduce((m, v) => Math.max(m, Math.abs(v)), 0) : 0,
    };
  };
  it("has playback's levels: full in the middle, 0 dB hard-panned, turned down gently as tracks stack", async () => {
    const one = (await peakOf(1, "raw")).left;
    expect(one).toBeCloseTo(0.2, 2);
    expect((await peakOf(1, "room")).left / one).toBeGreaterThan(0.95); // a stereo file is no quieter
    const hardLeft = await peakOf(1, "raw", -1);
    expect(hardLeft.left / one).toBeCloseTo(1, 2); // never +6 dB stereo-upmix boost on hard pan
    expect(hardLeft.right).toBeCloseTo(0, 4);
    expect((await peakOf(2, "raw")).left / one).toBeCloseTo(2 / Math.sqrt(1.35), 2);
  });
});
