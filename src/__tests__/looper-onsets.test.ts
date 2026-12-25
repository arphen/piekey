import { describe, expect, it } from "vitest";
import { applyVocalAutotune, detectVocalPitchFrame } from "../looper/autotune";
import { alignFreeLoop, tightenLoopGroove } from "../looper/dsp";
import { detectLoopTransients } from "../looper/onsets";

const SR = 48000;

/** A plucked string: overtones that die sooner the higher they are, replacing what the string rang before. */
function pluck(out: Float32Array, atS: number, hz: number, amp = 0.3) {
  const at = Math.round(atS * SR);
  for (let i = 0; i < 480 && at + i < out.length; i++) out[at + i] *= 1 - i / 480;
  out.fill(0, Math.min(out.length, at + 480));
  for (let i = 0; at + i < out.length; i++) {
    const t = i / SR;
    for (let h = 1; h <= 14; h++) out[at + i] += (amp / h) * Math.sin(2 * Math.PI * hz * h * Math.sqrt(1 + 0.0001 * h * h) * t + h) * Math.exp(-t * (0.8 + h * 0.5)) * Math.min(1, i / 30);
  }
}

describe("finding the picks in a take", () => {
  it("hears each low E once, and none in its ringing", () => {
    const take = new Float32Array(SR * 3);
    const times = [0.25, 0.75, 1.25, 1.75, 2.25];
    for (const t of times) pluck(take, t, 82.4);
    const heard = detectLoopTransients(take, SR);
    expect(heard).toHaveLength(times.length);
    heard.forEach((hit, i) => expect(Math.abs(hit.timeS - times[i])).toBeLessThan(0.012));
  });

  it("closes a free loop on the repeated low E wherever Stop is pressed near it", () => {
    for (const late of [-0.06, 0.05, 0.15]) {
      const take = new Float32Array(Math.round(SR * (2.6 + late)));
      for (const t of [0.25, 0.75, 1.25, 1.75, 2.25]) pluck(take, t, 82.4);
      expect(alignFreeLoop(take, SR, Math.round((2.25 + late) * SR), { unityGain: true }).loopSamples / SR).toBeCloseTo(2, 2);
    }
  });

  it("hears a note on a loop's own Beat 1, and leaves swung eighths where they are", () => {
    const beat = 60 / 160;
    const loop = new Float32Array(Math.round(SR * beat * 4));
    for (let b = 0; b < 4; b++) for (const at of [0, 2 / 3]) pluck(loop, (b + at) * beat, 220);
    expect(detectLoopTransients(loop, SR, { loops: true })[0].timeS).toBeLessThan(0.005);
    expect(tightenLoopGroove(loop, SR, 4, { tighten: 1 }).alignedCount).toBe(0);
    // One straight eighth dragged past the halfway point to the triplet is a late eighth, not swing
    const straight = new Float32Array(Math.round(SR * 2));
    for (const t of [0, 0.25, 0.5, 0.8, 1, 1.25, 1.5]) pluck(straight, t, 220);
    expect(tightenLoopGroove(straight, SR, 4, { tighten: 1 }).alignedCount).toBe(1);
  });

  it("leaves no hole in a held note where the timing was corrected", () => {
    for (const lateMs of [8, 12, -25]) {
      const loop = Float32Array.from({ length: SR * 2 }, (_, i) => 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR));
      for (const t of [0, 0.5, 1 + lateMs / 1000, 1.5])
        for (let i = 0, seed = 5; i < 500; i++) {
          seed = (seed * 16807) % 2147483647;
          loop[Math.round(t * SR) + i] += (seed / 2147483647 - 0.5) * 1.2 * Math.exp(-i / 90);
        }
      const { buffer, alignedCount } = tightenLoopGroove(loop, SR, 4, { tighten: 1 });
      expect(alignedCount).toBe(1);
      const window = SR * 0.005;
      let quietest = Infinity;
      for (let at = 0; at + window < buffer.length; at += 48) quietest = Math.min(quietest, Math.hypot(...buffer.subarray(at, at + window)) / Math.sqrt(window));
      expect(20 * Math.log10(quietest / (0.3 * Math.SQRT1_2))).toBeGreaterThan(-4);
    }
  });

  it("finds nothing in what is no sound", () => {
    expect(detectLoopTransients(new Float32Array(SR).fill(Number.NaN), SR)).toEqual([]);
    for (const rate of [Number.NaN, 0, 100]) expect(detectLoopTransients(new Float32Array(SR).fill(0.5), rate)).toEqual([]);
  });
});

describe("autotune", () => {
  /** A sung vowel whose second harmonic is the loudest, as on "ah" around E4. */
  const vowel = (hz: number) => Float32Array.from({ length: SR }, (_, i) => {
    const p = (2 * Math.PI * hz * i) / SR;
    return 0.06 * Math.sin(p) + 0.25 * Math.sin(2 * p + 0.7) + 0.05 * Math.sin(3 * p + 1.9) + 0.06 * Math.sin(4 * p + 0.3);
  });

  it("follows the note itself, not its loud octave, and adds no buzz", () => {
    const sung = vowel(329.63 * 2 ** (-30 / 1200));
    expect(detectVocalPitchFrame(sung, 9600, 1536, SR)!.hz).toBeCloseTo(323.97, 0);
    const tuned = applyVocalAutotune(sung, SR, { amount: 100, key: 0, scale: "chromatic" });
    const period = SR / 329.63;
    // Once in tune, each period repeats the one before
    let same = 0;
    let all = 0;
    for (let i = 12000; i < 36000; i++) {
      const at = i + period;
      const k = Math.floor(at);
      same += (tuned[i] - (tuned[k] * (1 - at + k) + tuned[k + 1] * (at - k))) ** 2;
      all += tuned[i] ** 2;
    }
    expect(10 * Math.log10(same / all)).toBeLessThan(-25);
  });
});
