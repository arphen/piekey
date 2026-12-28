// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { loadProfile } from "../listen/calibration";
import { tapTempo } from "../tools/timing";
import { OPEN_STRING_MIDIS, TunerCalibrationCollector } from "../tools/tunerCalib";

describe("tap tempo", () => {
  it("uses recent intervals, resisting an uneven tap without changing the beat unit", () => {
    let taps: number[] = [];
    let bpm: number | null = null;
    for (const at of [0, 750, 1500, 2250, 3100, 3750, 4500]) {
      const next = tapTempo(taps, at);
      taps = next.taps; bpm = next.bpm;
    }
    expect(bpm).toBe(80);
  });

  it("ignores accidental double taps, restarts after a pause, and supports the slow tempo limit", () => {
    expect(tapTempo([0, 750], 800)).toEqual({ taps: [0, 750], bpm: null });
    expect(tapTempo([0, 750], 4000)).toEqual({ taps: [4000], bpm: null });
    expect(tapTempo([4000], 6000).bpm).toBe(30);
  });
});

describe("tuner calibration feed", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("ignores out-of-tune strings, learns each in-tune open string, and saves a calibration profile after all six", () => {
    const SR = 48000;
    const N = 2048;
    const tone = (hz: number, phaseOffset: number) => {
      const buf = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const t = (phaseOffset + i) / SR;
        buf[i] = 0.25 * Math.sin(2 * Math.PI * hz * t) + 0.08 * Math.sin(2 * Math.PI * 2 * hz * t);
      }
      return buf;
    };
    const collector = new TunerCalibrationCollector();
    let now = 0;

    // Quiet ambient floor
    for (let k = 0; k < 6; k++) {
      collector.push({ buf: new Float32Array(N).fill(0.001), sampleRate: SR, now, rms: 0.001 });
      now += 20;
    }

    // Out-of-tune A string (+35¢ sharp) should not be learned
    const sharpA = 110 * 2 ** (35 / 1200);
    for (let k = 0; k < 25; k++) {
      collector.push({ buf: tone(sharpA, k * N), sampleRate: SR, now, rms: 0.18 });
      now += 25;
    }
    expect(collector.getSnapshot().count).toBe(0);
    expect(loadProfile()).toBeNull();

    // Tune all six open strings cleanly
    for (let s = 0; s < OPEN_STRING_MIDIS.length; s++) {
      const hz = 440 * 2 ** ((OPEN_STRING_MIDIS[s] - 69) / 12);
      for (let k = 0; k < 20; k++) {
        collector.push({ buf: tone(hz, k * N), sampleRate: SR, now, rms: 0.18 });
        now += 25;
      }
      // Brief pause between strings
      collector.push({ buf: new Float32Array(N), sampleRate: SR, now, rms: 0.001 });
      now += 60;
    }

    const snap = collector.getSnapshot();
    expect(snap.count).toBe(6);
    expect(snap.calibrated).toBe(true);
    const saved = loadProfile();
    expect(saved).not.toBeNull();
    expect(saved!.strings).toHaveLength(6);
    expect(Math.abs(saved!.cents)).toBeLessThanOrEqual(5);
  });
});
