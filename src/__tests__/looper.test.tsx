// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InputApi } from "../listen/useInput";
import { LooperRoom } from "../looper/LooperRoom";
import {
  alignFreeLoop,
  circularShift,
  cleanGuitarTake,
  computeWaveformPeaks,
  detectLoopTransients,
  encodeWavStereo,
  estimatePocketShift,
  tightenLoopGroove,
  wrapLoopBuffer,
} from "../looper/dsp";
import { defaultLayerMix, loadDefaultTighten, loadLooperOffsetTrim, saveDefaultTighten, saveLooperOffsetTrim } from "../looper/presets";

const SR = 48000;

/** Synthesize a realistic plucked guitar transient + harmonic decay at `atSample`. */
function addPluck(buf: Float32Array, atSample: number, freqHz = 220, amp = 0.55, decayS = 0.35): void {
  const len = Math.min(buf.length - atSample, Math.round(SR * Math.max(0.25, decayS * 2.5)));
  const pickBurst = Math.round(SR * 0.006);
  // Deterministic LCG for broadband pick click.
  let seed = (atSample * 1664525 + 1013904223) >>> 0;
  for (let i = 0; i < len; i++) {
    const idx = atSample + i;
    if (idx < 0 || idx >= buf.length) continue;
    const t = i / SR;
    const attack = Math.min(1, i / Math.round(SR * 0.002));
    const env = attack * Math.exp(-t / decayS);
    const tone =
      Math.sin(2 * Math.PI * freqHz * t) * 0.65 +
      Math.sin(2 * Math.PI * freqHz * 2 * t) * 0.25 +
      Math.sin(2 * Math.PI * freqHz * 3 * t) * 0.1;
    let burst = 0;
    if (i < pickBurst) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const noise = (seed / 0xffffffff) * 2 - 1;
      burst = noise * (1 - i / pickBurst) * 0.45;
    }
    buf[idx] += (tone + burst) * env * amp;
  }
}

