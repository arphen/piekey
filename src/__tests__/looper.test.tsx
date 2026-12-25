// @vitest-environment jsdom
import { IDBFactory } from "fake-indexeddb";
import { float32ToInt16, int16ToFloat32 } from "../platform/idb";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InputApi } from "../listen/useInput";
import { LooperRoom } from "../looper/LooperRoom";
import {
  alignFreeLoop,
  blendDryWet,
  circularShift,
  cleanGuitarTake,
  cleanRawLoopTake,
  computeWaveformPeaks,
  conditionLoopTake,
  encodeWavStereo,
  estimatePocketShift,
  fitLooperRoundTripMs,
  normalizeStereoMix,
  tightenLoopGroove,
  wrapLoopBuffer,
} from "../looper/dsp";
import { detectLoopTransients } from "../looper/onsets";
import { LooperAudioEngine } from "../looper/engine";
import {
  deleteLoopSession,
  duplicateLoopSession,
  formatLoopAge,
  formatLoopBytes,
  listLoopSessions,
  loadActiveLoopSessionId,
  loadLoopLibraryIndex,
  loadLoopSession,
  resampleLoopBuffer,
  resetLooperLibraryCacheForTests,
  saveActiveLoopSessionId,
  saveLoopSession,
  sortLoopSummaries,
  summarizeLoopSession,
  updateLoopSessionMeta,
  type StoredLoopSession,
} from "../looper/library";
import {
  clampPartRepeats,
  defaultPartName,
  formatChainLabel,
  nextChainTarget,
  partLetter,
  requiredPartBars,
  restoredPartBars,
  tileNativeBlock,
  totalChainBars,
} from "../looper/parts";
import {
  addLayerToArrangement,
  buildAutoArrangement,
  createBlock,
  duplicateArrangementBlock,
  moveArrangementBlock,
  removeArrangementBlock,
  removeLayerFromArrangement,
  resolveArrangementCycle,
  toggleLayerInBlock,
  totalArrangementBars,
  totalArrangementCycles,
} from "../looper/arrangement";
import {
  applyVocalAutotune,
  defaultAutotuneSettings,
  detectVocalPitchFrame,
  snapMidiToScale,
} from "../looper/autotune";
import {
  guitarCabIrBuffer,
  makeTapeSatCurve,
  makeSoftLimiterCurve,
  makeVocalWarmthCurve,
  reverbIrBuffer,
  STAGE_RANGE,
  stageCurve,
} from "../looper/fxDsp";
import { chorusCents, chorusSwingS } from "../looper/fxBlocks";
import { layerFxKey } from "../looper/layerFx";
import {
  countActivePedals,
  defaultMonitorSettings,
  defaultPedalboardState,
  hasPedalProcessing,
  LiveGuitarRig,
  loadMonitorMode,
  loadMonitorSettings,
  loadPedalboardState,
  loadPrintPedals,
  mergeMonitorPatch,
  mergePedalboardPatch,
  PEDALBOARD_PRESETS,
  pedalTopologyKey,
  printedTrackFx,
  saveMonitorMode,
  saveMonitorSettings,
  savePedalboardState,
  savePrintPedals,
} from "../looper/pedalboard";
import {
  countActiveVocalModules,
  defaultVocalBoardState,
  hasVocalProcessing,
  loadVocalBoardState,
  mergeVocalBoardPatch,
  saveVocalBoardState,
  VOCAL_BOARD_PRESETS,
  vocalTopologyKey,
} from "../looper/vocalboard";
import {
  clampLoopBars,
  defaultLayerFx,
  defaultLayerMix,
  loadDefaultTighten,
  loadInputChannelMode,
  loadLooperOffsetTrim,
  loadSwitchSensitivity,
  loadSwitchTriggerMode,
  resolveDynamicBarCut,
  resolveDynamicCycleCut,
  saveDefaultTighten,
  saveInputChannelMode,
  saveLooperOffsetTrim,
  saveSwitchSensitivity,
  saveSwitchTriggerMode,
} from "../looper/presets";
import { classifyInputForSwitch, createSwitchDetector, declickSwitchFrames } from "../looper/switchDetector";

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
  afterEach(() => {
    resetLooperLibraryCacheForTests();
    vi.unstubAllGlobals();
  });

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

    // Verify finite, click-free audio output with preserved RMS energy and zero injected step clicks.
    let energyIn = 0;
    let energyOut = 0;
    let maxJumpIn = 0;
    let maxJumpOut = 0;
    for (let i = 0; i < tightRes.buffer.length; i++) {
      const s = tightRes.buffer[i];
      expect(Number.isFinite(s)).toBe(true);
      expect(Math.abs(s)).toBeLessThanOrEqual(1.0);
      energyIn += sloppy[i] * sloppy[i];
      energyOut += s * s;
      if (i > 0) {
        maxJumpIn = Math.max(maxJumpIn, Math.abs(sloppy[i] - sloppy[i - 1]));
        maxJumpOut = Math.max(maxJumpOut, Math.abs(s - tightRes.buffer[i - 1]));
      }
    }
    expect(Math.sqrt(energyOut / tightRes.buffer.length)).toBeGreaterThan(0.05);
    const rmsDeltaDb = Math.abs(10 * Math.log10(energyOut / Math.max(energyIn, 1e-12)));
    expect(rmsDeltaDb).toBeLessThan(1.0);
    expect(maxJumpOut).toBeLessThanOrEqual(maxJumpIn * 1.15 + 0.01);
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
      status: "listening",
      error: null,
      devices: [
        { id: "mac-mic", label: "MacBook Pro Microphone" },
        { id: "scarlett", label: "Scarlett 2i2 USB" },
      ],
      deviceId: "mac-mic",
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
    expect(host.querySelector(".lp-main-key")?.getAttribute("aria-label")).toBeTruthy();
    expect(host.querySelector('button[aria-label="Start Drums"]')).not.toBeNull();

    // Defaults to ∞ (open-ended switch recording) on the top bar
    const dynamicBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "∞");
    expect(dynamicBtn).toBeDefined();
    expect(dynamicBtn!.getAttribute("aria-pressed")).toBe("true");

    // Open Setup & I/O drawer (holds infrequent calibration, custom bars, input channel & pickup switch)
    const setupBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Setup, I/O and sync calibration"]');
    expect(setupBtn).not.toBeNull();
    await act(async () => { setupBtn!.click(); });
    expect(host.querySelector(".lp-sync-panel")).not.toBeNull();
    expect(host.textContent).toContain("Auto-Align");

    const moreBarsBtn = host.querySelector<HTMLButtonElement>('button[aria-label="More bars"]');
    expect(moreBarsBtn).not.toBeNull();
    await act(async () => { moreBarsBtn!.click(); });
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Custom loop bars"]')?.value).toBe("5");

    // Pickup switch auto-pauses on MacBook Pro Microphone (avoiding typing/room false triggers)
    const switchBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Switch"));
    expect(switchBtn).toBeDefined();
    expect(switchBtn!.getAttribute("aria-pressed")).toBe("false");
    expect(switchBtn!.textContent).toContain("(off)");

    // Re-render with Scarlett 2i2 USB active -> pickup switch auto-enables!
    await act(async () => {
      root.render(<LooperRoom input={{ ...input, deviceId: "scarlett" }} onClose={onClose} initialBpm={96} />);
    });
    const switchBtnOnInterface = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Switch"));
    expect(switchBtnOnInterface?.getAttribute("aria-pressed")).toBe("true");

    const micChBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Ch 2");
    expect(micChBtn).toBeDefined();
    await act(async () => { micChBtn!.click(); });
    expect(micChBtn!.getAttribute("aria-pressed")).toBe("true");

    // Escape closes Setup drawer first, not the room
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

  it("detects >15 kHz pickup-switch impulses in silence and mid-chord while rejecting low-passed guitar playing, and de-clicks cleanly", () => {
    const det = createSwitchDetector(SR, "balanced");

    // 1. Realistic pickup-filtered guitar chord (no energy above ~6 kHz) should NEVER false-trigger.
    const chord = new Float32Array(SR);
    for (let i = 0; i < chord.length; i++) {
      const t = i / SR;
      chord[i] =
        0.22 * Math.sin(2 * Math.PI * 196 * t) +
        0.12 * Math.sin(2 * Math.PI * 392 * t) +
        0.05 * Math.sin(2 * Math.PI * 1176 * t);
    }
    let falseHits = 0;
    for (let off = 0; off < chord.length; off += 512) {
      if (det.process(chord.subarray(off, off + 512), off)) falseHits++;
    }
    expect(falseHits).toBe(0);

    // 2. Inject a realistic sub-millisecond electrical switch impulse right on top of the ringing chord!
    const clickSample = Math.round(SR * 0.45);
    const withClick = new Float32Array(chord);
    withClick[clickSample] += 0.018;
    withClick[clickSample + 1] -= 0.014;
    withClick[clickSample + 2] += 0.008;

    det.reset();
    let hitFrame: number | null = null;
    for (let off = 0; off < withClick.length; off += 512) {
      const ev = det.process(withClick.subarray(off, off + 512), off);
      if (ev && hitFrame === null) hitFrame = ev.frame;
    }
    expect(hitFrame).not.toBeNull();
    expect(Math.abs(hitFrame! - clickSample)).toBeLessThan(64);

    // 3. De-clicking removes the electrical impulse so the detector no longer sees a click.
    const declicked = declickSwitchFrames(withClick, SR, [hitFrame!]);
    det.reset();
    let residualHits = 0;
    for (let off = 0; off < declicked.length; off += 512) {
      if (det.process(declicked.subarray(off, off + 512), off)) residualHits++;
    }
    expect(residualHits).toBe(0);

    // 4. Sustained broadband vocal sibilance ("ssss" / breath noise) has low >15 kHz crest factor & sustained floor -> rejected!
    const sibilant = new Float32Array(SR);
    let seed = 42;
    for (let i = 0; i < sibilant.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const white = (seed / 0xffffffff) * 2 - 1;
      const env = Math.sin(Math.PI * Math.min(1, Math.max(0, (i - SR * 0.15) / (SR * 0.35))));
      sibilant[i] = env * white * 0.04;
    }
    det.reset();
    let sibilantHits = 0;
    for (let off = 0; off < sibilant.length; off += 512) {
      if (det.process(sibilant.subarray(off, off + 512), off)) sibilantHits++;
    }
    expect(sibilantHits).toBe(0);
  });

  it("wraps loop boundaries seamlessly with zero Beat 1 step jump and recovers true round-trip latency via direct PCM calibration", () => {
    // Continuous 220 Hz tone spanning pre-roll + loop + post-tail must have zero seam pop between wrapped[len-1] and wrapped[0].
    const pre = Math.round(SR * 0.08);
    const loopLen = Math.round(SR * 2.0);
    const post = Math.round(SR * 0.35);
    const continuous = new Float32Array(pre + loopLen + post);
    for (let i = 0; i < continuous.length; i++) {
      continuous[i] = 0.28 * Math.sin(2 * Math.PI * 220 * (i / SR) + 0.7);
    }
    const wrapped = wrapLoopBuffer(continuous, SR, pre, loopLen, { tailMs: 320, seamMs: 12 });
    const seamJump = Math.abs(wrapped[0] - wrapped[wrapped.length - 1]);
    // Max sample-to-sample slope of 2*0.28*sin(2*pi*220/48000) is ~0.016; old conflicting crossfade jumped by >0.20!
    expect(seamJump).toBeLessThan(0.025);

    // Direct capture calibration: 10 clicks at 92 BPM with player hits delayed by 74 ms (+ small human jitter)
    const spb = 60 / 92;
    const clickFrames: number[] = [];
    const totalLen = Math.round(SR * (10 * spb + 0.6));
    const cap = new Float32Array(totalLen);
    const trueLagMs = 74;
    const jitters = [0, 0, -2, 3, -1, 2, 0, -3, 1, 2];
    for (let i = 0; i < 10; i++) {
      const cf = Math.round((0.15 + i * spb) * SR);
      clickFrames.push(cf);
      const hitFrame = cf + Math.round(((trueLagMs + jitters[i]) / 1000) * SR);
      for (let k = 0; k < Math.round(SR * 0.08) && hitFrame + k < cap.length; k++) {
        const env = Math.exp(-k / (SR * 0.018));
        cap[hitFrame + k] += 0.45 * env * Math.sin(2 * Math.PI * 330 * (k / SR));
      }
    }
    const fit = fitLooperRoundTripMs(cap, SR, clickFrames);
    expect(fit).not.toBeNull();
    expect(Math.abs(fit!.roundTripMs - trueLagMs)).toBeLessThanOrEqual(4);
    expect(fit!.matchedCount).toBeGreaterThanOrEqual(7);
    expect(fit!.scatterMs).toBeLessThanOrEqual(6);
  });

  it("arranges tracks into repeatable song blocks and resolves cycling playback positions accurately", () => {
    const auto = buildAutoArrangement(["l1", "l2", "l3"]);
    expect(auto.length).toBeGreaterThanOrEqual(4);
    expect(auto[0].name).toBe("Intro");
    expect(auto[0].activeLayerIds).toEqual(["l1"]);
    expect(auto[0].groove).toBe(false);

    const blocks = [
      createBlock("Intro", ["l1"], 1, false, "b1"),
      createBlock("Chorus", ["l1", "l2"], 2, true, "b2"),
    ];
    expect(totalArrangementCycles(blocks)).toBe(3);
    expect(totalArrangementBars(blocks, 4)).toBe(12);

    // Cycle 0 = Intro (rep 0), Cycle 1 = Chorus (rep 0), Cycle 2 = Chorus (rep 1), Cycle 3 wraps to Intro!
    expect(resolveArrangementCycle(blocks, 0)?.block.id).toBe("b1");
    expect(resolveArrangementCycle(blocks, 1)?.block.id).toBe("b2");
    expect(resolveArrangementCycle(blocks, 1)?.repeatIndex).toBe(0);
    expect(resolveArrangementCycle(blocks, 2)?.repeatIndex).toBe(1);
    expect(resolveArrangementCycle(blocks, 3)?.block.id).toBe("b1");

    const toggled = toggleLayerInBlock(blocks, "b1", "l2");
    expect(toggled[0].activeLayerIds).toEqual(["l1", "l2"]);

    const added = addLayerToArrangement(blocks, "l3");
    expect(added[1].activeLayerIds).toContain("l3");
    const stripped = removeLayerFromArrangement(added, "l3");
    expect(stripped[1].activeLayerIds).not.toContain("l3");

    const duped = duplicateArrangementBlock(blocks, "b1");
    expect(duped.length).toBe(3);
    const moved = moveArrangementBlock(duped, "b1", 1);
    expect(moved[1].id).toBe("b1");
    const removed = removeArrangementBlock(moved, "b1");
    expect(removed.length).toBe(2);
  });

  it("clamps custom bar counts, builds tone-aware FX defaults, and persists switch/count-out prefs", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });

    expect(clampLoopBars(0)).toBe(1);
    expect(clampLoopBars(7)).toBe(7);
    expect(clampLoopBars(120)).toBe(64);
    expect(defaultLayerFx("ambient").reverb).toBeGreaterThan(20);
    expect(defaultLayerFx("clean").drive).toBe(0);
    expect(defaultLayerFx("clean").comp).toBe(0);

    // conditionLoopTake removes DC offset cleanly without clipping or crushing dynamics
    const rawDc = new Float32Array(SR);
    for (let i = 0; i < rawDc.length; i++) rawDc[i] = 0.05 + 0.35 * Math.sin(2 * Math.PI * 220 * (i / SR));
    const conditioned = conditionLoopTake(rawDc, SR);
    let condPeak = 0;
    let condMean = 0;
    for (let i = Math.round(SR * 0.2); i < conditioned.length; i++) {
      condPeak = Math.max(condPeak, Math.abs(conditioned[i]));
      condMean += conditioned[i];
    }
    condMean /= conditioned.length - Math.round(SR * 0.2);
    expect(Math.abs(condMean)).toBeLessThan(0.01);
    expect(condPeak).toBeGreaterThan(0.5);
    expect(condPeak).toBeLessThanOrEqual(0.93);

    // Stereo WAV export peak normalization lifts quiet mixes cleanly to ~-1 dBFS without altering L/R balance
    const mixL = new Float32Array([0.1, -0.2, 0.15, -0.05]);
    const mixR = new Float32Array([0.05, -0.1, 0.075, -0.025]);
    const appliedGain = normalizeStereoMix(mixL, mixR);
    expect(appliedGain).toBeCloseTo(4.0, 2); // capped at maxBoost 4x for -14 dB peak
    expect(mixL[1] / mixR[1]).toBeCloseTo(2.0, 4);
    expect(Math.max(...mixL.map(Math.abs))).toBeLessThanOrEqual(0.9);

    const loudL = new Float32Array([0.5, -1.4, 0.3]);
    const loudR = new Float32Array([0.2, -0.7, 0.1]);
    normalizeStereoMix(loudL, loudR);
    expect(Math.abs(loudL[1])).toBeCloseTo(0.89, 2);
    expect(loudL[1] / loudR[1]).toBeCloseTo(2.0, 4);

    expect(loadSwitchTriggerMode()).toBe("auto");
    // Legacy "1" migrates cleanly to "auto" so laptop mics auto-pause immediately
    store.set("guitar-looper-switch-trigger", "1");
    expect(loadSwitchTriggerMode()).toBe("auto");
    saveSwitchTriggerMode("off");
    expect(loadSwitchTriggerMode()).toBe("off");
    saveSwitchTriggerMode("on");
    expect(loadSwitchTriggerMode()).toBe("on");

    expect(classifyInputForSwitch("MacBook Pro Microphone")).toBe("mic");
    expect(classifyInputForSwitch("Built-in Microphone")).toBe("mic");
    expect(classifyInputForSwitch("AirPods Pro")).toBe("mic");
    expect(classifyInputForSwitch("Blue Yeti USB Microphone")).toBe("mic");
    expect(classifyInputForSwitch("Scarlett 2i2 USB")).toBe("interface");
    expect(classifyInputForSwitch("Focusrite USB Audio")).toBe("interface");
    expect(classifyInputForSwitch("MOTU M2")).toBe("interface");
    expect(classifyInputForSwitch("USB Audio CODEC")).toBe("interface");
    expect(classifyInputForSwitch("")).toBe("unknown");

    expect(loadSwitchSensitivity()).toBe("balanced");
    saveSwitchSensitivity("strict");
    expect(loadSwitchSensitivity()).toBe("strict");

    // Dynamic bar cut: snaps within 0.5 beat of upcoming bar, otherwise cuts back to most recent full bar
    expect(resolveDynamicBarCut(16.25, 4)).toBe(4); // flipped just past bar 4 -> 4 bars
    expect(resolveDynamicBarCut(25.5, 4)).toBe(6);  // flipped inside bar 7 -> 6 bars
    expect(resolveDynamicBarCut(15.7, 4)).toBe(4);  // flipped 0.3 beat early -> snaps to 4 bars
    expect(resolveDynamicBarCut(14.5, 4)).toBe(3);  // flipped 1.5 beats early -> 3 bars
    expect(resolveDynamicBarCut(2.1, 4)).toBe(1);   // inside bar 1 -> min 1 bar

    // Dynamic multi-cycle overdub cut (1×, 2×, 3×… multiples of base loop)
    expect(resolveDynamicCycleCut(16.4, 16, 8)).toBe(1);
    expect(resolveDynamicCycleCut(32.3, 16, 8)).toBe(2);
    expect(resolveDynamicCycleCut(31.65, 16, 8)).toBe(2); // 0.35 beat before end of cycle 2 -> snaps to 2×
    expect(resolveDynamicCycleCut(50.0, 16, 2)).toBe(2);  // respects maxCycles cap

    // Input channel persistence & Voice tone defaults
    expect(loadInputChannelMode()).toBe("auto");
    saveInputChannelMode("ch2");
    expect(loadInputChannelMode()).toBe("ch2");
    expect(defaultLayerFx("voice").comp).toBeGreaterThan(0);
    expect(defaultLayerFx("voice").lofi).toBe(0);

    // Live Guitar Pedalboard state, presets & headphone monitor persistence
    const pb = defaultPedalboardState();
    expect(countActivePedals(pb)).toBe(1); // subtle room reverb by default
    expect(hasPedalProcessing(pb)).toBe(true);
    const bypassedPb = mergePedalboardPatch(pb, { enabled: false });
    expect(countActivePedals(bypassedPb)).toBe(0);
    expect(hasPedalProcessing(bypassedPb)).toBe(false);
    const fuzzPreset = PEDALBOARD_PRESETS.find((p) => p.id === "fuzz-lead")!;
    expect(fuzzPreset.state.drive.on).toBe(true);
    expect(fuzzPreset.state.drive.type).toBe("fuzz");
    savePedalboardState(fuzzPreset.state);
    expect(loadPedalboardState().drive.type).toBe("fuzz");
    expect(loadMonitorMode()).toBe("off");
    saveMonitorMode("live");
    expect(loadMonitorMode()).toBe("live");
    saveMonitorMode("rec");
    expect(loadMonitorMode()).toBe("rec");
    expect(loadPrintPedals()).toBe(true);
    savePrintPedals(false);
    expect(loadPrintPedals()).toBe(false);
  });

  it("pitch-corrects a slightly flat vocal tone cleanly to the target scale note while bypassing at 0% and preserving unvoiced noise", () => {
    // Scale snapping checks
    expect(snapMidiToScale(60.4, 0, "major")).toBe(60); // C4
    expect(snapMidiToScale(61.1, 0, "major")).toBe(62); // C#4 + 10c -> D4 in C major
    expect(snapMidiToScale(63.0, 0, "minor")).toBe(63); // Eb4 is in C minor

    // Synthesize a rich vocal-like harmonic tone 40 cents flat of A3 (220 Hz -> ~214.97 Hz)
    const durS = 0.6;
    const len = Math.round(SR * durS);
    const flatHz = 220 * Math.pow(2, -0.4 / 12);
    const vocal = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const t = i / SR;
      const env = Math.min(1, i / (SR * 0.02)) * Math.min(1, (len - i) / (SR * 0.02));
      vocal[i] =
        env *
        (0.45 * Math.sin(2 * Math.PI * flatHz * t) +
          0.25 * Math.sin(2 * Math.PI * flatHz * 2 * t) +
          0.12 * Math.sin(2 * Math.PI * flatHz * 3 * t));
    }

    // 0% amount returns exact original buffer reference (zero overhead bypass)
    const bypassed = applyVocalAutotune(vocal, SR, { amount: 0, key: 0, scale: "chromatic" });
    expect(bypassed).toBe(vocal);

    // 100% chromatic autotune pulls the flat A3 tightly onto 220 Hz (±2.5 Hz)
    const tuned = applyVocalAutotune(vocal, SR, { amount: 100, key: 0, scale: "chromatic" });
    expect(tuned.length).toBe(vocal.length);
    const measured = detectVocalPitchFrame(tuned, Math.round(SR * 0.25), Math.round(SR * 0.032), SR);
    expect(measured).not.toBeNull();
    expect(Math.abs(measured!.hz - 220)).toBeLessThan(3.0);

    // Unvoiced high-frequency consonant-like noise passes through completely untouched
    const noise = new Float32Array(Math.round(SR * 0.25));
    let seed = 1337;
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      noise[i] = ((seed / 0xffffffff) * 2 - 1) * 0.15;
    }
    const tunedNoise = applyVocalAutotune(noise, SR, { amount: 100, key: 0, scale: "major" });
    expect(tunedNoise).toBe(noise);
  });

  it("synthesizes deterministic multi-mode stereo reverb IRs, guitar cab IRs, and transparent limiter/saturation curves", () => {
    const fakeCtx = {
      sampleRate: SR,
      createBuffer(channels: number, length: number) {
        const data = Array.from({ length: channels }, () => new Float32Array(length));
        return {
          numberOfChannels: channels,
          length,
          sampleRate: SR,
          duration: length / SR,
          getChannelData: (ch: number) => data[ch],
        };
      },
    } as unknown as BaseAudioContext;

    const room = reverbIrBuffer(fakeCtx, "room");
    const plate = reverbIrBuffer(fakeCtx, "plate");
    const spring = reverbIrBuffer(fakeCtx, "spring");
    const hall = reverbIrBuffer(fakeCtx, "hall");

    expect(plate.numberOfChannels).toBe(2);
    expect(spring.numberOfChannels).toBe(2);
    expect(hall.numberOfChannels).toBe(2);
    expect(hall.length).toBeGreaterThan(plate.length);
    expect(plate.length).toBeGreaterThan(room.length);

    // Stereo L & R channels must be decorrelated (not identical mono copies)
    const pL = plate.getChannelData(0);
    const pR = plate.getChannelData(1);
    let diff = 0;
    for (let i = 0; i < 4000; i++) diff += Math.abs(pL[i] - pR[i]);
    expect(diff).toBeGreaterThan(0.1);

    // Speaker cabinet IRs: normalized, finite, and distinct between 1x12 combo and 4x12 stack
    const combo = guitarCabIrBuffer(fakeCtx, "combo").getChannelData(0);
    const stack = guitarCabIrBuffer(fakeCtx, "stack").getChannelData(0);
    let comboE = 0;
    let stackE = 0;
    let cabDiff = 0;
    for (let i = 0; i < combo.length; i++) {
      expect(Number.isFinite(combo[i])).toBe(true);
      comboE += combo[i] * combo[i];
      stackE += stack[i] * stack[i];
      cabDiff += Math.abs(combo[i] - stack[i]);
    }
    expect(Math.sqrt(comboE)).toBeCloseTo(0.92, 1);
    expect(Math.sqrt(stackE)).toBeCloseTo(0.92, 1);
    expect(cabDiff).toBeGreaterThan(0.05);

    // Transparent soft limiter is 1:1 linear inside [-0.75, 0.75] and soft-clips peaks <= 0.98
    const lim = makeSoftLimiterCurve();
    const mid = Math.floor(lim.length / 2);
    const qtr = Math.floor(lim.length * 0.75); // x = +0.5
    expect(lim[mid]).toBeCloseTo(0, 5);
    expect(lim[qtr]).toBeCloseTo(0.5, 2);
    expect(lim[lim.length - 1]).toBeLessThanOrEqual(0.98);
    expect(lim[lim.length - 1]).toBeGreaterThan(0.9);

    // Clipping stages add no offset, leave quiet playing alone (slope 1) and hold a ceiling
    const mid0 = (stageCurve("power").length - 1) / 2;
    for (const kind of ["triode", "power", "diode", "fuzz"] as const) {
      const c = stageCurve(kind);
      expect(Math.abs(c[mid0])).toBeLessThan(1e-6);
      expect((c[mid0 + 4] - c[mid0 - 4]) / ((8 * 2 * STAGE_RANGE) / (c.length - 1))).toBeCloseTo(1, 2);
      expect(Math.max(...c)).toBeLessThan(1.6);
    }
    // Tape never amplifies: with any gain above 1 here, echo repeats grew louder instead of fading
    const tape = makeTapeSatCurve();
    for (let k = 1; k < 1024; k++) expect(tape[1024 + k]).toBeLessThanOrEqual(k / 1024);
    const vw = makeVocalWarmthCurve();
    expect(Math.abs(vw[(vw.length - 1) / 2])).toBeLessThan(1e-6);
    expect(Math.max(...vw)).toBeLessThan(1);
    // Clean presets must NOT have Overdrive enabled by default!
    const cleanStudio = PEDALBOARD_PRESETS.find((p) => p.id === "clean-studio")!;
    const phaserSwirl = PEDALBOARD_PRESETS.find((p) => p.id === "psych-phaser")!;
    expect(cleanStudio.state.drive.on).toBe(false);
    expect(phaserSwirl.state.drive.on).toBe(false);
  });

  it("persists MonitorSettings and VocalBoardState cleanly and keeps topology keys stable during knob drags", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });

    // Migrates legacy monitor mode if monitor-v1 isn't saved yet
    saveMonitorMode("rec");
    expect(loadMonitorSettings().mode).toBe("rec");

    const mon = mergeMonitorPatch(defaultMonitorSettings(), {
      mode: "live",
      level: 1.2,
      inputGainDb: 6,
      pan: -0.25,
      fxMix: 75,
      rigTarget: "vocal",
    });
    saveMonitorSettings(mon);
    expect(loadMonitorSettings()).toEqual(mon);

    // Vocal board defaults, presets, active module counting & persistence
    const vb = defaultVocalBoardState();
    expect(countActiveVocalModules(vb)).toBe(2); // Comp + Plate reverb by default
    expect(hasVocalProcessing(vb)).toBe(true);
    const popPreset = VOCAL_BOARD_PRESETS.find((p) => p.id === "vocal-pop")!;
    expect(popPreset.state.pitch.amount).toBeGreaterThan(0);
    saveVocalBoardState(popPreset.state);
    expect(loadVocalBoardState().pitch.amount).toBe(popPreset.state.pitch.amount);

    // Dragging knobs must NEVER alter topology keys (so AudioNodes stay alive with zero pops!)
    const gBase = defaultPedalboardState();
    const gDrag = mergePedalboardPatch(gBase, {
      reverb: { mix: 78 },
      eq: { bass: 5, mid: -3, treble: 4 },
      level: 0.4,
    });
    expect(pedalTopologyKey(gDrag)).toBe(pedalTopologyKey(gBase));
    // Structural change (reverb IR type) DOES update topology key
    expect(pedalTopologyKey(mergePedalboardPatch(gBase, { reverb: { type: "hall" } }))).not.toBe(pedalTopologyKey(gBase));

    const vBase = defaultVocalBoardState();
    const vDrag = mergeVocalBoardPatch(vBase, {
      tone: { warmth: 3, presence: 4, air: 6, deEss: 55 },
      comp: { amount: 72 },
      reverb: { mix: 45, preDelayMs: 40 },
    });
    expect(vocalTopologyKey(vDrag)).toBe(vocalTopologyKey(vBase));
    expect(vocalTopologyKey(mergeVocalBoardPatch(vBase, { doubler: { on: true } }))).not.toBe(vocalTopologyKey(vBase));
  });

  it("keeps the chorus in tune at every setting and hands the board's space to the recorded track", () => {
    // Peak bend of a sine-swept delay is 2*pi*rate*swing: it must stay gentle however fast the sweep is
    for (const hz of [0.18, 0.6, 1.3, 3.6]) {
      const cents = 1200 * Math.log2(1 + 2 * Math.PI * hz * chorusSwingS(chorusCents(100), hz));
      expect(cents).toBeLessThanOrEqual(20.01);
    }

    const board = PEDALBOARD_PRESETS.find((p) => p.id === "dreamy-chorus")!.state;
    const fx = printedTrackFx(board, 0.5);
    expect(fx).toMatchObject({
      drive: 0, // tone is baked into the take
      chorus: Math.round(board.chorus.depth / 2),
      chorusRate: board.chorus.rate,
      delayFeedback: board.delay.feedback,
      pingPong: true,
      reverb: Math.round(board.reverb.mix / 2),
      reverbType: "hall",
    });
    expect(printedTrackFx({ ...board, enabled: false }).reverb).toBe(0);

    // Sliders inside their range never rewire a track; switching an effect does
    const key = layerFxKey(fx, "clean");
    expect(layerFxKey({ ...fx, chorus: 90, delay: 5, reverb: 80 }, "clean")).toBe(key);
    expect(layerFxKey({ ...fx, drive: 40 }, "clean")).not.toBe(key);
    // Chorus and doubler can be used together
    expect(new Set([{ doubler: 40, chorus: 0 }, { doubler: 0, chorus: 60 }, { doubler: 40, chorus: 60 }].map((p) => layerFxKey({ ...fx, ...p }, "voice"))).size).toBe(3);

    // "No amp" with every pedal off leaves a take untouched
    const off = mergePedalboardPatch(defaultPedalboardState(), { reverb: { on: false }, drive: { cab: "direct" } });
    expect(hasPedalProcessing(off)).toBe(false);
    expect(hasPedalProcessing(mergePedalboardPatch(off, { drive: { cab: "combo" } }))).toBe(true);
  });

  it("updates LiveGuitarRig monitor adjustments smoothly without rebuilding audio nodes even if resume is pending, and keeps mono mics audible on Ch 2", () => {
    let createdContexts = 0;
    let createdConvolvers = 0;
    const gainNodes: { value: number; targets: number[]; disconnected: boolean }[] = [];
    const panNodes: { value: number; targets: number[] }[] = [];

    const makeParam = (init = 0) => {
      const rec = { value: init, targets: [] as number[] };
      return {
        get value() { return rec.value; },
        set value(v: number) { rec.value = v; },
        setTargetAtTime(v: number) { rec.value = v; rec.targets.push(v); },
        setValueAtTime(v: number) { rec.value = v; },
        _rec: rec,
      };
    };

    class MockAudioContext {
      state: AudioContextState = "suspended";
      currentTime = 1.0;
      sampleRate = SR;
      baseLatency = 0.006;
      outputLatency = 0.004;
      destination = {};
      onstatechange: (() => void) | null = null;
      sinkId = "";
      constructor() {
        createdContexts++;
      }
      resume() {
        // Deliberately return a pending promise (never resolves immediately) to verify synchronous wiring!
        return new Promise<void>(() => undefined);
      }
      setSinkId(id: string) {
        this.sinkId = id;
        return Promise.resolve();
      }
      close() {
        this.state = "closed";
        return Promise.resolve();
      }
      createMediaStreamSource() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createChannelSplitter() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createChannelMerger() {
        return { connect: vi.fn(), disconnect: vi.fn() };
      }
      createAnalyser() {
        return { fftSize: 256, connect: vi.fn(), disconnect: vi.fn(), getFloatTimeDomainData: vi.fn() };
      }
      createGain() {
        const g = makeParam(1);
        const entry = {
          get value() { return g._rec.value; },
          targets: g._rec.targets,
          disconnected: false,
        };
        gainNodes.push(entry);
        return {
          gain: g,
          connect: vi.fn(),
          disconnect: () => { entry.disconnected = true; },
        };
      }
      createStereoPanner() {
        const p = makeParam(0);
        panNodes.push(p._rec);
        return { pan: p, connect: vi.fn(), disconnect: vi.fn() };
      }
      createBiquadFilter() {
        return {
          type: "lowpass",
          frequency: makeParam(1000),
          Q: makeParam(1),
          gain: makeParam(0),
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
      }
      createDynamicsCompressor() {
        return {
          threshold: makeParam(-12),
          ratio: makeParam(4),
          knee: makeParam(12),
          attack: makeParam(0.01),
          release: makeParam(0.15),
          connect: vi.fn(),
          disconnect: vi.fn(),
        };
      }
      createWaveShaper() {
        return { curve: null, oversample: "none", connect: vi.fn(), disconnect: vi.fn() };
      }
      createDelay() {
        return { delayTime: makeParam(0.01), connect: vi.fn(), disconnect: vi.fn() };
      }
      createOscillator() {
        return { type: "sine", frequency: makeParam(1), connect: vi.fn(), start: vi.fn(), stop: vi.fn(), disconnect: vi.fn() };
      }
      createConvolver() {
        createdConvolvers++;
        return { normalize: false, buffer: null, connect: vi.fn(), disconnect: vi.fn() };
      }
      createBuffer(channels: number, length: number) {
        const ch = Array.from({ length: channels }, () => new Float32Array(length));
        return { numberOfChannels: channels, length, sampleRate: SR, duration: length / SR, getChannelData: (i: number) => ch[i] };
      }
    }

    vi.stubGlobal("AudioContext", MockAudioContext);
    const monoStream = {
      getAudioTracks: () => [{ getSettings: () => ({ channelCount: 1 }) }],
    } as unknown as MediaStream;

    const rig = new LiveGuitarRig();
    const gState = defaultPedalboardState();
    const vState = defaultVocalBoardState();
    const mon = mergeMonitorPatch(defaultMonitorSettings(), { mode: "live", level: 0.85, inputGainDb: 0, pan: 0, fxMix: 100 });

    // Initial configure on suspended context wires graph synchronously without blocking on resume()!
    rig.configure({
      stream: monoStream,
      active: true,
      muted: false,
      state: gState,
      vocalState: vState,
      monitor: mergeMonitorPatch(mon, { rigTarget: "guitar" }),
      bpm: 100,
      channelMode: "ch2", // mono mic with ch2 selected must STILL route ch0 = 1!
      outputId: "",
    });
    expect(createdContexts).toBe(1);
    expect(createdConvolvers).toBe(2); // amp speaker + reverb
    expect(rig.getMeters().state).toBe("suspended");
    expect(rig.getMeters().activeRig).toBe("guitar");
    // ch0Gain is the first gain node created -> must be 1 on mono stream even when channelMode === "ch2"
    expect(gainNodes[0].value).toBe(1);
    expect(gainNodes[1].value).toBe(0);

    // Adjust monitor level, input gain, FX mix, pan, and guitar reverb mix -> ZERO new context or convolver rebuild!
    const convolversBefore = createdConvolvers;
    rig.configure({
      stream: monoStream,
      active: true,
      muted: false,
      state: mergePedalboardPatch(gState, { reverb: { mix: 64 }, eq: { bass: 3 } }),
      vocalState: vState,
      monitor: mergeMonitorPatch(mon, { rigTarget: "guitar", level: 1.35, inputGainDb: 6, pan: -0.4, fxMix: 60 }),
      bpm: 100,
      channelMode: "ch2",
      outputId: "",
    });
    expect(createdContexts).toBe(1);
    expect(createdConvolvers).toBe(convolversBefore);
    expect(panNodes[0].value).toBeCloseTo(-0.4, 3);

    // Switching live chain to Vocal FX builds vocal graph cleanly and updates activeRig
    rig.configure({
      stream: monoStream,
      active: true,
      muted: false,
      state: gState,
      vocalState: vState,
      monitor: mergeMonitorPatch(mon, { rigTarget: "vocal" }),
      bpm: 100,
      channelMode: "ch1",
      outputId: "",
    });
    expect(rig.getMeters().activeRig).toBe("vocal");
    expect(createdConvolvers).toBe(convolversBefore + 1);

    // Dragging vocal knobs does NOT rebuild convolver!
    const vocalConvCount = createdConvolvers;
    rig.configure({
      stream: monoStream,
      active: true,
      muted: false,
      state: gState,
      vocalState: mergeVocalBoardPatch(vState, { tone: { air: 6, deEss: 50 }, reverb: { mix: 55, preDelayMs: 42 } }),
      monitor: mergeMonitorPatch(mon, { rigTarget: "vocal" }),
      bpm: 100,
      channelMode: "ch1",
      outputId: "",
    });
    expect(createdConvolvers).toBe(vocalConvCount);

    rig.dispose();
    expect(rig.getMeters().state).toBe("off");
  });

  it("opens Monitor & FX studio with separate Guitar Effects and Vocal Effects sections and keeps user-enabled monitor live on built-in mic", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });

    const baseInput: InputApi = {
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

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);

    await act(async () => {
      root.render(<LooperRoom input={baseInput} onClose={vi.fn()} initialBpm={92} />);
    });

    // Guitar Effects rack is open immediately on entry (Guitar-only by default — Vocal stays tucked behind Vocal tab!)
    expect(host.querySelector(".lp-studio-fx")).not.toBeNull();
    expect(host.querySelector('section[aria-label="Guitar Effects"]')).not.toBeNull();
    expect(host.querySelector('section[aria-label="Vocal Effects"]')).toBeNull();

    // Opening Setup reveals fine Monitor adjustments (Vol, Gain, Mix, Pan)
    const setupBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Setup, I/O and sync calibration"]');
    expect(setupBtn).not.toBeNull();
    await act(async () => { setupBtn!.click(); });
    expect(host.querySelector('input[aria-label="Live monitor volume"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Monitor input gain"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Monitor FX dry wet mix"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Monitor stereo pan"]')).not.toBeNull();

    // User clicks Monitor Live while input is still idle (unknown device) -> then built-in mic finishes opening.
    // Regression test: monitor MUST stay "live" instead of snapping back to "off"!
    const liveMonBtn = [...host.querySelectorAll<HTMLButtonElement>(".lp-mon-console button")].find((b) => b.textContent?.trim() === "Live");
    expect(liveMonBtn).toBeDefined();
    await act(async () => { liveMonBtn!.click(); });

    await act(async () => {
      root.render(
        <LooperRoom
          input={{
            ...baseInput,
            status: "listening",
            devices: [{ id: "mac-mic", label: "MacBook Pro Microphone" }],
            deviceId: "mac-mic",
          }}
          onClose={vi.fn()}
          initialBpm={92}
        />,
      );
    });

    const liveAfterOpen = [...host.querySelectorAll('.lp-mon-console button')].find((b) => b.textContent?.trim() === "Live");
    expect(liveAfterOpen?.getAttribute("aria-pressed")).toBe("true");

    // Switching to Vocal tab hides Guitar Effects, shows Vocal Effects, and applies presets cleanly
    const vocalOnlyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Vocal effects"]');
    expect(vocalOnlyBtn).not.toBeNull();
    await act(async () => { vocalOnlyBtn!.click(); });
    expect(host.querySelector('section[aria-label="Guitar Effects"]')).toBeNull();
    expect(host.querySelector('section[aria-label="Vocal Effects"]')).not.toBeNull();

    const ethereal = host.querySelector<HTMLButtonElement>('section[aria-label="Vocal Effects"] button[aria-label="Ethereal Hall"]');
    await act(async () => { ethereal!.click(); });
    expect(ethereal!.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Vocal reverb mix"]')?.value).toBe("58");

    // The lit rig key folds its pedals away
    await act(async () => { vocalOnlyBtn!.click(); });
    expect(host.querySelector(".lp-studio-fx")).toBeNull();

    await act(async () => { root.unmount(); });
    host.remove();
  });

  it("preserves unity gain without distorting quiet takes in cleanRawLoopTake & blendDryWet", () => {
    // Quiet guitar take (~0.18 peak + DC offset): cleanRawLoopTake must NOT boost it 3.5x into distortion!
    const raw = new Float32Array(SR);
    for (let i = 0; i < raw.length; i++) {
      raw[i] = 0.04 + 0.18 * Math.sin(2 * Math.PI * 220 * (i / SR));
    }
    const unity = cleanRawLoopTake(raw, SR, 0);
    let peak = 0;
    let mean = 0;
    for (let i = Math.round(SR * 0.2); i < unity.length; i++) {
      peak = Math.max(peak, Math.abs(unity[i]));
      mean += unity[i];
    }
    mean /= unity.length - Math.round(SR * 0.2);
    expect(Math.abs(mean)).toBeLessThan(0.005);
    expect(peak).toBeGreaterThan(0.16);
    expect(peak).toBeLessThan(0.21); // exact ~0.18 peak preserved (not inflated to 0.78!)

    // Applies exact +6 dB inputGainDb when user boosts monitor gain, and attenuates safely if > 0.92
    const boosted = cleanRawLoopTake(raw, SR, 6);
    let boostPeak = 0;
    for (let i = Math.round(SR * 0.2); i < boosted.length; i++) boostPeak = Math.max(boostPeak, Math.abs(boosted[i]));
    expect(boostPeak).toBeCloseTo(peak * 2, 1);

    const hot = new Float32Array([0.5, -1.6, 0.9, 1.2]);
    const trimmed = cleanRawLoopTake(hot, SR, 0);
    expect(Math.max(...trimmed.map(Math.abs))).toBeLessThanOrEqual(0.921);

    // Linear dry/wet blend matches live monitor fxMix cleanly
    const dry = new Float32Array([0.2, -0.2, 0.4]);
    const wet = new Float32Array([0.6, -0.6, 0.8]);
    const half = blendDryWet(dry, wet, 50);
    expect(half[0]).toBeCloseTo(0.4, 4);
    expect(half[2]).toBeCloseTo(0.6, 4);
  });

  it("chains multi-section Song Parts of different bar lengths and exports a combined stereo WAV", () => {
    expect(partLetter(0)).toBe("A");
    expect(partLetter(1)).toBe("B");
    expect(defaultPartName(0)).toBe("Verse");
    expect(defaultPartName(1)).toBe("Chorus");
    expect(clampPartRepeats(0)).toBe(1);
    expect(clampPartRepeats(99)).toBe(8);

    const parts = [
      { id: "p1", label: "A", bars: 4, repeats: 2, hasAudio: true },
      { id: "p2", label: "B", bars: 8, repeats: 1, hasAudio: true },
      { id: "p3", label: "C", bars: 4, repeats: 1, hasAudio: false }, // empty part must be skipped cleanly!
    ];
    expect(totalChainBars(parts)).toBe(16); // 4*2 + 8*1
    expect(formatChainLabel(parts)).toBe("Chain A→B");

    // A rep 0 -> A rep 1 -> B rep 0 -> wraps cleanly back to A rep 0
    expect(nextChainTarget(parts, "p1", 0)).toEqual({ partId: "p1", repeatIndex: 1, wrapped: false });
    expect(nextChainTarget(parts, "p1", 1)).toEqual({ partId: "p2", repeatIndex: 0, wrapped: false });
    expect(nextChainTarget(parts, "p2", 0)).toEqual({ partId: "p1", repeatIndex: 0, wrapped: true });

    // Multi-part PCM WAV export concatenates Part A (2000 samples x 2) + Part B (4000 samples x 1) = 8000 frames!
    const engine = new LooperAudioEngine();
    const aBuf = new Float32Array(2000).fill(0.25);
    const bBuf = new Float32Array(4000).fill(-0.3);
    const wav = engine.exportPartsWavPcm([
      {
        loopSamples: 2000,
        repeats: 2,
        layers: [{ id: "l1", samples: aBuf, volume: 0.9, pan: 0, tone: "clean", muted: false }],
      },
      {
        loopSamples: 4000,
        repeats: 1,
        layers: [{ id: "l2", samples: bBuf, volume: 0.9, pan: 0, tone: "clean", muted: false }],
      },
    ]);
    expect(wav).not.toBeNull();
    expect(wav!.byteLength).toBe(44 + 8000 * 4);
    expect(String.fromCharCode(wav![0], wav![1], wav![2], wav![3])).toBe("RIFF");
    engine.dispose();

    // Base-block retention: tiling a 4-bar native block to 16 bars repeats it cleanly x4 without mutating the base block,
    // and removing the 16-bar accidental overdub reduces requiredPartBars right back to 4 bars!
    const base4b = new Float32Array([0.1, 0.2, -0.15, 0.3]);
    const tiled16b = tileNativeBlock(base4b, 4, 16);
    expect(tiled16b.length).toBe(16);
    expect(tiled16b[0]).toBeCloseTo(0.1, 5);
    expect(tiled16b[4]).toBeCloseTo(0.1, 5);
    expect(tiled16b[15]).toBeCloseTo(0.3, 5);
    expect(tileNativeBlock(base4b, 4, 4)).toBe(base4b); // exact lossless original reference restored!
    expect(requiredPartBars([{ nativeBars: 4 }, { nativeBars: 16 }], 16)).toBe(16);
    expect(requiredPartBars([{ nativeBars: 4 }], 16)).toBe(4);
    // Restoring a removed track grows the part only as far as every track still repeats whole
    expect(restoredPartBars([{ nativeBars: 4 }, { nativeBars: 16 }], 4, 64)).toBe(16);
    expect(restoredPartBars([{ nativeBars: 8 }, { nativeBars: 12 }], 8, 64)).toBe(24);
    expect(restoredPartBars([{ nativeBars: 7 }, { nativeBars: 10 }], 10, 64)).toBeNull();
    expect(requiredPartBars([{ nativeBars: 4 }, { nativeBars: 8 }], 16)).toBe(8);
  });

  it("renders the 3-bay hardware console with independent Drums bay, inline Monitor strip, and Song Parts workflow", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });

    const input: InputApi = {
      status: "listening",
      error: null,
      devices: [{ id: "scarlett", label: "Scarlett 2i2 USB" }],
      deviceId: "scarlett",
      paused: false,
      setDeviceId: vi.fn(),
      start: vi.fn(async () => undefined),
      stop: vi.fn(),
      autoStart: vi.fn(),
      level: { current: 0 },
      subscribe: () => () => undefined,
      stream: () => null,
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);

    await act(async () => {
      root.render(<LooperRoom input={input} onClose={vi.fn()} initialBpm={100} />);
    });

    // Top-rail Drums, left I/O rail, right Looper turret, and Song Parts all mount cleanly
    expect(host.querySelector('[aria-label="Drums and groove"]')).not.toBeNull();
    expect(host.querySelector('aside[aria-label="Quick headphone monitor"]')).not.toBeNull();
    expect(host.querySelector('section[aria-label="Loop transport"]')).not.toBeNull();
    expect(host.querySelector('section[aria-label="Song parts"]')).not.toBeNull();

    // Independent drums controls right on top rail
    expect(host.querySelector('button[aria-label="Start Drums"]')).not.toBeNull();
    expect(host.querySelector('input[aria-label="Drum groove volume"]')).not.toBeNull();

    // Left I/O rail Monitor toggle reveals quick monitor volume slider when turned Live
    expect(host.querySelector('input[aria-label="Quick monitor volume"]')).toBeNull();
    const monToggle = host.querySelector<HTMLButtonElement>('button[aria-label="Enable Live Monitor"]');
    expect(monToggle).not.toBeNull();
    await act(async () => { monToggle!.click(); });
    expect(host.querySelector('input[aria-label="Quick monitor volume"]')).not.toBeNull();

    // Song Parts bay starts with Part A ("Verse"), allows adding Part B ("Chorus"), updating repeats, and deleting Part B
    expect(host.querySelector('button[aria-label="Part A Verse"]')).not.toBeNull();
    const newPartBtn = host.querySelector<HTMLButtonElement>(".lp-new-part-btn");
    expect(newPartBtn).not.toBeNull();
    await act(async () => { newPartBtn!.click(); });

    const partBBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Part B Chorus"]');
    expect(partBBtn).not.toBeNull();
    expect(partBBtn!.getAttribute("aria-pressed")).toBe("true");

    // Increment Part B repeats in Chain mode
    const moreRepsB = host.querySelector<HTMLButtonElement>('button[aria-label="More repeats for Part B"]');
    expect(moreRepsB).not.toBeNull();
    await act(async () => { moreRepsB!.click(); });
    expect(host.textContent).toContain("×2");

    // Delete Part B returns cleanly to Part A
    const delB = host.querySelector<HTMLButtonElement>('button[aria-label="Delete Part B"]');
    expect(delB).not.toBeNull();
    await act(async () => { delB!.click(); });
    expect(host.querySelector('button[aria-label="Part B Chorus"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Part A Verse"]')?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => { root.unmount(); });
    host.remove();
  });

  it("persists multi-part loop sessions with lossless base-block PCM16 encoding, star sorting, duplicate, rename, and delete", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });

    // PCM16 round-trip fidelity + sample-rate linear resampling (44.1 kHz -> 48 kHz)
    const src = new Float32Array(256);
    for (let i = 0; i < src.length; i++) src[i] = Math.sin((2 * Math.PI * i) / 32) * 0.7;
    const decoded = int16ToFloat32(float32ToInt16(src));
    expect(decoded.length).toBe(src.length);
    for (let i = 0; i < src.length; i++) {
      expect(Math.abs(decoded[i] - src[i])).toBeLessThan(1e-4);
    }
    const resampled = resampleLoopBuffer(src, 44100, 48000);
    expect(resampled.length).toBe(Math.round((src.length * 48000) / 44100));
    expect(resampleLoopBuffer(src, 48000, 48000)).toBe(src);

    // Formatting helpers
    expect(formatLoopBytes(0)).toBe("0 KB");
    expect(formatLoopBytes(512_000)).toBe("500 KB");
    expect(formatLoopBytes(2_621_440)).toBe("2.5 MB");
    expect(formatLoopAge(10_000, 20_000)).toBe("Just now");
    expect(formatLoopAge(0, 5 * 60_000)).toBe("5m ago");
    expect(formatLoopAge(0, 3 * 3600_000)).toBe("3h ago");

    const mkSession = (id: string, name: string, bpm: number, updatedAt: number, starred = false): StoredLoopSession => ({
      version: 1,
      id,
      name,
      createdAt: updatedAt,
      updatedAt,
      starred,
      bpm,
      beatsPerBar: 4,
      barChoice: "free",
      groove: "drums",
      grooveMuted: false,
      grooveGain: 0.65,
      activePartId: "part-1",
      partPlayMode: "chain",
      byteSize: 0,
      parts: [
        {
          id: "part-1",
          label: "A",
          name: "Verse",
          bars: 8,
          repeats: 2,
          groove: true,
          barHistory: [4],
          layers: [
            {
              id: "layer-1",
              name: "Rhythm",
              tone: "clean",
              fx: defaultLayerFx("clean"),
              autotune: defaultAutotuneSettings(),
              volume: 0.9,
              pan: 0,
              muted: false,
              pocketShiftMs: 0,
              autoPocketMs: 0,
              tighten: 0,
              peaks: [],
              tailWrapped: true,
              nativeBars: 4,
              sampleRate: SR,
              nativeSampleCount: src.length,
            },
          ],
        },
      ],
    });

    const s1 = mkSession("loop-a", "F-G Groove", 104, 1000, false);
    const s2 = mkSession("loop-b", "Blues Shuffle", 88, 2000, false);
    await saveLoopSession(s1, new Map([["layer-1", { sampleRate: SR, samples: src }]]));
    await saveLoopSession(s2, new Map([["layer-1", { sampleRate: SR, samples: src }]]));
    saveActiveLoopSessionId("loop-a");

    // Default sort is newest first
    expect(loadLoopLibraryIndex().map((x) => x.id)).toEqual(["loop-b", "loop-a"]);
    expect(loadActiveLoopSessionId()).toBe("loop-a");

    // Starring loop-a pins it to the top of the library
    await updateLoopSessionMeta("loop-a", { starred: true, name: "F-G Groove (Live)" });
    const sorted = sortLoopSummaries(loadLoopLibraryIndex());
    expect(sorted[0].id).toBe("loop-a");
    expect(sorted[0].name).toBe("F-G Groove (Live)");
    expect(sorted[0].starred).toBe(true);
    expect(summarizeLoopSession(s1).partNames).toEqual(["A Verse"]);

    // Simulate cold browser restart: wipe RAM cache and verify full session + PCM16 audio hydrate straight from IndexedDB!
    resetLooperLibraryCacheForTests();
    const listedAfterRestart = await listLoopSessions();
    expect(listedAfterRestart[0].id).toBe("loop-a");
    expect(listedAfterRestart[0].starred).toBe(true);
    const loaded = await loadLoopSession("loop-a");
    expect(loaded).not.toBeNull();
    expect(loaded!.session.parts[0].layers[0].nativeBars).toBe(4);
    const restoredSamples = loaded!.audioByLayerId.get("layer-1")!.samples;
    expect(restoredSamples.length).toBe(src.length);
    for (let i = 0; i < src.length; i += 16) {
      expect(Math.abs(restoredSamples[i] - src[i])).toBeLessThan(1e-4);
    }

    // Duplicate clones into a third saved entry (and survives another cold cache wipe from IndexedDB)
    const dup = await duplicateLoopSession("loop-a");
    expect(dup).not.toBeNull();
    expect(dup!.name).toBe("F-G Groove (Live) (copy)");
    expect(loadLoopLibraryIndex().length).toBe(3);
    resetLooperLibraryCacheForTests();
    const loadedDup = await loadLoopSession(dup!.id);
    expect(loadedDup?.audioByLayerId.get("layer-1")?.samples.length).toBe(src.length);

    // Deleting the active session removes it from IndexedDB + localStorage index and clears the active pointer
    await deleteLoopSession("loop-a");
    resetLooperLibraryCacheForTests();
    expect((await listLoopSessions()).some((x) => x.id === "loop-a")).toBe(false);
    expect(await loadLoopSession("loop-a")).toBeNull();
    expect(loadActiveLoopSessionId()).toBeNull();
  });

  it("auto-resumes the last saved multi-part loop session on mount and manages saved loops from the Library drawer", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("indexedDB", new IDBFactory());
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    });

    const sampleBuf = new Float32Array(2048);
    for (let i = 0; i < sampleBuf.length; i++) sampleBuf[i] = Math.sin((2 * Math.PI * i) / 48) * 0.4;

    const fgSession: StoredLoopSession = {
      version: 1,
      id: "loop-fg",
      name: "F-G Groove",
      createdAt: 1_000,
      updatedAt: 2_000,
      starred: false,
      bpm: 104,
      beatsPerBar: 4,
      barChoice: "free",
      groove: "drums",
      grooveMuted: false,
      grooveGain: 0.65,
      activePartId: "part-1",
      partPlayMode: "chain",
      byteSize: 0,
      parts: [
        {
          id: "part-1",
          label: "A",
          name: "Verse",
          bars: 8,
          repeats: 2,
          groove: true,
          barHistory: [4],
          layers: [
            {
              id: "layer-1",
              name: "Rhythm",
              tone: "clean",
              fx: defaultLayerFx("clean"),
              autotune: defaultAutotuneSettings(),
              volume: 0.9,
              pan: 0,
              muted: false,
              pocketShiftMs: 0,
              autoPocketMs: 0,
              tighten: 0,
              peaks: computeWaveformPeaks(sampleBuf, 40),
              tailWrapped: true,
              nativeBars: 4,
              sampleRate: SR,
              nativeSampleCount: sampleBuf.length,
            },
          ],
        },
        {
          id: "part-2",
          label: "B",
          name: "Chorus",
          bars: 4,
          repeats: 1,
          groove: true,
          barHistory: [],
          layers: [
            {
              id: "layer-2",
              name: "Chorus Lead",
              tone: "lead",
              fx: defaultLayerFx("lead"),
              autotune: defaultAutotuneSettings(),
              volume: 0.85,
              pan: 0.2,
              muted: false,
              pocketShiftMs: 0,
              autoPocketMs: 0,
              tighten: 0,
              peaks: computeWaveformPeaks(sampleBuf, 40),
              tailWrapped: true,
              nativeBars: 4,
              sampleRate: SR,
              nativeSampleCount: sampleBuf.length,
            },
          ],
        },
      ],
    };

    const bluesSession: StoredLoopSession = {
      version: 1,
      id: "loop-blues",
      name: "Blues Shuffle",
      createdAt: 1_500,
      updatedAt: 1_500,
      starred: false,
      bpm: 88,
      beatsPerBar: 4,
      barChoice: 4,
      groove: "swing",
      grooveMuted: false,
      grooveGain: 0.7,
      activePartId: "part-1",
      partPlayMode: "loop-part",
      byteSize: 0,
      parts: [
        {
          id: "part-1",
          label: "A",
          name: "12-Bar",
          bars: 4,
          repeats: 1,
          groove: true,
          barHistory: [],
          layers: [
            {
              id: "layer-1",
              name: "Shuffle",
              tone: "warm",
              fx: defaultLayerFx("warm"),
              autotune: defaultAutotuneSettings(),
              volume: 0.9,
              pan: 0,
              muted: false,
              pocketShiftMs: 0,
              autoPocketMs: 0,
              tighten: 0,
              peaks: computeWaveformPeaks(sampleBuf, 40),
              tailWrapped: true,
              nativeBars: 4,
              sampleRate: SR,
              nativeSampleCount: sampleBuf.length,
            },
          ],
        },
      ],
    };

    await saveLoopSession(
      fgSession,
      new Map([
        ["layer-1", { sampleRate: SR, samples: sampleBuf }],
        ["layer-2", { sampleRate: SR, samples: sampleBuf }],
      ]),
    );
    await saveLoopSession(bluesSession, new Map([["layer-1", { sampleRate: SR, samples: sampleBuf }]]));
    saveActiveLoopSessionId("loop-fg");
    // Clear in-memory cache so LooperRoom truly hydrates from IndexedDB on cold mount!
    resetLooperLibraryCacheForTests();

    const onClose = vi.fn();
    const input: InputApi = {
      status: "listening",
      error: null,
      devices: [{ id: "scarlett", label: "Scarlett 2i2 USB" }],
      deviceId: "scarlett",
      paused: false,
      setDeviceId: vi.fn(),
      start: vi.fn(async () => undefined),
      stop: vi.fn(),
      autoStart: vi.fn(),
      level: { current: 0 },
      subscribe: () => () => undefined,
      stream: () => null,
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root: Root = createRoot(host);

    const waitUntil = async (pred: () => boolean, timeoutMs = 800) => {
      const start = Date.now();
      while (!pred() && Date.now() - start < timeoutMs) {
        await act(async () => {
          await new Promise((r) => setTimeout(r, 10));
        });
      }
    };

    await act(async () => {
      root.render(<LooperRoom input={input} onClose={onClose} initialBpm={92} />);
    });
    // Allow async IndexedDB cold auto-resume to complete
    await waitUntil(() => host.querySelector<HTMLInputElement>('input[aria-label="Tempo in BPM"]')?.value === "104");

    // Auto-resumed F-G Groove: BPM = 104, Part A + Part B restored, the 4-bar original kept!
    const bpmInput = host.querySelector<HTMLInputElement>('input[aria-label="Tempo in BPM"]');
    expect(bpmInput?.value).toBe("104");
    expect(host.querySelector('button[aria-label="Part A Verse"]')).not.toBeNull();
    expect(host.querySelector('button[aria-label="Part B Chorus"]')).not.toBeNull();
    expect(host.textContent).toContain("F-G Groove");
    expect(host.querySelector('button[aria-label="Back to 4 bars"]')).not.toBeNull();

    // Open Loop Library drawer
    const libBtn = host.querySelector<HTMLButtonElement>(".lp-library-pill");
    expect(libBtn?.textContent).toContain("2");
    await act(async () => { libBtn!.click(); });

    const drawer = host.querySelector('section[aria-label="Loop library"]');
    expect(drawer).not.toBeNull();
    expect(drawer!.querySelectorAll(".lp-lib-card").length).toBe(2);

    // A deleted track comes back with R, even while a slider holds focus and after its part was emptied
    const trackNames = () => [...host.querySelectorAll<HTMLInputElement>(".lp-layer-name-input")].map((el) => el.value);
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Delete Rhythm"]')!.click(); });
    expect(trackNames()).toEqual([]);
    expect(host.querySelector(".lp-restore-btn")?.getAttribute("aria-label")).toBe("Bring back Rhythm");
    const drumVolume = host.querySelector<HTMLInputElement>('input[aria-label="Drum groove volume"]')!;
    await act(async () => {
      drumVolume.dispatchEvent(new KeyboardEvent("keydown", { key: "r", bubbles: true }));
    });
    expect(trackNames()).toEqual(["Rhythm"]);
    expect(host.querySelector<HTMLButtonElement>(".lp-restore-btn")?.disabled).toBe(true);
    expect(host.querySelector('button[aria-label="Back to 4 bars"]')).not.toBeNull();

    // A deleted part comes back in its place, tracks included
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Delete Part B"]')!.click(); });
    expect(host.querySelector('button[aria-label="Part B Chorus"]')).toBeNull();
    await act(async () => { host.querySelector<HTMLButtonElement>(".lp-restore-btn")!.click(); });
    expect(host.querySelector<HTMLElement>('button[aria-label="Part B Chorus"]')?.title).toContain("1 track");

    // Star "Blues Shuffle" -> optimistic instant UI update + persists to IndexedDB, filters cleanly by starred
    const starBlues = drawer!.querySelector<HTMLButtonElement>('button[aria-label="Star Blues Shuffle"]');
    expect(starBlues).not.toBeNull();
    await act(async () => { starBlues!.click(); });
    const starredFilter = [...drawer!.querySelectorAll<HTMLButtonElement>(".lp-seg-btn")].find((b) => b.textContent?.includes("★"));
    await act(async () => { starredFilter!.click(); });
    expect(drawer!.querySelectorAll(".lp-lib-card").length).toBe(1);
    expect(drawer!.textContent).toContain("Blues Shuffle");

    // Switch back to All and load "Blues Shuffle" -> hydrates from IndexedDB and switches live workspace to 88 BPM!
    const allFilter = [...drawer!.querySelectorAll<HTMLButtonElement>(".lp-seg-btn")].find((b) => b.textContent?.trim() === "All");
    await act(async () => { allFilter!.click(); });
    const loadBlues = drawer!.querySelector<HTMLButtonElement>('button[aria-label="Load Blues Shuffle"]');
    await act(async () => { loadBlues!.click(); });
    await waitUntil(() => host.querySelector<HTMLInputElement>('input[aria-label="Tempo in BPM"]')?.value === "88");
    expect(host.querySelector<HTMLInputElement>('input[aria-label="Tempo in BPM"]')?.value).toBe("88");
    expect(loadActiveLoopSessionId()).toBe("loop-blues");

    // Duplicate "Blues Shuffle" -> creates 3rd library entry in IndexedDB
    const dupBlues = drawer!.querySelector<HTMLButtonElement>('button[aria-label="Duplicate Blues Shuffle"]');
    await act(async () => { dupBlues!.click(); });
    await waitUntil(() => drawer!.querySelectorAll(".lp-lib-card").length === 3);
    expect(drawer!.querySelectorAll(".lp-lib-card").length).toBe(3);

    // Clicking "New Loop" starts fresh empty workspace WITHOUT deleting saved loops!
    const newLoopBtn = drawer!.querySelector<HTMLButtonElement>(".lp-lib-new-btn");
    await act(async () => { newLoopBtn!.click(); });
    expect(loadActiveLoopSessionId()).toBeNull();
    expect(drawer!.querySelectorAll(".lp-lib-card").length).toBe(3);

    // Removed tracks belong to their session: a fresh workspace offers nothing to restore
    expect(host.querySelector<HTMLButtonElement>(".lp-restore-btn")?.disabled).toBe(true);

    // Deleting a loop requires inline confirmation ("Delete? Yes / No")
    const delFg = drawer!.querySelector<HTMLButtonElement>('button[aria-label="Delete F-G Groove"]');
    await act(async () => { delFg!.click(); });
    const confirmGroup = drawer!.querySelector('[aria-label="Confirm delete F-G Groove"]');
    expect(confirmGroup).not.toBeNull();
    const confirmYes = [...confirmGroup!.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "Yes");
    await act(async () => { confirmYes!.click(); });
    await waitUntil(() => drawer!.querySelectorAll(".lp-lib-card").length === 2);
    expect(drawer!.querySelectorAll(".lp-lib-card").length).toBe(2);

    // Escape closes the Loop Library drawer without closing the Looper room
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('section[aria-label="Loop library"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    // Pressing 'L' toggles the Loop Library drawer back open
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "l", bubbles: true }));
    });
    expect(host.querySelector('section[aria-label="Loop library"]')).not.toBeNull();

    await act(async () => { root.unmount(); });
    host.remove();
  });
});
