// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PlayerApi, Tune } from "../core/contract";

// Starting, stopping and re-routing the shared audio, on a stand-in for Tone and the browser.

interface Src { started?: number; stopped?: number; onended: (() => void) | null }
const h = vi.hoisted(() => ({
  now: 10,
  state: "running",
  srcs: [] as unknown[],
  gains: [] as { gain: { value: number }; live: boolean }[],
  wired: [] as unknown[][],
  dest: { kind: "destination", volume: { value: 0 }, chain: vi.fn(), input: {} },
  start: vi.fn(async () => undefined),
  transport: { PPQ: 192, bpm: { value: 70 }, position: "", start: vi.fn(), stop: vi.fn(), cancel: vi.fn(), schedule: vi.fn() },
  contexts: 0,
  failNodes: 0,
  raw: null as unknown,
}));

vi.mock("tone", () => {
  class Node {
    volume = { value: 0, rampTo() {} };
    constructor() { if (h.failNodes > 0) { h.failNodes--; throw new Error("no audio just now"); } }
    toDestination() { return this; }
    dispose() {}
  }
  return {
    getContext: () => ({ rawContext: h.raw, state: h.state, resume: async () => undefined }),
    setContext: vi.fn(),
    Context: class { constructor() { h.contexts++; } },
    getDestination: () => h.dest,
    getTransport: () => h.transport,
    connect: (...pair: unknown[]) => h.wired.push(pair),
    start: h.start,
    Volume: Node, Filter: Node, Compressor: Node, Gain: Node, WaveShaper: Node,
  };
});

const param = (value = 1) => ({ value, setValueAtTime() {}, setTargetAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, cancelScheduledValues() {} });
function makeRaw(extra: Record<string, unknown> = {}) {
  const raw: Record<string, unknown> = {
    sampleRate: 8000,
    get currentTime() { return h.now; },
    get state() { return h.state; },
    createBuffer: (_c: number, length: number, sampleRate: number) => ({ numberOfChannels: 1, length, sampleRate, duration: length / sampleRate, getChannelData: () => new Float32Array(length) }),
    createBufferSource() {
      const src: Src & Record<string, unknown> = { onended: null, playbackRate: param(), connect() {}, start: (t: number) => { src.started = t; }, stop: (t: number) => { src.stopped = t; } };
      h.srcs.push(src);
      return src;
    },
    createGain() {
      const node = { gain: param(), live: true, context: raw, connect() {}, disconnect: () => { node.live = false; } };
      h.gains.push(node);
      return node;
    },
    ...extra,
  };
  return raw;
}
const srcs = () => h.srcs as Src[];

beforeEach(() => {
  vi.resetModules();
  Object.assign(h, { now: 10, state: "running", srcs: [], gains: [], wired: [], contexts: 0, failNodes: 0, raw: makeRaw() });
  h.start.mockReset().mockResolvedValue(undefined);
  h.dest.chain.mockClear();
  for (const fn of [h.transport.start, h.transport.stop, h.transport.schedule]) fn.mockClear();
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(() => vi.unstubAllGlobals());

it("builds the output again after a start that failed, on the same context", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false })));
  const { ensureAudio } = await import("../audio/context");
  h.failNodes = 1;
  ensureAudio();
  expect(h.dest.chain).not.toHaveBeenCalled();
  ensureAudio();
  ensureAudio();
  expect(h.dest.chain).toHaveBeenCalledTimes(1);
  expect(h.contexts).toBe(1);
});

it("never lets a booked click begin once everything is stopped", async () => {
  const { OneShots } = await import("../audio/samples");
  const shots = new OneShots();
  const buffer = { duration: 1 } as AudioBuffer;
  shots.play(buffer, h.dest as never, 9.9);
  shots.play(buffer, h.dest as never, 10.02);
  shots.stopAll();
  expect(srcs()[0].stopped).toBeCloseTo(10.1); // sounding: fades
  expect(srcs()[1].stopped).toBe(10); // not begun: does not
});