describe("looper DSP alignment & audio conditioning", () => {
  it("detects guitar plucks accurately within a few milliseconds", () => {
    const buf = new Float32Array(SR * 2);
    const hits = [0.1, 0.6, 1.1, 1.6];
    for (const t of hits) addPluck(buf, Math.round(t * SR), 196);

    const detected = detectLoopTransients(buf, SR);
    expect(detected.length).toBe(hits.length);
    for (let i = 0; i < hits.length; i++) {
      expect(Math.abs(detected[i].timeS - hits[i])).toBeLessThan(0.012);
    }
  });

  it("wraps natural chord decay tail smoothly across Beat 1 without clipping", () => {
    const loopLen = SR * 2; // 2 s loop
    const pre = Math.round(SR * 0.08);
    const post = Math.round(SR * 0.35);
    const captured = new Float32Array(pre + loopLen + post);

    // Final chord struck 0.15 s before end of loop — decays well past loop boundary into post-tail!
    addPluck(captured, pre + Math.round(1.85 * SR), 146.8, 0.7, 0.45);
    const wrapped = wrapLoopBuffer(captured, SR, pre, loopLen, { tailMs: 320, seamMs: 12 });

    expect(wrapped.length).toBe(loopLen);
    // Start of loop now contains the natural ring-out of the final chord!
    let startEnergy = 0;
    for (let i = 0; i < Math.round(SR * 0.12); i++) startEnergy += wrapped[i] * wrapped[i];
    expect(Math.sqrt(startEnergy / Math.round(SR * 0.12))).toBeGreaterThan(0.05);

    // No sample exceeds soft-limit ceiling.
    let peak = 0;
    for (let i = 0; i < wrapped.length; i++) peak = Math.max(peak, Math.abs(wrapped[i]));
    expect(peak).toBeLessThanOrEqual(0.97);
  });

  it("estimates whole-track Auto-Pocket shift for a systematically late take and locks overdubs to Layer 1", () => {
    // 120 BPM = 0.5 s/beat, 4 beats = 2.0 s loop
    const loopLen = SR * 2;
    const lateTake = new Float32Array(loopLen);
    const lateMs = 42;
    const lateSamples = Math.round((lateMs / 1000) * SR);
    for (const beat of [0, 1, 2, 3]) {
      addPluck(lateTake, (beat * SR * 0.5 + lateSamples) % loopLen, 220);
    }

    const est = estimatePocketShift(lateTake, SR, 4);
    expect(est.matchedCount).toBeGreaterThanOrEqual(3);
    // Pulling a +42 ms late take into the pocket requires a negative shift (~ -42 ms).
    expect(est.shiftMs).toBeGreaterThanOrEqual(-50);
    expect(est.shiftMs).toBeLessThanOrEqual(-34);

    const fixed = circularShift(lateTake, est.shiftSamples);
    const afterEst = estimatePocketShift(fixed, SR, 4);
    expect(Math.abs(afterEst.shiftMs)).toBeLessThanOrEqual(8);

    // Now test locking an overdub to Layer 1's intentional laid-back groove (+24 ms behind grid).
    const layer1Transients = [0, 1, 2, 3].map((b) => Math.round((b * 0.5 + 0.024) * SR));
    const overdubEst = estimatePocketShift(lateTake, SR, 4, { referenceTransients: layer1Transients });
    // Overdub is at +42 ms, Layer 1 is at +24 ms -> should shift by ~ -18 ms to lock with Layer 1!
    expect(overdubEst.shiftMs).toBeGreaterThanOrEqual(-26);
    expect(overdubEst.shiftMs).toBeLessThanOrEqual(-10);
  });

  it("tightens rushed and dragged human hits non-destructively using WSOLA without corrupting audio", () => {
    // 120 BPM, 4 beats = 2.0 s loop.
    // Beat 1 on time, Beat 2 dragged +40 ms, Beat 3 rushed -36 ms, Beat 4 dragged +32 ms.
    const loopLen = SR * 2;
    const sloppy = new Float32Array(loopLen);
    const hitTimes = [0.004, 0.54, 0.964, 1.532];
    for (const t of hitTimes) addPluck(sloppy, Math.round(t * SR), 261.63, 0.6, 0.35);

    const rawRes = tightenLoopGroove(sloppy, SR, 4, { tighten: 0 });
    const tightRes = tightenLoopGroove(sloppy, SR, 4, { tighten: 0.8 });

    expect(tightRes.buffer.length).toBe(loopLen);
    expect(tightRes.alignedCount).toBeGreaterThanOrEqual(2);
    expect(rawRes.medianErrorBeforeMs).not.toBeNull();
    expect(tightRes.medianErrorAfterMs).not.toBeNull();
    expect(tightRes.medianErrorAfterMs!).toBeLessThan(tightRes.medianErrorBeforeMs!);

    // Verify finite, click-free audio output with preserved energy.
    let energy = 0;
    for (let i = 0; i < tightRes.buffer.length; i++) {
      const s = tightRes.buffer[i];
      expect(Number.isFinite(s)).toBe(true);
      expect(Math.abs(s)).toBeLessThanOrEqual(1.0);
      energy += s * s;
    }
    expect(Math.sqrt(energy / tightRes.buffer.length)).toBeGreaterThan(0.05);
  });

  it("auto-aligns a Free-mode loop by trimming leading hesitation and snapping to a repeat downbeat", () => {
    // Human hesitates 0.25 s, plays 4 beats at 120 BPM (2.0 s cycle), plays Beat 1 of bar 2 at 2.25 s,
    // and hits Space 90 ms late at 2.34 s.
    const captured = new Float32Array(Math.round(SR * 2.6));
    const beats = [0.25, 0.75, 1.25, 1.75, 2.25];
    for (const t of beats) addPluck(captured, Math.round(t * SR), 196, 0.65, 0.3);

    const stopSample = Math.round(2.34 * SR);
    const aligned = alignFreeLoop(captured, SR, stopSample, { beatsPerBar: 4, preferredBpm: 110 });

    expect(aligned.snappedToRepeat).toBe(true);
    // Loop length should snap right near 2.0 s (±20 ms), NOT 2.34 s!
    expect(Math.abs(aligned.loopSamples / SR - 2.0)).toBeLessThan(0.025);
    expect(aligned.estimatedBpm).toBeGreaterThanOrEqual(115);
    expect(aligned.estimatedBpm).toBeLessThanOrEqual(125);
  });

  it("conditions takes cleanly, computes waveform peaks, and encodes valid 16-bit stereo WAV", () => {
    const noisy = new Float32Array(SR);
    // Add DC offset + quiet pluck.
    for (let i = 0; i < noisy.length; i++) noisy[i] = 0.08;
    addPluck(noisy, Math.round(0.1 * SR), 220, 0.12, 0.3);

    const cleaned = cleanGuitarTake(noisy, SR);
    let mean = 0;
    for (let i = Math.round(SR * 0.2); i < cleaned.length; i++) mean += cleaned[i];
    mean /= cleaned.length - Math.round(SR * 0.2);
    expect(Math.abs(mean)).toBeLessThan(0.01);

    const peaks = computeWaveformPeaks(cleaned, 64);
    expect(peaks.length).toBe(64);
    expect(Math.max(...peaks.map((p) => p.max))).toBeGreaterThan(0.1);

    const wav = encodeWavStereo(cleaned, cleaned, SR);
    expect(wav.byteLength).toBe(44 + cleaned.length * 4);
    expect(String.fromCharCode(wav[0], wav[1], wav[2], wav[3])).toBe("RIFF");
    expect(String.fromCharCode(wav[8], wav[9], wav[10], wav[11])).toBe("WAVE");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("persists looper offset trim & default tighten safely and spreads layer defaults", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    saveLooperOffsetTrim(34);
    expect(loadLooperOffsetTrim()).toBe(34);
    saveDefaultTighten(60);
    expect(loadDefaultTighten()).toBe(60);

    const l0 = defaultLayerMix(0);
    const l1 = defaultLayerMix(1);
    const l2 = defaultLayerMix(2);
    expect(l0.pan).toBe(0);
    expect(l1.pan).toBeLessThan(0);
    expect(l2.pan).toBeGreaterThan(0);
    expect(l0.tone).not.toBe(l2.tone);
  });

  it("mounts LooperRoom cleanly, switches bar counts & sync drawer, and handles Escape", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });
    const input: InputApi = {
      status: "idle",
      error: null,
      devices: [],
      deviceId: null,
      paused: false,
      setDeviceId: vi.fn(),
      start: vi.fn(async () => undefined),
      stop: vi.fn(),
      autoStart: vi.fn(),
      level: { current: 0 },
      subscribe: () => () => undefined,
      stream: () => null,
    };
    const onClose = vi.fn();
    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);

    await act(async () => {
      root.render(<LooperRoom input={input} onClose={onClose} initialBpm={96} />);
    });

    expect(host.querySelector(".looper-room")).not.toBeNull();
    expect(host.textContent).toContain("Record loop");
    expect(host.textContent).toContain("Auto-Align");

    // Switch to Free bars
    const freeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Free");
    expect(freeBtn).toBeDefined();
    await act(async () => { freeBtn!.click(); });
    expect(freeBtn!.getAttribute("aria-pressed")).toBe("true");

    // Open Sync calibration panel and close with Escape (should close panel first, not room)
    const syncBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Sync ·"));
    expect(syncBtn).toBeDefined();
    await act(async () => { syncBtn!.click(); });
    expect(host.querySelector(".lp-sync-panel")).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector(".lp-sync-panel")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Second Escape exits room
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    await act(async () => { root.unmount(); });
    host.remove();
  });
});
