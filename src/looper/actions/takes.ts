// A finished take becomes a track, on the grid or free.

import { addLayerToArrangement } from "../arrangement";
import { alignFreeLoop, cleanRawLoopTake, computeWaveformPeaks, dampPhoneTapThumps, earlyPickSamples, estimatePocketShift, wrapLoopBuffer } from "../dsp";
import { tileNativeBlock } from "../parts";
import { declickSwitchFrames } from "../switchDetector";
import { newTakeLayer, takeSoundFor, type InternalLayer, type InternalPart, type RecordingJob, type TakeSound } from "../workspace";
import { scheduleAutoSave } from "./autosave";
import type { LooperCore } from "./core";
import { forgetRemovedBefore, getActivePart, syncPublicLayers } from "./stage";
import { processAndPushLayer, referenceTransients } from "./trackSound";

const TAIL_WRAP_S = 0.32;
const PRE_ROLL_S = 0.08;
const FREE_PRE_ROLL_S = 0.12;

export function takeSound(core: LooperCore, layerIndex: number, part: InternalPart): TakeSound {
  return takeSoundFor(core.settings, layerIndex, part);
}

/** What was recorded, with any pickup-switch click or phone screen-tap thump taken out. */
function heard(core: LooperCore, from: number, frames: number): Float32Array {
  const { engine, settings, phoneTapFrames } = core;
  const declicked = declickSwitchFrames(engine.extractFrames(from, frames), engine.sampleRate, engine.getSwitchFramesInRange(from, frames));
  if (!settings.onGuitarActive || phoneTapFrames.length === 0) return declicked;
  const tapOffsets = phoneTapFrames
    .filter((f) => f >= from - Math.round(engine.sampleRate * 0.05) && f <= from + frames + Math.round(engine.sampleRate * 0.05))
    .map((f) => f - from);
  return tapOffsets.length > 0 ? dampPhoneTapThumps(declicked, engine.sampleRate, tapOffsets) : declicked;
}

/**
 * While a take is still being recorded: get its first bars ready with their effects, and book them for the
 * loop's Beat 1 as soon as the end is known. Called on every recording poll.
 */
export function followOpening(core: LooperCore, job: RecordingJob, latencyFrames: number): void {
  const engine = core.engine;
  if (job.unquantizedFree) return;
  const sr = engine.sampleRate;
  const barFrames = Math.round((60 / job.bpm) * core.settings.beatsPerBar * sr);
  const recorded = engine.capturedUntil - job.startFrame - latencyFrames;
  const part = core.parts.find((p) => p.id === job.partId) ?? getActivePart(core);

  // Most of a bar covers the wait for the rest of a short take; a long one needs more time for its effects
  const bars = [4, 1.5, 0.7].find((b) => recorded >= barFrames * b) ?? 0;
  if (bars > (job.opening?.bars ?? 0)) {
    const opening = { bars, samples: job.opening?.samples ?? null, lead: job.opening?.lead ?? 0 };
    job.opening = opening;
    const pre = Math.round(PRE_ROLL_S * sr);
    const frames = Math.round(barFrames * bars);
    const captured = heard(core, job.startFrame + latencyFrames - pre, pre + frames);
    const lead = earlyPickSamples(captured, sr, pre);
    const sound = takeSound(core, job.layerIndex, part);
    const dry = cleanRawLoopTake(captured, sr, core.settings.monitorSettings.inputGainDb, false, !sound.prints, core.settings.onGuitarActive, core.settings.wirelessInput).slice(pre - lead);
    const fade = Math.min(frames, Math.round(0.02 * sr));
    for (let i = 0; i < fade; i++) dry[dry.length - 1 - i] *= i / fade;
    for (let i = 0; i < lead && i < 96; i++) dry[i] *= i / 96;
    void sound
      .print(dry, sr, job.bpm, false)
      .then((printed) => {
        const newest = job.opening;
        if (newest && newest !== opening) {
          // A longer opening is on its way already. Until it is ready this one can stand in, but its
          // tuning must not take the other's place in the queue.
          if (!newest.samples) { newest.samples = printed; newest.lead = lead; }
          return null;
        }
        opening.samples = printed;
        opening.lead = lead;
        return sound.autotune.amount > 0 ? core.tuner.tune("opening", printed, sr, sound.autotune) : null;
      })
      .then((tuned) => {
        if (tuned) opening.samples = tuned;
      });
  }

  launchOpeningIfReady(core, job);
}