it("asks once for a bank that will not download, and again for a new context", async () => {
  vi.useFakeTimers();
  try {
    const fetched = vi.fn(async () => ({ ok: false, status: 503 }));
    vi.stubGlobal("fetch", fetched);
    h.raw = makeRaw({ decodeAudioData: vi.fn() });
    const { ensureSampleBank, getBankStatus } = await import("../audio/sampleBank");
    await ensureSampleBank("bass");
    for (let i = 0; i < 20; i++) await ensureSampleBank("bass");
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(getBankStatus("bass")).toBe("error");
    vi.advanceTimersByTime(11_000);
    fetched.mockReturnValue(new Promise(() => undefined));
    void ensureSampleBank("bass");
    expect(fetched).toHaveBeenCalledTimes(2);
    h.raw = makeRaw({ decodeAudioData: vi.fn() }); // ensureAudio() replaced the first context mid-download
    void ensureSampleBank("bass");
    expect(fetched).toHaveBeenCalledTimes(3);
  } finally { vi.useRealTimers(); }
});

it("points a replaced context at the chosen device, and lets a choice beat an older device change", async () => {
  const devices = [{ kind: "audiooutput", deviceId: "amp", label: "Amp" }];
  let answer: (() => void) | null = null;
  const enumerateDevices = vi.fn(async () => devices);
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices, addEventListener() {} } });
  const first = vi.fn(async () => undefined);
  const second = vi.fn(async (_id: string) => undefined);
  h.raw = makeRaw({ setSinkId: first });
  const { setOutput, restoreOutput } = await import("../audio/output");
  expect(await setOutput("amp")).toBe(true);
  h.raw = makeRaw({ setSinkId: second });
  await restoreOutput();
  expect(second).toHaveBeenCalledWith("amp");
  enumerateDevices.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve(devices); }));
  h.raw = makeRaw({ setSinkId: second });
  second.mockClear();
  const old = restoreOutput(); // wants the amp, still counting devices
  await setOutput("");
  answer!();
  await old;
  expect(second.mock.calls.map(([id]) => id)).toEqual([""]);
});

it("remembers the output chosen last when an earlier choice takes longer", async () => {
  const devices = ["amp", "phones"].map((deviceId) => ({ kind: "audiooutput", deviceId, label: deviceId }));
  vi.stubGlobal("navigator", { mediaDevices: { enumerateDevices: async () => devices, addEventListener() {} } });
  let slow: () => void;
  let at = "";
  h.raw = makeRaw({ setSinkId: vi.fn((id: string) => id === "amp" && !at ? new Promise<void>((done) => { slow = () => { at = id; done(); }; }) : Promise.resolve().then(() => { at = id; })) });
  const { savedOutput, setOutput } = await import("../audio/output");
  const first = setOutput("amp");
  expect(await setOutput("phones")).toBe(true);
  slow!();
  expect(await first).toBe(false);
  await vi.waitFor(() => expect(at).toBe("phones"));
  expect(savedOutput()).toBe("phones");
});

it("whispers through the master at the cues balance, and is hushed with its follow-up and while loading", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) })));
  h.raw = makeRaw({ decodeAudioData: async () => ({ numberOfChannels: 1, length: 8000 * 33, sampleRate: 8000, getChannelData: () => new Float32Array(8000 * 33) }) });
  const { setAudioVolume } = await import("../audio/volume");
  const { hushWhisper, playWhisper } = await import("../audio/whisper");
  const loading = playWhisper("C");
  hushWhisper();
  expect(await loading).toBe(false);
  expect(srcs()).toHaveLength(0);

  setAudioVolume({ master: 50 });
  expect(await playWhisper("root", { follow: "third", gain: 1 })).toBe(true);
  const [level] = h.gains;
  expect(level.gain.value).toBeCloseTo(0.9); // the master fader is further down the chain
  expect(h.wired).toContainEqual([level, h.dest]);
  hushWhisper();
  expect(srcs().map((s) => s.stopped)).toEqual([10.1, 10.1]);
  srcs().forEach((s) => s.onended?.());
  expect(h.gains.every((g) => !g.live)).toBe(true);
});

it("does not start playing after Stop was pressed while the audio was opening", async () => {
  const { usePlayer } = await import("../audio/usePlayer");
  const chord = { rootPc: 0, beats: 4, guideTones: [4, 11], chordTones: [0, 4, 7, 11], parentScale: "natural" };
  const tune = { id: "t", key: "C", bars: [{ chords: [chord] }] } as unknown as Tune;
  let api!: PlayerApi;
  const Host = () => { api = usePlayer(tune); return null; };
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Host />));
  let open!: () => void;
  h.start.mockReturnValueOnce(new Promise<undefined>((resolve) => { open = () => resolve(undefined); }));
  const playing = api.play();
  api.stop();
  await act(async () => { open(); await playing; });
  expect(h.transport.start).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  expect(h.transport.stop).not.toHaveBeenCalled(); // it never played, so there is nothing of its own to stop
});
