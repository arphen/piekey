import { afterEach, describe, expect, it, vi } from "vitest";
import { resetAudioVolumeForTests, setAudioVolume } from "../audio/volume";
import { makeVocalWarmthCurve, monoPanTrim, STAGE_RANGE } from "../looper/fxDsp";
import {
  defaultMonitorSettings,
  defaultPedalboardState,
  LiveGuitarRig,
  mergeMonitorPatch,
  mergePedalboardPatch,
  type PedalboardPatch,
} from "../looper/pedalboard";
import {
  buildVocalBoardGraph,
  defaultVocalBoardState,
  mergeVocalBoardPatch,
  printedVocalFx,
  radioBand,
  VOCAL_BOARD_PRESETS,
  warmthGains,
} from "../looper/vocalboard";
import { takeSoundFor, type InternalPart } from "../looper/workspace";

class FakeParam {
  constructor(public value = 0) {}
  setTargetAtTime(v: number) { this.value = v; }
  setValueAtTime(v: number) { this.value = v; }
}
class FakeNode {
  to: unknown[] = [];
  gain = new FakeParam(1);
  frequency = new FakeParam(350);
  Q = new FakeParam(1);
  detune = new FakeParam();
  delayTime = new FakeParam();
  pan = new FakeParam();
  threshold = new FakeParam();
  ratio = new FakeParam();
  knee = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
  fftSize = 256;
  level = 0;
  constructor(readonly kind: string) {}
  connect(n: unknown) { this.to.push(n); return n; }
  disconnect() {}
  start() {}
  stop() {}
  getFloatTimeDomainData(b: Float32Array) { b.fill(this.level); }
}
class FakeContext {
  sampleRate = 48000;
  currentTime = 0;
  state = "running";
  destination = new FakeNode("out");
  nodes: FakeNode[] = [];
  private make(kind: string) { const n = new FakeNode(kind); this.nodes.push(n); return n; }
  createGain = () => this.make("gain");
  createBiquadFilter = () => this.make("filter");
  createWaveShaper = () => this.make("shaper");
  createDelay = () => this.make("delay");
  createOscillator = () => this.make("osc");
  createChannelMerger = () => this.make("merger");
  createChannelSplitter = () => this.make("splitter");
  createDynamicsCompressor = () => this.make("comp");
  createConvolver = () => this.make("conv");
  createAnalyser = () => this.make("analyser");
  createStereoPanner = () => this.make("pan");
  createMediaStreamSource = () => this.make("mic");
  createBuffer(channels: number, length: number) {
    const ch = Array.from({ length: channels }, () => new Float32Array(length));
    return { getChannelData: (i: number) => ch[i] };
  }
  resume = () => Promise.resolve();
  close = () => Promise.resolve();
}

function vocalNodes(patch: Parameters<typeof mergeVocalBoardPatch>[1], toneOnly = false): FakeNode[] {
  const ctx = new FakeContext();
  buildVocalBoardGraph(
    ctx as unknown as BaseAudioContext,
    new FakeNode("in") as unknown as AudioNode,
    ctx.destination as unknown as AudioNode,
    mergeVocalBoardPatch(defaultVocalBoardState(), patch),
    100,
    0,
    toneOnly,
  );
  return ctx.nodes;
}

afterEach(() => {
  resetAudioVolumeForTests();
  vi.unstubAllGlobals();
});

describe("vocal rack", () => {
  it("warms up without a jump at 1 % and without hauling quiet singing up", () => {
    const curve = makeVocalWarmthCurve();
    const through = (x: number, drive: number) => {
      const [pre, post] = warmthGains(drive);
      const at = ((x * pre + 1) / 2) * (curve.length - 1);
      const i = Math.min(curve.length - 2, Math.floor(at));
      return post * (curve[i] + (curve[i + 1] - curve[i]) * (at - i));
    };
    const db = (x: number, drive: number) => 20 * Math.log10(through(x, drive) / x);
    for (const x of [0.01, 0.2, 0.6, 0.95]) {
      expect(Math.abs(db(x, 0))).toBeLessThan(0.5);
      for (let d = 0; d < 100; d++) expect(Math.abs(db(x, d + 1) - db(x, d))).toBeLessThan(0.35);
    }
    expect(db(0.01, 34)).toBeLessThan(2.5);
    expect(db(0.01, 100)).toBeLessThan(6.5);
    // Warmth itself grows: the unevenness of loud peaks
    const uneven = (d: number) => Math.abs(through(0.6, d) + through(-0.6, d)) / through(0.6, d);
    expect(uneven(34)).toBeGreaterThan(uneven(5) * 3);
    expect(warmthGains(100)[0] * STAGE_RANGE).toBeLessThanOrEqual(STAGE_RANGE);
  });

  it("closes the radio filter in small steps", () => {
    for (let r = 0; r < 100; r++) {
      const [low, high] = radioBand(r);
      const [low2, high2] = radioBand(r + 1);
      expect(low2 / low).toBeLessThan(1.2);
      expect(high / high2).toBeLessThan(1.07);
      expect(low2).toBeGreaterThan(low);
    }
    expect(radioBand(82).map(Math.round)).toEqual([581, 3596]); // the Indie Radio preset
  });

  it("bends both doubles by the same few cents", () => {
    const nodes = vocalNodes({ doubler: { on: true, width: 100 }, delay: { on: false } });
    const cents = nodes
      .filter((n) => n.kind === "osc")
      .map((lfo) => 1200 * Math.log2(1 + 2 * Math.PI * lfo.frequency.value * (lfo.to[0] as FakeNode).gain.value));
    expect(cents).toHaveLength(2);
    for (const c of cents) expect(c).toBeCloseTo(9, 1);
  });

  it("prints the tone and hands doubler, echo and reverb to the track, once each", () => {
    const board = VOCAL_BOARD_PRESETS.find((p) => p.id === "vocal-ethereal")!.state;
    const kinds = (toneOnly: boolean) => vocalNodes(board, toneOnly).map((n) => n.kind);
    for (const kind of ["osc", "conv", "delay"]) {
      expect(kinds(false)).toContain(kind);
      expect(kinds(true)).not.toContain(kind);
    }
    const fx = printedVocalFx(board);
    expect(fx).toMatchObject({ drive: 0, comp: 0, air: 0, deEss: 0, lofi: 0, delayDiv: "1/4", delayFeedback: 44, pingPong: true, reverbType: "hall" });
    expect(fx.doubler).toBeGreaterThan(40);
    expect(fx.delay).toBeGreaterThan(30);
    expect(printedVocalFx(board, 0.5).delay).toBeCloseTo(fx.delay / 2, -0.5);
    // A track has no slap time: that one is baked in, and not added again
    const slap = VOCAL_BOARD_PRESETS.find((p) => p.id === "vocal-warm")!.state;
    expect(vocalNodes(slap, true).map((n) => n.kind)).toContain("delay");
    expect(printedVocalFx(slap).delay).toBe(0);
    expect(printedVocalFx({ ...board, enabled: false })).toMatchObject({ doubler: 0, delay: 0, reverb: 0 });
  });
});

