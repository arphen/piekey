// Timing pipeline self-test ("perfect player" audit).
//
// Plays a crisp sequence of synthetic clicks from the speakers into the microphone through the
// exact same `input.subscribe` + `createAttacks()` pipeline used by practice sessions. Because
// the clicks are scheduled on the audio hardware clock, any scatter (RMS / MAD) around the
// constant acoustic + buffer delay directly measures the pipeline's own timing noise floor.

import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { ctxToPerf } from "../audio/latency";
import { clickBuffer, OneShots } from "../audio/samples";
import { currentAudioSetup, sameAudioSetup, type AudioSetup } from "../audio/setup";
import { fitTiming } from "../tunes/scoring";
import { createAttacks } from "./attacks";
import type { InputApi } from "./useInput";

export type TimingSource = "worklet" | "analyser";
export type TimingAuditVerdict = "tight" | "moderate" | "noisy" | "insufficient";

export interface TimingAuditResult {
  timingSource: TimingSource;
  sent: number;
  matched: number;
  medianOffsetMs: number; // constant speaker-to-mic + buffer delay (cancels in scatter)
  rmsScatterMs: number;   // measurement noise around that constant offset
  madScatterMs: number;   // robust median absolute deviation
  maxDeviationMs: number;
  driftMs: number;
  offsetsMs: number[];
  verdict: TimingAuditVerdict;
  at: string;
  setup?: AudioSetup;
}

const STORAGE = "guitar-timing-audit";
const SKIP_WARMUP = 2; // first 2 clicks settle buffers and acoustic wake-up
const MIN_MATCHED = 6;
const MATCH_EARLY_MS = 40;
const MATCH_LATE_MS = 380;
const CLICK_GAP_MS = 220;
const AUDIT_CLICKS = 14;
const AUDIT_BPM = 120;
const AUDIT_LEAD_S = 0.8;

/**
 * Pure analyser for a completed self-test run.
 * Separates the constant round-trip offset (speaker-to-mic + hardware buffer) from the
 * pipeline's jitter/scatter around that offset.
 */
export function analyzeTimingAudit(
  scheduledPerfMs: readonly number[],
  detectedPerfMs: readonly number[],
  timingSource: TimingSource,
  at = new Date().toISOString(),
  setup: AudioSetup | null = currentAudioSetup(),
): TimingAuditResult {
  const usable = scheduledPerfMs.slice(SKIP_WARMUP);
  const offsets: number[] = [];
  let cursor = 0;
  for (const sched of usable) {
    while (cursor < detectedPerfMs.length && detectedPerfMs[cursor] < sched - MATCH_EARLY_MS) cursor++;
    const cand = detectedPerfMs[cursor];
    if (cand !== undefined && cand <= sched + MATCH_LATE_MS) {
      offsets.push(cand - sched);
      cursor++;
    }
  }
  const sent = usable.length;
  const matched = offsets.length;
  if (matched < MIN_MATCHED) {
    return {
      timingSource,
      sent,
      matched,
      medianOffsetMs: 0,
      rmsScatterMs: 0,
      madScatterMs: 0,
      maxDeviationMs: 0,
      driftMs: 0,
      offsetsMs: offsets,
      verdict: "insufficient",
      at,
      setup: setup ?? undefined,
    };
  }
  const fit = fitTiming(offsets)!;
  const absDevs = offsets.map((o) => Math.abs(o - fit.offset)).sort((a, b) => a - b);
  const mad = (absDevs[(matched - 1) >> 1] + absDevs[matched >> 1]) / 2;
  const maxDev = absDevs[matched - 1] ?? 0;
  const rms = fit.spread;
  const verdict: TimingAuditVerdict = rms <= 6 ? "tight" : rms <= 15 ? "moderate" : "noisy";
  return {
    timingSource,
    sent,
    matched,
    medianOffsetMs: Math.round(fit.offset * 10) / 10,
    rmsScatterMs: Math.round(rms * 10) / 10,
    madScatterMs: Math.round(mad * 10) / 10,
    maxDeviationMs: Math.round(maxDev * 10) / 10,
    driftMs: Math.round(fit.drift * 10) / 10,
    offsetsMs: offsets.map((o) => Math.round(o * 10) / 10),
    verdict,
    at,
    setup: setup ?? undefined,
  };
}

let cachedAudit: { key: string; value: TimingAuditResult | null } | null = null;

