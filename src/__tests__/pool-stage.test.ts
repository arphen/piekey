// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyStage, poolParams } from "../pool/params";
import {
  computeRoomIntensity,
  lerpOklch,
  oklchToSrgb,
  readStageFxEnabled,
  resolveStageVisual,
  ROOM_STAGES,
  setStageFxEnabled,
} from "../pool/stage";

describe("OKLCH stage trajectories and pool modulation", () => {
  beforeEach(() => {
    const saved = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => saved.get(k) ?? null,
      setItem: (k: string, v: string) => saved.set(k, v),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("converts OKLCH to bounded sRGB and interpolates hue along the shortest arc", () => {
    const [r, g, b] = oklchToSrgb({ l: 0.72, c: 0.18, h: 145 });
    expect(r).toBeGreaterThanOrEqual(0);
    expect(g).toBeGreaterThan(r);
    expect(g).toBeGreaterThan(b);
    expect(b).toBeLessThanOrEqual(1);

    // 350° -> 10° wraps through 0°, not 180°
    const mid = lerpOklch({ l: 0.5, c: 0.1, h: 350 }, { l: 0.5, c: 0.1, h: 10 }, 0.5);
    expect(mid.h).toBeCloseTo(0, 5);
  });

  it("keeps climbing shadows deep while pushing peak crests toward white-hot green and distinct cleared teal+warm highlight", () => {
    const lowClimb = resolveStageVisual("climbing", 0);
    const peakClimb = resolveStageVisual("climbing", 1);
    const cleared = resolveStageVisual("cleared", 0.5);
    const push = resolveStageVisual("push", 0.9);

    // Shadows stay dark at peak intensity
    expect(peakClimb.abyssLch.l).toBeLessThan(0.16);
    expect(peakClimb.abyssRgb[1]).toBeLessThan(0.12);
    // Peak crests move bright (white-hot green) rather than flat dark green
    expect(peakClimb.crestLch.l).toBeGreaterThan(0.88);
    expect(peakClimb.crestLch.c).toBeLessThan(peakClimb.veinLch.c);
    // Motion & 3D relief grow monotonically with climbing intensity and surge on push
    expect(peakClimb.flowSpeed).toBeGreaterThan(lowClimb.flowSpeed);
    expect(peakClimb.reliefDepth).toBeGreaterThan(lowClimb.reliefDepth);
    expect(push.flowSpeed).toBeGreaterThan(peakClimb.flowSpeed);
    // Cleared cools vein toward teal (~180–195°) with a warm highlight (~80–95°) and relaxes motion
    expect(cleared.veinLch.h).toBeGreaterThan(175);
    expect(cleared.veinLch.h).toBeLessThan(200);
    expect(cleared.crestLch.h).toBeGreaterThan(75);
    expect(cleared.crestLch.h).toBeLessThan(100);
    expect(cleared.flowSpeed).toBeLessThan(lowClimb.flowSpeed);
  });

  it("produces finite RGB and monotonic pool modulation for every stage", () => {
    const base = poolParams(0.6);
    for (const stage of ROOM_STAGES) {
      const vis = resolveStageVisual(stage, 0.7);
      for (const rgb of [vis.abyssRgb, vis.veinRgb, vis.crestRgb, vis.accentRgb]) {
        for (const ch of rgb) {
          expect(Number.isFinite(ch)).toBe(true);
          expect(ch).toBeGreaterThanOrEqual(0);
          expect(ch).toBeLessThanOrEqual(1);
        }
      }
      const mod = applyStage(base, stage, 0.7);
      expect(mod.drift).toBeGreaterThan(0);
      expect(mod.contrast).toBeGreaterThan(1);
    }
    expect(applyStage(base, "cleared", 0.7).drift).toBeLessThan(applyStage(base, "climbing", 0.7).drift);
    expect(applyStage(base, "push", 0.9).drift).toBeGreaterThan(applyStage(base, "climbing", 0.9).drift);
  });

  it("maps tempo proximity and groove into bounded 0..1 intensity and persists the stage-FX switch", () => {
    const easy = computeRoomIntensity({ bpm: 65, bestBpm: 120, flow: 0.3, stage: "climbing" });
    const edge = computeRoomIntensity({ bpm: 122, bestBpm: 120, flow: 0.85, stage: "climbing" });
    const push = computeRoomIntensity({ bpm: 132, bestBpm: 120, flow: 0.6, stage: "push" });
    expect(edge).toBeGreaterThan(easy);
    expect(push).toBeGreaterThanOrEqual(0.82);

    expect(readStageFxEnabled()).toBe(true);
    setStageFxEnabled(false);
    expect(readStageFxEnabled()).toBe(false);
    setStageFxEnabled(true);
    expect(readStageFxEnabled()).toBe(true);
  });
});
