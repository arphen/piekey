import { describe, expect, it } from "vitest";
import { buildEcho } from "../looper/fxBlocks";

/** Just enough of an audio graph to read gains and follow cables. */
class FakeNode {
  outs: FakeNode[] = [];
  gain = { value: 1 };
  frequency = { value: 0 };
  delayTime = { value: 0 };
  Q = { value: 0 };
  constructor(readonly kind: string, all: FakeNode[]) {
    all.push(this);
  }
  connect(to: unknown) {
    if (to instanceof FakeNode) this.outs.push(to);
  }
  start() {}
}

function echoLoop(pingPong: boolean, feedback: number) {
  const all: FakeNode[] = [];
  const make = (kind: string) => () => new FakeNode(kind, all);
  const ctx = {
    currentTime: 0,
    createGain: make("gain"),
    createBiquadFilter: make("filter"),
    createWaveShaper: make("shaper"),
    createDelay: make("delay"),
    createOscillator: make("osc"),
    createChannelMerger: make("merge"),
  } as unknown as BaseAudioContext;
  buildEcho(ctx, { seconds: 0.4, feedback, mix: 50 }, pingPong, 0);
  const reaches = (from: FakeNode, to: FakeNode) => {
    const seen = new Set<FakeNode>();
    const next = [...from.outs];
    while (next.length) {
      const n = next.pop()!;
      if (n === to) return true;
      if (seen.has(n)) continue;
      seen.add(n);
      next.push(...n.outs);
    }
    return false;
  };
  const loop = all.filter((n) => reaches(n, n));
  const delays = loop.filter((n) => n.kind === "delay");
  const loopGains = loop.filter((n) => n.kind === "gain");
  return {
    repeatsPerTrip: delays.length,
    gain: loopGains.reduce((g, n) => g * n.gain.value, 1),
    stageGains: loopGains.map((n) => n.gain.value),
  };
}

describe("echo", () => {
  it("fades ping-pong repeats on every bounce as fast as tape repeats, and silences bounce 2 at 0% feedback", () => {
    for (const feedback of [20, 40, 88, 100]) {
      const tape = echoLoop(false, feedback);
      const pingPong = echoLoop(true, feedback);
      expect(tape.repeatsPerTrip).toBe(1);
      expect(pingPong.repeatsPerTrip).toBe(2);
      expect(pingPong.stageGains).toHaveLength(2);
      expect(pingPong.stageGains[0]).toBeCloseTo(tape.gain, 6);
      expect(pingPong.stageGains[1]).toBeCloseTo(tape.gain, 6);
      expect(pingPong.gain).toBeCloseTo(tape.gain ** 2, 6);
      expect(pingPong.gain).toBeLessThan(0.95);
    }
    const zero = echoLoop(true, 0);
    expect(zero.stageGains).toEqual([0, 0]);
  });
});
