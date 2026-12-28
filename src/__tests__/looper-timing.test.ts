// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setInputSetup, setOutputSetup } from "../audio/setup";
import { blendDryWet, cleanRawLoopTake, dampPhoneTapThumps, fitLooperRoundTripMs, loopFromSecondPass, wrapLoopBuffer } from "../looper/dsp";
import { LooperAudioEngine } from "../looper/engine";
import { monoPanTrim } from "../looper/fxDsp";
import { LoopClock } from "../looper/loopClock";
import { loadLooperRoundTripMs, resolveDynamicBarCut, saveLooperRoundTripMs } from "../looper/presets";
import { isWirelessInput } from "../looper/switchDetector";
import { Tuner } from "../looper/tuner";
import { captureWorklet } from "../audio/capture";
import { LOOPER_CAPTURE } from "../looper/loopCapture";

const SR = 48000;
const ms = (v: number) => Math.round((v / 1000) * SR);

function pluck(buf: Float32Array, at: number, amp = 0.4): void {
  for (let i = 0; i < ms(300) && at + i < buf.length; i++) {
    buf[at + i] += amp * Math.exp(-i / ms(60)) * Math.sin((2 * Math.PI * 330 * i) / SR + 0.6);
  }
}
const peak = (x: Float32Array) => x.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

describe("looper takes on the beat", () => {
  const pre = ms(80);
  const len = SR * 2;

  it("does not lay the next round's first note over the loop's own", () => {
    for (const late of [-15, 0, 18]) {
      const captured = new Float32Array(pre + len + ms(350));
      for (let b = 0; b < 4; b++) pluck(captured, pre + (b * len) / 4);
      const alone = peak(captured.subarray(pre, pre + ms(100)));
      pluck(captured, pre + len + ms(late)); // playing on
      const loop = wrapLoopBuffer(captured, SR, pre, len);
      expect(peak(loop.subarray(0, ms(100)))).toBeLessThan(alone * 1.15);
      expect(peak(loop.subarray(len - ms(20)))).toBeLessThan(alone * 0.3);
    }
  });

  it("keeps the attack of a first note picked early, at the end of the loop", () => {
    const captured = new Float32Array(pre + len + ms(350));
    pluck(captured, pre - ms(20));
    pluck(captured, pre + len / 2);
    const loop = wrapLoopBuffer(captured, SR, pre, len);
    expect(peak(loop.subarray(len - ms(20)))).toBeGreaterThan(0.3);
    expect(Math.abs(loop[len - 1] - loop[0])).toBeLessThan(0.05);
  });

  it("filters a take and joins a printed one without a step at the loop point", () => {
    const tone = Float32Array.from({ length: SR }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 80 * i) / SR + 1));
    const steepest = (0.5 * 2 * Math.PI * 80) / SR;
    const clean = cleanRawLoopTake(tone, SR);
    expect(Math.abs(clean[0] - clean[SR - 1])).toBeLessThan(steepest * 1.2);

    const late = 288;
    const twice = Float32Array.from({ length: SR * 2 + late }, (_, i) => (i < late ? 0 : tone[(i - late) % SR]));
    const joined = loopFromSecondPass(twice, SR, late, SR);
    expect(joined[500]).toBeCloseTo(tone[500], 5);
    expect(joined[SR - 1]).toBeCloseTo(tone[SR - 1], 5);
  });
});

interface EngineInsides {
  clock: { bpm: number };
  nativeCtx: unknown;
  init(): Promise<number>;
  ingestChunk(startFrame: number, data: Float32Array, onThread: boolean): void;
}
const inside = (engine: LooperAudioEngine) => engine as unknown as EngineInsides;

