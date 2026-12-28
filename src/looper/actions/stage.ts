// The parts and tracks of the loop as they are, on their way to the screen.

import { combinePartPeaks, partLetter } from "../parts";
import { MAX_REMOVED_ITEMS, type InternalLayer, type InternalPart, type RemovedItem } from "../workspace";
import type { LooperCore } from "./core";

export function setRemoved(core: LooperCore, items: RemovedItem[]): void {
  const { setRestorableName } = core.set;
  core.removed = items.slice(-MAX_REMOVED_ITEMS);
  const last = core.removed[core.removed.length - 1];
  setRestorableName(!last ? null : last.kind === "track" ? last.layer.name : last.part.name);
}

export function rememberRemovedTrack(core: LooperCore, part: InternalPart, layer: InternalLayer): void {
  const { bpm: atBpm, beatsPerBar: atMeter, blocks: atBlocks, arrangementMode: arranged } = core.settings;
  setRemoved(core, [
    ...core.removed,
    {
      kind: "track",
      partId: part.id,
      index: part.layers.indexOf(layer),
      layer,
      bars: part.bars,
      barHistory: [...part.barHistory],
      bpm: atBpm,
      beatsPerBar: atMeter,
      blocks: atBlocks,
      arranged,
    },
  ]);
}

/** A new first take sets its own length (and, in an empty workspace, tempo), so older removals no longer fit. */
export function forgetRemovedBefore(core: LooperCore, partId: string): void {
  const workspaceEmpty = core.parts.every((p) => p.layers.length === 0);
  setRemoved(core, workspaceEmpty ? [] : core.removed.filter((r) => r.kind === "part" || r.partId !== partId));
}

export function getActivePart(core: LooperCore): InternalPart {
  return core.parts.find((p) => p.id === core.activePartId) ?? core.parts[0];
}

export function hasAnyRecordedLayers(core: LooperCore): boolean {
  return core.parts.some((p) => p.layers.length > 0);
}

export function syncPublicLayers(core: LooperCore): void {
  const { setLayers, setParts } = core.set;
  // Keep part letters cleanly ordered A, B, C... and keep internalLayers synced to the active part!
  for (let i = 0; i < core.parts.length; i++) {
    core.parts[i].label = partLetter(i);
  }
  const active = core.parts.find((p) => p.id === core.activePartId) ?? core.parts[0];
  core.layers = active ? active.layers : [];
  setLayers(
    core.layers.map(
      ({ nativeRawBuffer: _nr, rawBuffer: _r, processedBuffer: _p, transientSamples: _t, printGen: _g, tuneGen: _tg, tuned: _td, ...pub }) => pub,
    ),
  );
  setParts(
    core.parts.map((p) => ({
      id: p.id,
      label: p.label,
      name: p.name,
      bars: p.bars,
      repeats: p.repeats,
      groove: p.groove,
      layerCount: p.layers.length,
      layerNames: p.layers.map((l) => l.name),
      hasAudio: p.layers.length > 0,
      peaks: combinePartPeaks(p.layers, 64),
    })),
  );
}

export function clearTailTimers(core: LooperCore): void {
  for (const id of core.tailTimers) window.clearTimeout(id);
  core.tailTimers.clear();
}

export function clearPoll(core: LooperCore): void {
  if (core.pollTimer !== null) {
    window.clearInterval(core.pollTimer);
    core.pollTimer = null;
  }
}

export function clearPendingSaveTimer(core: LooperCore): void {
  if (core.saveTimer !== null) {
    window.clearTimeout(core.saveTimer);
    core.saveTimer = null;
  }
}
