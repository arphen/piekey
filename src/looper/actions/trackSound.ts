// From a raw take to what a track plays: timing first, then autotune in the background.

import { computeWaveformPeaks, tightenLoopGroove } from "../dsp";
import { detectLoopTransients } from "../onsets";
import { tileNativeBlock } from "../parts";
import { toPlaybackConfig, type InternalLayer } from "../workspace";
import type { LooperCore } from "./core";
import { syncPublicLayers } from "./stage";

/** Give a track its audio: remember it, draw it, and play it if its part is the one on stage. */
export function putLayerAudio(core: LooperCore, layer: InternalLayer, samples: Float32Array): void {
  layer.processedBuffer = samples;
  layer.peaks = computeWaveformPeaks(samples, 140);
  const host = core.parts.find((p) => p.layers.includes(layer));
  if (host?.id === core.activePartId) core.engine.upsertLayer(toPlaybackConfig(layer));
}

/**
 * Autotune `timed` (the track after timing correction) in the background. Until it is ready the track goes
 * on with what it was playing, or plays untuned if it is new or has changed length.
 */
export function tuneLayer(core: LooperCore, layer: InternalLayer, timed: Float32Array, sr: number): void {
  const engine = core.engine;
  const tuner = core.tuner;
  // Without timing correction the recorded block is tuned once and repeated, however long the loop gets
  const whole = timed !== layer.rawBuffer;
  const source = whole ? timed : layer.nativeRawBuffer;
  const key = JSON.stringify(layer.autotune);
  const fill = (samples: Float32Array) =>
    whole ? samples : tileNativeBlock(samples, layer.nativeBars, Math.round((timed.length / source.length) * layer.nativeBars));
  if (layer.tuned?.source === source && layer.tuned.key === key) {
    putLayerAudio(core, layer, fill(layer.tuned.samples));
    return;
  }
  const gen = layer.tuneGen ?? 0;
  let waiting = true;
  const openingLeft = engine.openingLeftS(layer.id);
  if (openingLeft !== null) {
    const timerId = window.setTimeout(() => {
      core.tailTimers.delete(timerId);
      if (waiting && layer.tuneGen === gen && engine.openingLeftS(layer.id) !== null) putLayerAudio(core, layer, timed);
    }, Math.max(0, (openingLeft - 0.3) * 1000));
    core.tailTimers.add(timerId);
  } else if (!engine.hasLayer(layer.id) || layer.processedBuffer.length !== timed.length) {
    putLayerAudio(core, layer, timed);
  }
  const job = tuner.tune(layer.id, source, sr, layer.autotune).then((samples) => {
    waiting = false;
    core.tuning.delete(job);
    if (!samples || layer.tuneGen !== gen) return;
    layer.tuned = { source, key, samples };
    putLayerAudio(core, layer, fill(samples));
    syncPublicLayers(core);
  });
  core.tuning.add(job);
}

/** Reference transients from Layer 1 so overdubs lock to the player's own human pocket. */
export function referenceTransients(core: LooperCore, excludeId?: string): number[] | undefined {
  const first = core.layers[0];
  if (!first || first.id === excludeId) return undefined;
  return first.transientSamples.length >= 2 ? first.transientSamples : undefined;
}

/** Re-process a layer non-destructively from its raw take (timing + optional vocal autotune) and hot-swap onto the audio engine. */
export function processAndPushLayer(core: LooperCore, layer: InternalLayer, totalBeatsCount: number, isLayerOne: boolean): void {
  const engine = core.engine;
  const sr = engine.sampleRate;
  layer.tuneGen = (layer.tuneGen ?? 0) + 1;
  layer.markers = [];
  layer.alignedCount = 0;
  layer.medianErrorBeforeMs = null;
  layer.medianErrorAfterMs = null;
  layer.transientSamples = [];

  let buf: Float32Array = layer.rawBuffer;
  if (layer.tighten > 0 || layer.pocketShiftMs !== 0) {
    const ref = isLayerOne ? undefined : referenceTransients(core, layer.id);
    const res = tightenLoopGroove(layer.rawBuffer, sr, totalBeatsCount, {
      pocketShiftMs: layer.pocketShiftMs,
      tighten: layer.tighten / 100,
      subdivision: 2,
      referenceTransients: ref,
    });
    buf = res.buffer;
    layer.markers = res.markers;
    layer.alignedCount = res.alignedCount;
    layer.medianErrorBeforeMs = res.medianErrorBeforeMs;
    layer.medianErrorAfterMs = res.medianErrorAfterMs;
    layer.transientSamples = detectLoopTransients(buf, sr, { loops: true }).map((t) => t.sample);
  }
  if (layer.autotune.amount > 0) tuneLayer(core, layer, buf, sr);
  else putLayerAudio(core, layer, buf);
}