describe("looper engine", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens one capture however often it is asked while opening", async () => {
    const node = () => ({ connect: vi.fn(), disconnect: vi.fn(), gain: { value: 0 } });
    const worklets: { port: { onmessage: unknown; postMessage: ReturnType<typeof vi.fn> } }[] = [];
    vi.stubGlobal("AudioWorkletNode", class {
      port = { onmessage: null, postMessage: vi.fn() };
      connect = vi.fn();
      disconnect = vi.fn();
      constructor() { worklets.push(this); }
    });
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => undefined }));
    const engine = new LooperAudioEngine();
    inside(engine).init = async () => SR;
    inside(engine).nativeCtx = {
      sampleRate: SR,
      destination: node(),
      createGain: node,
      createMediaStreamSource: node,
      audioWorklet: { addModule: () => new Promise((r) => setTimeout(r, 5)) },
    };
    const stream = {} as MediaStream;
    expect(await Promise.all([engine.attachInputStream(stream), engine.attachInputStream(stream)])).toEqual([true, true]);
    expect(worklets).toHaveLength(1);

    // Unplugged while opening: nothing may be left recording
    const other = engine.attachInputStream({} as MediaStream);
    engine.detachInputStream();
    expect(await other).toBe(false);
    expect(worklets).toHaveLength(1);
  });

  it("keeps a finished take's audio while the next one is armed", () => {
    const engine = new LooperAudioEngine();
    const feed = (from: number, to: number) => {
      for (let f = from; f < to; f += 2048) inside(engine).ingestChunk(f, new Float32Array(2048).fill(0.5), true);
    };
    engine.beginCaptureRetention(0);
    feed(0, SR * 8);
    engine.holdCapture(0, 3);
    engine.endCaptureRetention();
    engine.beginCaptureRetention(SR * 10);
    feed(Math.ceil((SR * 8) / 2048) * 2048, SR * 9);
    expect(engine.extractFrames(100, 10)).toEqual(new Float32Array(10).fill(0.5));
  });

  it("runs the drums at the loop's real tempo, not the rounded one shown", () => {
    const engine = new LooperAudioEngine();
    const loopSamples = Math.round(10.3 * SR); // 4 bars at 93.2
    engine.loadPartLayers([], { bpm: 93, beatsPerBar: 4, totalBeats: 16, loopSamples });
    expect((16 * 60) / inside(engine).clock.bpm).toBeCloseTo(loopSamples / SR, 6);
  });

  it("shifts drummer steps by the loop's real fractional tempo on part switch, not the rounded UI BPM", () => {
    const clock = new LoopClock();
    const loopSamples = Math.round(10.3 * SR); // 4 bars at ~93.204 BPM (UI shows 93)
    clock.start({ bpm: 93, beatsPerBar: 4, totalBeats: 16, loopSamples }, 0, 0, SR, 0);
    // After 8 cycles (256 eighth-note steps), switching to a 4-bar Part B must shift by exactly 256 steps
    const boundaryS = (8 * loopSamples) / SR;
    const steps = clock.moveTo({ bpm: 93, beatsPerBar: 4, totalBeats: 16, loopSamples }, boundaryS, SR);
    expect(steps).toBe(256);
  });

  it("remembers looper round-trip calibration per hardware setup without overwriting other devices", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    setInputSetup({ deviceId: "scarlett", sampleRate: 48000 });
    setOutputSetup("headphones");
    saveLooperRoundTripMs(52);
    setInputSetup({ deviceId: "builtin", sampleRate: 48000 });
    setOutputSetup("");
    saveLooperRoundTripMs(118);
    expect(loadLooperRoundTripMs()).toBe(118);
    setInputSetup({ deviceId: "scarlett", sampleRate: 48000 });
    setOutputSetup("headphones");
    expect(loadLooperRoundTripMs()).toBe(52);
  });

  it("keeps constant power across pan for mono tracks and preserves print headroom", () => {
    for (const pan of [-1, -0.8, -0.5, 0, 0.5, 0.8, 1]) {
      const a = ((pan <= 0 ? pan + 1 : pan) * Math.PI) / 2;
      const l = (pan <= 0 ? 1 + Math.cos(a) : Math.cos(a)) * monoPanTrim(pan);
      const r = (pan <= 0 ? Math.sin(a) : 1 + Math.sin(a)) * monoPanTrim(pan);
      expect(l * l + r * r).toBeCloseTo(2, 5);
    }
    const hot = new Float32Array(SR).fill(0);
    for (let i = 0; i < SR; i++) hot[i] = 0.6 * Math.sin((2 * Math.PI * 220 * i) / SR);
    const unlimited = cleanRawLoopTake(hot, SR, 12, true, false);
    expect(peak(unlimited)).toBeGreaterThan(2.0);
    const equalPowerHalf = blendDryWet(new Float32Array([0.4]), new Float32Array([0.4]), 50, 0.92, true);
    expect(equalPowerHalf[0]).toBeCloseTo(0.4 * Math.SQRT2, 4);
  });

  it("calibrates high-latency wireless/Continuity iPhone mics up to 600 ms and snaps Beat 4 clicks forward", () => {
    expect(isWirelessInput("iPhone Microphone")).toBe(true);
    expect(isWirelessInput("Continuity Camera Microphone")).toBe(true);
    expect(isWirelessInput("Scarlett 2i2 USB")).toBe(false);
    expect(resolveDynamicBarCut(15.1, 4)).toBe(4); // clicking Loop on Beat 4.1 finishes Bar 4

    // 75 BPM (800 ms/beat) with a 420 ms wireless Continuity mic round-trip
    const spb = 60 / 75;
    const clickFrames = Array.from({ length: 10 }, (_, i) => Math.round((0.12 + i * spb) * SR));
    const captured = new Float32Array(Math.round((10 * spb + 0.7) * SR));
    const rtSamples = Math.round(0.42 * SR);
    for (const cf of clickFrames) pluck(captured, cf + rtSamples, 0.6);
    const fit = fitLooperRoundTripMs(captured, SR, clickFrames);
    expect(fit).not.toBeNull();
    expect(Math.abs(fit!.roundTripMs - 420)).toBeLessThanOrEqual(12);

    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    setInputSetup({ deviceId: "iphone-mic", sampleRate: SR });
    setOutputSetup("");
    saveLooperRoundTripMs(fit!.roundTripMs);
    expect(loadLooperRoundTripMs()).toBe(fit!.roundTripMs);
  });
});