/** Book (or immediately join in-phase) the pre-rendered opening of `job` once its end frame is known. */
export function launchOpeningIfReady(core: LooperCore, job: RecordingJob): void {
  const engine = core.engine;
  if (job.unquantizedFree || job.endFrame === null || job.openingLayerId || !job.opening?.samples) return;
  const sr = engine.sampleRate;
  const until = job.endFrame - engine.currentFrame;
  if (until > sr) return;
  const part = core.parts.find((p) => p.id === job.partId) ?? getActivePart(core);
  const id = `layer-${core.layerSerial}`;
  const { tone, fx, volume, pan } = takeSound(core, job.layerIndex, part);
  const booked = engine.queueTakeStart({ id, samples: job.opening.samples, tone, fx, volume, pan, muted: false }, job.startFrame + job.loopSamples - job.opening.lead);
  if (!booked) return;
  core.layerSerial++;
  job.openingLayerId = id;
}

/** Hand a take over once: with its effects if they are printed, never dry first and changed a moment later. */
export function deliverTake(core: LooperCore, layer: InternalLayer, sound: TakeSound, dryRaw: Float32Array, bpm: number, first: boolean): void {
  const gen = (layer.printGen ?? 0) + 1;
  layer.printGen = gen;
  const commit = (samples: Float32Array) => {
    // The track itself, not its id: another loop opened meanwhile has a "layer-1" too
    const host = core.parts.find((p) => p.layers.includes(layer));
    if (!host || layer.printGen !== gen) return;
    layer.nativeRawBuffer = samples;
    layer.rawBuffer = tileNativeBlock(samples, layer.nativeBars, host.bars);
    if (host.id === core.activePartId) processAndPushLayer(core, layer, host.bars * core.settings.beatsPerBar, first);
    else {
      layer.processedBuffer = layer.rawBuffer;
      layer.peaks = computeWaveformPeaks(layer.rawBuffer, 140);
    }
    core.dirtyAudioIds.add(layer.id);
    syncPublicLayers(core);
    scheduleAutoSave(core);
  };
  if (!sound.prints) return commit(dryRaw);
  const printing = sound.print(dryRaw, layer.sampleRate, bpm).then(commit).finally(() => { core.tuning.delete(printing); });
  core.tuning.add(printing); // an export waits for it
}

/** A recording has ended: it becomes a track of its loop, which plays on. */
export function finishTake(core: LooperCore, job: RecordingJob): void {
  core.engine.setCountOutBoundary(null);
  core.set.setPendingCut(null);
  const part = core.parts.find((p) => p.id === job.partId) ?? getActivePart(core);
  if (job.kind === "first") forgetRemovedBefore(core, part.id);
  const note = job.unquantizedFree ? finishFree(core, job, part) : finishOnGrid(core, job, part);
  syncPublicLayers(core);
  scheduleAutoSave(core);
  core.drumsPlaying = false;
  core.set.setDrumsPlaying(false);
  core.set.setPhase("playing");
  core.set.setStatusNote(note);
}

function addTrack(core: LooperCore, part: InternalPart, layer: InternalLayer): void {
  part.layers = [...part.layers, layer];
  part.barHistory = []; // recording at the current expanded length commits any manual x2 step before it
  core.layers = part.layers;
  core.engineLayersSynced = true;
  core.dirtyAudioIds.add(layer.id);
  core.set.setBlocks((blocks) => addLayerToArrangement(blocks, layer.id));
}

