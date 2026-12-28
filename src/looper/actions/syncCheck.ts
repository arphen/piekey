// Ten clicks played back into the microphone tell how late a recording arrives.

import * as Tone from "tone";
import { clickBuffer, OneShots } from "../../audio/samples";
import { createBus } from "../../audio/volume";
import { fitLooperRoundTripMs } from "../dsp";
import { saveLooperOffsetTrim, saveLooperRoundTripMs } from "../presets";
import type { LooperCore } from "./core";
import { prepareForRecording } from "./recording";

/** Built-in 10-click Sync Check: measures round-trip hardware lag using Piekey's proven `fitLatency`. */
export function cancelCalibration(core: LooperCore): void {
  const { setCalibration, setPhase } = core.set;
  core.actionGen++;
  core.calibCleanup?.();
  core.calibCleanup = null;
  setCalibration(null);
  if (core.now.phase === "calibrating") {
    setPhase(core.layers.length > 0 ? "stopped" : "empty");
  }
}

export function startCalibration(core: LooperCore): void {
  const { setPhase, setCalibration, setOffsetTrimState, setCalibRevision, setStatusNote } = core.set;
  const gen = ++core.actionGen;
  void (async () => {
    const ok = await prepareForRecording(core);
    if (!ok || !core.alive || !core.now.active || core.actionGen !== gen) return;
    const engine = core.engine;
    engine.stopTransport();
    core.calibCleanup?.();

    const totalClicks = 10;
    // 75 BPM (800 ms/beat) leaves room to measure up to 600 ms round-trip (Continuity iPhone mic / Bluetooth)
    // without colliding with the next click.
    const calibBpm = 75;
    const spb = 60 / calibBpm;
    const rawCtx = Tone.getContext().rawContext as AudioContext;
    const sr = engine.sampleRate;
    const out = createBus("click", -2);
    const shots = new OneShots();
    const t0 = rawCtx.currentTime + 0.35;
    const originFrame = Math.max(0, Math.round((t0 - 0.12) * sr));
    const clickLocalFrames: number[] = [];

    // Record directly on LooperAudioEngine's own AudioWorklet capture ring buffer so we measure
    // the EXACT end-to-end round-trip on the same AudioContext clock that recording uses!
    engine.beginCaptureRetention(originFrame);

    for (let i = 0; i < totalClicks; i++) {
      const at = t0 + i * spb;
      clickLocalFrames.push(Math.round(at * sr) - originFrame);
      shots.play(clickBuffer(i % 4 === 0), out.node, at, i % 4 === 0 ? 0.78 : 0.56);
    }

    // Live visual hit counter while the user plucks/claps along.
    let liveHits = 0;
    let prevRms = 0;
    let lastHitAt = 0;
    engine.setInputRmsListener((rms) => {
      const nowMs = performance.now();
      if (rms > 0.014 && rms > prevRms * 1.9 && nowMs - lastHitAt > 240) {
        liveHits++;
        lastHitAt = nowMs;
      }
      prevRms = prevRms * 0.7 + rms * 0.3;
    });

    setPhase("calibrating");
    setCalibration({
      running: true,
      beatsPlayed: 0,
      totalBeats: totalClicks,
      heardCount: 0,
      message: "Pluck or clap right on each click (or hold mic near speakers)…",
    });

    const progressTimer = window.setInterval(() => {
      const elapsed = rawCtx.currentTime - t0;
      const played = Math.max(0, Math.min(totalClicks, Math.floor(elapsed / spb) + 1));
      setCalibration((prev) =>
        prev ? { ...prev, beatsPlayed: played, heardCount: liveHits } : null,
      );
    }, 60);

    const finishTimer = window.setTimeout(() => {
      const totalFrames = Math.round((totalClicks * spb + 0.65) * sr);
      const captured = engine.extractFrames(originFrame, totalFrames);
      cleanup();
      const fitted = fitLooperRoundTripMs(captured, sr, clickLocalFrames);
      if (fitted !== null) {
        saveLooperRoundTripMs(fitted.roundTripMs);
        saveLooperOffsetTrim(0);
        setOffsetTrimState(0);
        setCalibRevision((r) => r + 1);
        setStatusNote(
          `Sync calibrated! Measured ${fitted.roundTripMs} ms true round-trip (±${fitted.scatterMs} ms across ${fitted.matchedCount} hits) — tracks will lock dead-on.`,
        );
      } else {
        setStatusNote("Could not read a steady pulse — try plucking louder on the clicks, or nudge Sync trim manually.");
      }
      setCalibration(null);
      setPhase(core.layers.length > 0 ? "stopped" : "empty");
    }, Math.round((totalClicks * spb + 0.75) * 1000));

    const cleanup = () => {
      window.clearInterval(progressTimer);
      window.clearTimeout(finishTimer);
      engine.setInputRmsListener(null);
      engine.endCaptureRetention();
      shots.stopAll();
      try { out.dispose(); } catch { /* ignore */ }
    };
    core.calibCleanup = cleanup;
  })();
}