describe("background autotune", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("drops a waiting request when a newer one for the same track arrives", async () => {
    const sent: { serial: number; samples: Float32Array }[] = [];
    let worker: { onmessage: ((e: unknown) => void) | null } | null = null;
    vi.stubGlobal("Worker", class {
      onmessage: ((e: unknown) => void) | null = null;
      onerror = null;
      constructor() { worker = this; }
      postMessage(m: { serial: number; samples: Float32Array }) { sent.push(m); }
      terminate() { /* nothing to stop */ }
    });
    const reply = () => worker?.onmessage?.({ data: sent[sent.length - 1] });
    const tuner = new Tuner();
    const settings = { amount: 50, key: 0, scale: "major" as const };
    const take = (v: number) => new Float32Array(4).fill(v);
    const a = tuner.tune("a", take(1), SR, settings);
    const older = tuner.tune("b", take(2), SR, settings);
    const newer = tuner.tune("b", take(3), SR, settings);
    expect(await older).toBeNull();
    reply();
    expect(await a).toEqual(take(1));
    reply();
    expect(await newer).toEqual(take(3));
    expect(sent).toHaveLength(2);
  });
});

describe("the recorder on the audio thread", () => {
  it("files every block where it belongs when the browser repeats a block's number", () => {
    const run = (labels: (block: number) => number) => {
      const chunks: { startFrame: number; data: Float32Array }[] = [];
      const scope: { currentFrame: number; Recorder?: new () => { process(inputs: Float32Array[][]): boolean } } = { currentFrame: 0 };
      class Processor { port = { onmessage: null, postMessage: (m: { type: string; startFrame: number; data: Float32Array }) => { if (m.type === "chunk") chunks.push(m); } }; }
      new Function("scope", "AudioWorkletProcessor", "registerProcessor", "sampleRate", `with (scope) {${captureWorklet(LOOPER_CAPTURE)}}`)(
        scope, Processor, (_: string, C: typeof scope.Recorder) => { scope.Recorder = C; }, SR);
      const recorder = new scope.Recorder!();
      for (let b = 0; b < 64; b++) {
        scope.currentFrame = labels(b) * 128;
        recorder.process([[Float32Array.from({ length: 128 }, (_, i) => b * 128 + i)]]);
      }
      return chunks.map((c) => [c.startFrame, c.data[0], c.data.length]);
    };
    const whole = [0, 1, 2, 3].map((k) => [k * 2048, k * 2048, 2048]);
    expect(run((b) => b)).toEqual(whole);
    expect(run((b) => (b % 16 === 0 && b ? b - 1 : b))).toEqual(whole); // on a chunk's first block
    expect(run((b) => (b >= 31 && b <= 33 ? 30 : b))).toEqual(whole);
  });

  it("conditions flat-on-guitar takes (cutting sub-60 Hz rumble & 185 Hz boom while keeping presence) and damps phone tap thumps", () => {
    const sine = (hz: number, amp = 0.25) =>
      Float32Array.from({ length: SR }, (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / SR));
    const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

    const rumbleRoom = rms(cleanRawLoopTake(sine(50), SR, 0, true, true, false));
    const rumbleGuitar = rms(cleanRawLoopTake(sine(50), SR, 0, true, true, true));
    expect(rumbleGuitar).toBeLessThan(rumbleRoom * 0.45); // steep 24 dB/oct 92 Hz cut

    const boomRoom = rms(cleanRawLoopTake(sine(185), SR, 0, true, true, false));
    const boomGuitar = rms(cleanRawLoopTake(sine(185), SR, 0, true, true, true));
    expect(boomGuitar).toBeLessThan(boomRoom * 0.72); // ~-4 dB contact boom dip

    const airRoom = rms(cleanRawLoopTake(sine(4500), SR, 0, true, true, false));
    const airGuitar = rms(cleanRawLoopTake(sine(4500), SR, 0, true, true, true));
    expect(airGuitar).toBeGreaterThan(airRoom * 1.15); // off-axis treble recovery

    // Tap thump dampener: removes a 90 Hz wooden tap thud while leaving a ringing 880 Hz note intact.
    const tapAt = ms(500);
    const thump = new Float32Array(SR);
    const note = sine(880, 0.2);
    for (let i = 0; i < ms(40); i++) {
      thump[tapAt - ms(5) + i] = 0.5 * Math.sin((2 * Math.PI * 90 * i) / SR);
    }
    const dampedThump = dampPhoneTapThumps(thump, SR, [tapAt]);
    const dampedNote = dampPhoneTapThumps(note, SR, [tapAt]);
    expect(rms(dampedThump.subarray(tapAt - ms(10), tapAt + ms(40)))).toBeLessThan(
      rms(thump.subarray(tapAt - ms(10), tapAt + ms(40))) * 0.3,
    );
    expect(rms(dampedNote.subarray(tapAt - ms(10), tapAt + ms(40)))).toBeGreaterThan(
      rms(note.subarray(tapAt - ms(10), tapAt + ms(40))) * 0.85,
    );
  });

  it("lifts quiet wireless takes with clean auto-level makeup while leaving silence alone", () => {
    const quietTone = Float32Array.from({ length: SR }, (_, i) => 0.06 * Math.sin((2 * Math.PI * 440 * i) / SR));
    const lifted = cleanRawLoopTake(quietTone, SR, 0, true, true, false, true);
    // Capped at 4x (+12 dB) so a 0.06 peak rises to ~0.24 without clipping
    expect(peak(lifted)).toBeGreaterThan(0.2);
    expect(peak(lifted)).toBeLessThan(0.3);

    const floorNoise = Float32Array.from({ length: SR }, (_, i) => 0.004 * Math.sin((2 * Math.PI * 440 * i) / SR));
    const silent = cleanRawLoopTake(floorNoise, SR, 0, true, true, false, true);
    expect(peak(silent)).toBeLessThan(0.01);
  });
});