/** Playing without a tempo: the loop's length, tempo and seam are found in what was played. */
function finishFree(core: LooperCore, job: RecordingJob, part: InternalPart): string {
  const { engine, settings } = core;
  const sr = engine.sampleRate;
  const stopFrame = job.freeStopFrame ?? Math.min(engine.currentFrame, engine.capturedUntil);
  const pre = Math.round(FREE_PRE_ROLL_S * sr);
  const stopSample = pre + Math.max(Math.round(sr * 0.5), stopFrame - job.startFrame);
  const extraTail = Math.max(Math.round(sr * 0.06), engine.capturedUntil - stopFrame);
  const frames = stopSample + Math.min(Math.round(sr * 0.35), Math.max(0, extraTail));
  const captured = heard(core, job.startFrame - pre, frames);
  engine.endCaptureRetention();
  const sound = takeSound(core, 0, part);
  const { buffer, startSample, loopSamples, estimatedBars: bars, estimatedBpm: bpm } = alignFreeLoop(captured, sr, stopSample, {
    beatsPerBar: settings.beatsPerBar,
    preferredBpm: settings.bpm,
    unityGain: true,
    inputGainDb: settings.monitorSettings.inputGainDb,
    limitPeak: !sound.prints,
    onGuitar: settings.onGuitarActive,
    autoLevel: settings.wirelessInput,
  });
  const totalBeats = bars * settings.beatsPerBar;
  core.set.setBpmState(bpm);
  core.set.setActiveBars(bars);
  part.bars = bars;

  const layer = newTakeLayer(`layer-${core.layerSerial++}`, sound, buffer, sr, bars, {
    tighten: settings.autoAlign ? Math.min(35, settings.defaultTighten) : 0,
    tailWrapped: true,
  });
  part.layers = [];
  addTrack(core, part, layer);
  const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settings.offsetTrimMs);
  const latencyFrames = Math.round((latencyMs / 1000) * sr);
  const loopOriginS = (job.startFrame - pre + startSample - latencyFrames) / sr;
  engine.reanchorLoop({
    bpm,
    beatsPerBar: settings.beatsPerBar,
    totalBeats,
    loopSamples,
    cycleStartTime: job.freeStopFrame !== undefined && loopOriginS > 0 ? loopOriginS : engine.currentTime + 0.06,
  });
  layer.peaks = computeWaveformPeaks(buffer, 140);
  deliverTake(core, layer, sound, buffer, bpm, true);
  return `${part.label} · ${bars}b at ~${bpm} bpm.`;
}

/** Recorded to a tempo: the first track sets the loop, later ones lie over it, perhaps for several rounds. */
function finishOnGrid(core: LooperCore, job: RecordingJob, part: InternalPart): string {
  const { engine, settings } = core;
  const first = job.kind === "first";
  const rounds = job.kind === "overdub" ? Math.max(1, job.expandCycles ?? 1) : 1;
  if (rounds > 1 && part.layers.length > 0) lengthenLoop(core, job, part);

  const sound = takeSound(core, job.layerIndex, part);
  const recording = recordedTake(core, job, !sound.prints);
  const dry = recording.build(recording.complete);
  // The take is built once more when its ring-out is in; an overdub armed meanwhile must not free its audio
  if (!recording.complete) engine.holdCapture(recording.from, recording.latencyMs / 1000 + 3);
  engine.endCaptureRetention();

  // Align to Layer 1 for overdubs, or to the drum/click grid for Layer 1 when Auto-Align is on.
  const hasGrid = settings.groove !== "off" && !settings.grooveMuted;
  const pocket = settings.autoAlign && (!first || hasGrid)
    ? estimatePocketShift(dry, engine.sampleRate, job.totalBeats, { referenceTransients: first ? undefined : referenceTransients(core) })
    : { shiftMs: 0 };
  const layer = newTakeLayer(job.openingLayerId ?? `layer-${core.layerSerial++}`, sound, dry, engine.sampleRate, job.bars, {
    pocketShiftMs: pocket.shiftMs,
    tighten: settings.autoAlign ? settings.defaultTighten : 0,
    tailWrapped: recording.complete,
  });
  if (first) part.bars = job.bars;
  addTrack(core, part, layer);
  if (first && job.reanchorOnFinish) {
    core.set.setActiveBars(job.bars);
    anchorAt(core, job); // the loop plays at once, at the exact beat the player is on
  }
  startPlaying(core, job, layer, sound, dry, recording);
  // Fade a plain click once the first track is rolling, so the guitar is heard alone.
  if (first && settings.autoFadeClick && settings.groove === "click") core.set.setGrooveMuted(true);

  const shifted = pocket.shiftMs !== 0 ? ` · pocket ${pocket.shiftMs > 0 ? "+" : ""}${pocket.shiftMs} ms` : "";
  const tightened = layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null && layer.alignedCount > 0
    ? ` · tightened ±${layer.medianErrorBeforeMs}→±${layer.medianErrorAfterMs} ms`
    : "";
  return first
    ? `${part.label} · ${part.name} looping (${job.bars}b)${shifted}${tightened}.`
    : `${layer.name} added to ${part.label}${rounds > 1 ? ` (expanded ×${rounds} to ${job.bars} bars)` : ""}${shifted}${tightened}.`;
}

function anchorAt(core: LooperCore, job: RecordingJob): void {
  core.engine.reanchorLoop({
    bpm: job.bpm,
    beatsPerBar: core.settings.beatsPerBar,
    totalBeats: job.totalBeats,
    loopSamples: job.loopSamples,
    cycleStartTime: job.startFrame / core.engine.sampleRate,
  });
}

/**
 * An overdub went over several rounds of the loop (8 or 16 bars over a 4-bar riff): every other track is
 * repeated from its own native audio, so undoing the overdub gives the short loop back untouched.
 */
