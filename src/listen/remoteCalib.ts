// Shared 10-click acoustic/pluck timing calibration for Piekey's wireless phone mic.
// Measures input lag on the shared AudioContext clock (up to 650 ms) and saves both
// Practice/Sing/Studio (`saveLatency`) and Looper (`saveLooperRoundTripMs`) in one pass.

import * as Tone from "tone";
import { ensureAudio } from "../audio/context";
import { ctxToPerf, fitLatency, outputDelayMs, saveLatency } from "../audio/latency";
import { clickBuffer, OneShots } from "../audio/samples";
import { saveLooperOffsetTrim, saveLooperRoundTripMs } from "../looper/presets";
import { createAttacks } from "./attacks";
import type { InputFrame } from "./useInput";

const CALIB_CLICKS = 10;
const CALIB_BPM = 75; // 800 ms/beat leaves room for up to 620 ms wireless latency without colliding with the next click
const CALIB_LEAD_S = 0.9;
const CALIB_GAP_MS = 240;

export interface RemoteCalibProgress {
  played: number;
  total: number;
  heard: number;
}

export interface RemoteCalibResult {
  inputLagMs: number | null;
  looperRoundTripMs: number | null;
  message: string;
}

export interface RemoteCalibHandle {
  cancel(): void;
}

/**
 * Run a 10-click timing calibration on the active input stream.
 * Accepts either direct speaker clicks bleeding into the phone mic (hold phone near speakers)
 * or guitar plucks / claps on each click (when using headphones).
 */
export function startRemoteMicCalibration(
  subscribe: (fn: (frame: InputFrame) => void) => () => void,
  callbacks: {
    onProgress(progress: RemoteCalibProgress): void;
    onDone(result: RemoteCalibResult): void;
  },
): RemoteCalibHandle {
  let cancelled = false;
  let offInput: (() => void) | null = null;
  let progressTimer: number | null = null;
  let finishTimer: number | null = null;
  const shots = new OneShots();

  const cleanup = () => {
    cancelled = true;
    offInput?.();
    offInput = null;
    if (progressTimer !== null) {
      window.clearInterval(progressTimer);
      progressTimer = null;
    }
    if (finishTimer !== null) {
      window.clearTimeout(finishTimer);
      finishTimer = null;
    }
    shots.stopAll();
  };

  callbacks.onProgress({ played: 0, total: CALIB_CLICKS, heard: 0 });

  void (async () => {
    try {
      ensureAudio();
      await Tone.start();
      if (cancelled) return;
      const ctx = Tone.getContext().rawContext as AudioContext;
      if (ctx.state !== "running") await ctx.resume().catch(() => undefined);
      if (cancelled) return;

      const spb = 60 / CALIB_BPM;
      const t0 = ctx.currentTime + CALIB_LEAD_S;
      const clicks: number[] = [];
      for (let i = 0; i < CALIB_CLICKS; i++) {
        const at = t0 + i * spb;
        shots.play(clickBuffer(i % 4 === 0), Tone.getDestination(), at, i % 4 === 0 ? 0.85 : 0.65);
        clicks.push(ctxToPerf(ctx, at));
      }

      const heardTimes: number[] = [];
      const attacks = createAttacks();
      let floor = Infinity;
      let lastAt = -Infinity;
      offInput = subscribe((f) => {
        const found = attacks(f);
        let hitAt: number | null = null;
        if (found.length > 0) {
          const candidate = found[found.length - 1].at;
          if (candidate - lastAt > CALIB_GAP_MS) hitAt = candidate;
        } else if (f.rms > floor * 2.1 && f.rms > 0.012 && f.now - lastAt > CALIB_GAP_MS) {
          hitAt = f.now;
        }
        floor = Math.min(floor * 1.02, f.rms || floor);
        if (hitAt !== null) {
          lastAt = hitAt;
          heardTimes.push(hitAt);
        }
      });

      progressTimer = window.setInterval(() => {
        const elapsed = ctx.currentTime - t0;
        const played = Math.max(0, Math.min(CALIB_CLICKS, Math.floor(elapsed / spb) + 1));
        callbacks.onProgress({ played, total: CALIB_CLICKS, heard: heardTimes.length });
      }, 70);

      finishTimer = window.setTimeout(() => {
        const ms = fitLatency(clicks, heardTimes);
        const outMs = outputDelayMs(ctx);
        cleanup();
        if (ms !== null) {
          const loopRt = Math.max(0, Math.min(650, Math.round(outMs + ms)));
          saveLatency(ms);
          saveLooperRoundTripMs(loopRt);
          saveLooperOffsetTrim(0);
          callbacks.onDone({
            inputLagMs: ms,
            looperRoundTripMs: loopRt,
            message: `Calibrated: ${ms} ms input lag (${loopRt} ms looper sync).`,
          });
        } else {
          callbacks.onDone({
            inputLagMs: null,
            looperRoundTripMs: null,
            message: "Could not lock onto clicks — hold phone closer to speakers or pluck louder on each beat.",
          });
        }
      }, Math.round((CALIB_LEAD_S + CALIB_CLICKS * spb + 0.7) * 1000));
    } catch {
      cleanup();
      callbacks.onDone({
        inputLagMs: null,
        looperRoundTripMs: null,
        message: "Audio could not start for calibration. Click once on your laptop and try again.",
      });
    }
  })();

  return { cancel: cleanup };
}