export function saveTimingAudit(result: TimingAuditResult): void {
  cachedAudit = null;
  try {
    localStorage.setItem(STORAGE, JSON.stringify(result));
  } catch {
    // device-local diagnostic only
  }
}

export function loadTimingAudit(): TimingAuditResult | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(STORAGE);
  } catch {
    return null;
  }
  const setup = currentAudioSetup();
  const key = `${JSON.stringify(setup)}:${raw}`;
  if (cachedAudit && cachedAudit.key === key) return cachedAudit.value;
  let parsed: TimingAuditResult | null = null;
  try {
    const v = JSON.parse(raw ?? "null") as Partial<TimingAuditResult> | null;
    if (
      v &&
      (v.timingSource === "worklet" || v.timingSource === "analyser") &&
      typeof v.rmsScatterMs === "number" &&
      Number.isFinite(v.rmsScatterMs) &&
      typeof v.matched === "number" &&
      sameAudioSetup(v.setup, setup)
    ) {
      parsed = v as TimingAuditResult;
    }
  } catch {
    parsed = null;
  }
  cachedAudit = { key, value: parsed };
  return parsed;
}

/**
 * Audited pipeline noise floor (RMS ms) for the active hardware setup, or 0 when unaudited.
 * Feeds `timingTolerance(..., noiseFloorMs)` so remaining hardware scatter is never blamed on the player.
 */
export function measuredNoiseFloorMs(): number {
  const audit = loadTimingAudit();
  if (!audit || audit.verdict === "insufficient") return 0;
  return Math.max(0, Math.min(35, audit.rmsScatterMs));
}

/**
 * True when timing measurements can safely steer fine scatter verdicts:
 * either an AudioWorklet is capturing sample-exact timestamps, or a self-test on this exact
 * hardware setup verified low pipeline scatter (<= 12 ms RMS).
 * When false, sessions treat fine scatter as informational and only flag gross timing errors.
 */
export function isTimingTrusted(source?: TimingSource): boolean {
  const audit = loadTimingAudit();
  if (audit && audit.verdict !== "insufficient") return audit.rmsScatterMs <= 12;
  return source === "worklet";
}

export interface TimingAuditHandle {
  cancel(): void;
}

/**
 * Runs a live speaker-to-mic timing audit through the active input pipeline.
 * Plays sharp clicks at 120 BPM and reports progress + final `TimingAuditResult`.
 */
export function startTimingAudit(
  input: InputApi,
  opts: {
    onProgress?: (step: number, total: number) => void;
    onDone: (result: TimingAuditResult) => void;
  },
): TimingAuditHandle {
  ensureAudio();
  const ctx = Tone.getContext().rawContext as AudioContext;
  const shots = new OneShots();
  const t0 = ctx.currentTime + AUDIT_LEAD_S;
  const scheduled: number[] = [];
  for (let i = 0; i < AUDIT_CLICKS; i++) {
    const at = t0 + (i * 60) / AUDIT_BPM;
    shots.play(clickBuffer(true), Tone.getDestination(), at);
    scheduled.push(ctxToPerf(ctx, at));
  }
  const detected: number[] = [];
  let lastHit = -Infinity;
  let observedSource: TimingSource = input.timingSource ?? "analyser";
  const attacks = createAttacks();
  const off = input.subscribe((frame) => {
    if (frame.timingSource) observedSource = frame.timingSource;
    const found = attacks(frame);
    for (const a of found) {
      if (a.at - lastHit >= CLICK_GAP_MS) {
        detected.push(a.at);
        lastHit = a.at;
      }
    }
  });

  let step = 0;
  const tickTimer = window.setInterval(() => {
    const now = performance.now();
    const next = scheduled.filter((t) => t <= now).length;
    if (next !== step) {
      step = next;
      opts.onProgress?.(step, AUDIT_CLICKS);
    }
  }, 80);

  const finishMs = AUDIT_LEAD_S * 1000 + (AUDIT_CLICKS * 60000) / AUDIT_BPM + 450;
  let done = false;
  const cleanup = () => {
    off();
    window.clearInterval(tickTimer);
    shots.stopAll();
  };
  const endTimer = window.setTimeout(() => {
    if (done) return;
    done = true;
    cleanup();
    const result = analyzeTimingAudit(scheduled, detected, observedSource);
    if (result.verdict !== "insufficient") saveTimingAudit(result);
    opts.onDone(result);
  }, finishMs);

  return {
    cancel() {
      if (done) return;
      done = true;
      window.clearTimeout(endTimer);
      cleanup();
    },
  };
}