function lengthenLoop(core: LooperCore, job: RecordingJob, part: InternalPart): void {
  for (const layer of part.layers) layer.rawBuffer = tileNativeBlock(layer.nativeRawBuffer, layer.nativeBars, job.bars);
  part.bars = job.bars;
  part.barHistory = [];
  core.set.setActiveBars(job.bars);
  anchorAt(core, job);
  part.layers.forEach((layer, i) => processAndPushLayer(core, layer, job.totalBeats, i === 0));
}

interface RecordedTake {
  /** First frame of it, a little before the loop's Beat 1. */
  from: number;
  latencyMs: number;
  latencyFrames: number;
  /** Its ring-out has been recorded too. */
  complete: boolean;
  /** The clean take as one round of the loop, with its ring-out folded over the start or cut short. */
  build(ringOut: boolean): Float32Array;
}

function recordedTake(core: LooperCore, job: RecordingJob, limitPeak: boolean): RecordedTake {
  const { engine, settings } = core;
  const sr = engine.sampleRate;
  const latencyMs = Math.max(0, engine.estimatedRoundTripMs() + settings.offsetTrimMs);
  const latencyFrames = Math.round((latencyMs / 1000) * sr);
  const pre = Math.round(PRE_ROLL_S * sr);
  const ring = Math.round(TAIL_WRAP_S * sr);
  const from = job.startFrame + latencyFrames - pre;
  const ringTarget = job.endFrame !== null ? job.endFrame + latencyFrames + ring + 128 : Infinity;
  return {
    from,
    latencyMs,
    latencyFrames,
    complete: job.endFrame !== null && engine.capturedUntil >= ringTarget,
    build(ringOut) {
      const captured = heard(core, from, pre + job.loopSamples + (ringOut ? ring : Math.round(0.03 * sr)));
      const round = wrapLoopBuffer(captured, sr, pre, job.loopSamples, { tailMs: ringOut ? TAIL_WRAP_S * 1000 : 25, seamMs: 12 });
      // Printed takes go straight into the offline amp/limiter, so keep full inputGainDb headroom as live headphones do.
      return cleanRawLoopTake(round, sr, settings.monitorSettings.inputGainDb, true, limitPeak, settings.onGuitarActive, settings.wirelessInput);
    },
  };
}

/** The new track sounds from the loop's first beat on: its opening, then the take with its effects, then its ring-out. */
function startPlaying(core: LooperCore, job: RecordingJob, layer: InternalLayer, sound: TakeSound, dry: Float32Array, recording: RecordedTake): void {
  const { engine } = core;
  const first = job.kind === "first";
  const deliver = (samples: Float32Array) => deliverTake(core, layer, sound, samples, job.bpm, first);
  const sr = engine.sampleRate;
  // finishOnGrid already waited for `endFrame + latencyFrames`; wait only for the remaining ring-out + one worklet chunk.
  const ringNeeded = (job.endFrame ?? engine.currentFrame) + recording.latencyFrames + Math.round(TAIL_WRAP_S * sr) + 2048;
  const remainingS = engine.capturedUntil > 0 ? Math.max(0.05, (ringNeeded - engine.capturedUntil) / sr + 0.04) : TAIL_WRAP_S + 0.08;
  const ringOutMs = Math.round(remainingS * 1000);
  layer.peaks = computeWaveformPeaks(dry, 140);
  const openingLeft = job.openingLayerId ? engine.openingLeftS(layer.id) : null;
  if (openingLeft === null) {
    // Wait the ~15-40 ms for offline printing instead of flashing dry DI audio before the amp snaps in.
    deliver(dry);
  } else {
    // Its opening is playing already. Should the effects take longer than that lasts, carry on without them
    // until they are ready.
    later(core, Math.max(0, (openingLeft - 0.15) * 1000), () => {
      if (engine.openingLeftS(layer.id) !== null) processAndPushLayer(core, layer, job.totalBeats, first);
    });
    // The take is complete already, or its opening will not last until its ring-out has been added
    if (recording.complete || openingLeft * 1000 < ringOutMs + 250) deliver(dry);
  }
  if (!recording.complete) later(core, ringOutMs, () => {
    if (!core.parts.some((p) => p.layers.includes(layer))) return; // removed meanwhile
    layer.tailWrapped = true;
    deliver(recording.build(true));
  });
}

function later(core: LooperCore, ms: number, run: () => void): void {
  const timer = window.setTimeout(() => {
    core.tailTimers.delete(timer);
    run();
  }, ms);
  core.tailTimers.add(timer);
}
