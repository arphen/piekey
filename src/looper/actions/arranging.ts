// Blocks: who plays in which round.

import { buildAutoArrangement, clampBlockRepeats, createBlock, duplicateArrangementBlock, moveArrangementBlock, removeArrangementBlock, toggleLayerInBlock } from "../arrangement";
import type { LooperCore } from "./core";

// Song Block Arrangement actions
export function setArrangementMode(core: LooperCore, enabled: boolean): void {
  const { setArrangementModeState, setBlocks, setSoloBlockId } = core.set;
  setArrangementModeState(enabled);
  if (enabled && core.settings.blocks.length === 0 && core.layers.length > 0) {
    setBlocks(buildAutoArrangement(core.layers.map((l) => l.id)));
  }
  if (!enabled) setSoloBlockId(null);
}

export function autoBuildArrangement(core: LooperCore): void {
  const { setBlocks, setSoloBlockId, setArrangementModeState, setStatusNote } = core.set;
  const ids = core.layers.map((l) => l.id);
  if (ids.length === 0) return;
  setBlocks(buildAutoArrangement(ids));
  setSoloBlockId(null);
  setArrangementModeState(true);
  setStatusNote("Built song blocks (Intro → Verse → Chorus → Outro). Click any track cell to customize.");
}

export function addBlock(core: LooperCore, name?: string): void {
  const { setBlocks, setArrangementModeState } = core.set;
  const ids = core.layers.map((l) => l.id);
  setBlocks((prev) => [...prev, createBlock(name ?? `Part ${prev.length + 1}`, ids, 2, true)]);
  setArrangementModeState(true);
}

export function updateBlock(core: LooperCore, id: string, patch: { name?: string; repeats?: number; groove?: boolean }): void {
  const { setBlocks } = core.set;
  setBlocks((prev) =>
    prev.map((b) => {
      if (b.id !== id) return b;
      return {
        ...b,
        name: patch.name !== undefined ? patch.name.slice(0, 18) : b.name,
        repeats: patch.repeats !== undefined ? clampBlockRepeats(patch.repeats) : b.repeats,
        groove: patch.groove !== undefined ? patch.groove : b.groove,
      };
    }),
  );
}

export function toggleBlockLayer(core: LooperCore, blockId: string, layerId: string): void {
  const { setBlocks, setArrangementModeState } = core.set;
  setBlocks((prev) => toggleLayerInBlock(prev, blockId, layerId));
  setArrangementModeState(true);
}

export function duplicateBlock(core: LooperCore, blockId: string): void {
  const { setBlocks } = core.set;
  setBlocks((prev) => duplicateArrangementBlock(prev, blockId));
}

export function moveBlock(core: LooperCore, blockId: string, delta: -1 | 1): void {
  const { setBlocks } = core.set;
  setBlocks((prev) => moveArrangementBlock(prev, blockId, delta));
}

export function removeBlock(core: LooperCore, blockId: string): void {
  const { setBlocks, setSoloBlockId } = core.set;
  setBlocks((prev) => removeArrangementBlock(prev, blockId));
  setSoloBlockId((prev) => (prev === blockId ? null : prev));
}

export function toggleSoloBlock(core: LooperCore, blockId: string): void {
  const { setSoloBlockId, setArrangementModeState } = core.set;
  setSoloBlockId((prev) => (prev === blockId ? null : blockId));
  setArrangementModeState(true);
}