describe("guitar board and monitor", () => {
  it("ignores an unknown echo time", () => {
    const patch = { delay: { div: "1/7" } } as unknown as PedalboardPatch;
    expect(mergePedalboardPatch(defaultPedalboardState(), patch).delay.div).toBe("1/8.");
  });

  it("goes back to input 2 when it wakes up, and lets the dry side wait only while blending", () => {
    let ctx!: FakeContext;
    let frame: () => void = () => undefined;
    vi.stubGlobal("window", {
      AudioContext: class extends FakeContext { constructor() { super(); ctx = this as FakeContext; } },
      requestAnimationFrame: (f: () => void) => { frame = f; return 1; },
      cancelAnimationFrame: () => undefined,
      setTimeout: () => 0,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    const rig = new LiveGuitarRig();
    const stream = { getAudioTracks: () => [{ getSettings: () => ({}) }] } as unknown as MediaStream;
    const configure = (fxMix: number) =>
      rig.configure({
        stream,
        active: true,
        muted: false,
        state: mergePedalboardPatch(defaultPedalboardState(), { drive: { on: true } }),
        monitor: mergeMonitorPatch(defaultMonitorSettings(), { rigTarget: "guitar", fxMix }),
        bpm: 100,
        channelMode: "ch2",
        outputId: "",
      });
    configure(100);
    const gains = ctx.nodes.filter((n) => n.kind === "gain");
    const inputs = ctx.nodes.filter((n) => n.kind === "analyser");
    const [direct, waiting] = [gains[5], gains[6]];
    const wait = ctx.nodes.find((n) => n.kind === "delay")!;
    expect(direct.gain.value + waiting.gain.value).toBeCloseTo(0, 6);

    inputs[0].level = 0.1;
    for (let i = 0; i < 20; i++) frame();
    expect([gains[0].gain.value, gains[1].gain.value]).toEqual([1, 0]); // one-channel fallback
    inputs[1].level = 0.1;
    frame();
    expect([gains[0].gain.value, gains[1].gain.value]).toEqual([0, 1]);

    configure(50);
    expect(direct.gain.value).toBe(0);
    expect(waiting.gain.value).toBeCloseTo(Math.SQRT1_2, 3);
    expect(wait.delayTime.value).toBeCloseTo(192 / 48000, 6);
    configure(0);
    expect([direct.gain.value, waiting.gain.value]).toEqual([1, 0]);

    // Follows top-bar Master Volume & Mute, trims mono pan boost, and routes through a post-pan safety ceiling
    const levelGain = gains[8];
    const pan = ctx.nodes.find((n) => n.kind === "pan")!;
    expect((pan.to[0] as FakeNode).kind).toBe("shaper");
    expect(levelGain.gain.value).toBeCloseTo(0.92, 3);
    setAudioVolume({ master: 50 });
    expect(levelGain.gain.value).toBeCloseTo(0.92 * 0.5 ** 1.8, 3);
    setAudioVolume({ muted: true });
    expect(levelGain.gain.value).toBe(0);
    setAudioVolume({ master: 100, muted: false });
    rig.configure({
      stream,
      active: true,
      muted: false,
      state: mergePedalboardPatch(defaultPedalboardState(), { reverb: { on: false } }),
      monitor: mergeMonitorPatch(defaultMonitorSettings(), { rigTarget: "guitar", fxMix: 0, pan: -1 }),
      bpm: 100,
      channelMode: "ch1",
      outputId: "",
    });
    expect(levelGain.gain.value).toBeCloseTo(0.92 * monoPanTrim(-1), 4);
    rig.dispose();
  });

  it("respects explicit guitar rigTarget even when recording from channel 2", () => {
    const part: InternalPart = { id: "part-1", label: "A", name: "Verse", bars: 4, repeats: 1, groove: true, barHistory: [], layers: [] };
    const snap = {
      inputChannel: "ch2" as const,
      monitorSettings: mergeMonitorPatch(defaultMonitorSettings(), { rigTarget: "guitar" }),
      printPedals: true,
      pedalboard: defaultPedalboardState(),
      vocalboard: defaultVocalBoardState(),
    };
    expect(takeSoundFor(snap, 0, part).tone).toBe("clean");
    expect(takeSoundFor({ ...snap, monitorSettings: mergeMonitorPatch(defaultMonitorSettings(), { rigTarget: "auto" }) }, 0, part).tone).toBe("voice");
  });
});
