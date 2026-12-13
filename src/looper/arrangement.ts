// Pure song/block arrangement model for the multi-track guitar looper.
//
// Each ArrangementBlock represents a section of a song (e.g. Intro, Verse, Chorus, Outro)
// that plays a chosen subset of recorded layers + groove for `repeats` consecutive loop cycles.

export interface ArrangementBlock {
  id: string;
  name: string;
  repeats: number; // 1..16 consecutive cycles of the base loop
  activeLayerIds: string[];
  groove: boolean;
}

export interface ResolvedArrangementPosition {
  blockIndex: number;
  block: ArrangementBlock;
  repeatIndex: number; // 0..block.repeats-1
  cycleInSong: number; // 0..totalCycles-1
  totalCycles: number;
  blockStartCycle: number;
}

export const SECTION_NAMES = ["Intro", "Verse", "Chorus", "Bridge", "Solo", "Break", "Outro"] as const;

export const MIN_BLOCK_REPEATS = 1;
export const MAX_BLOCK_REPEATS = 16;

let blockSerial = 1;

export function clampBlockRepeats(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.max(MIN_BLOCK_REPEATS, Math.min(MAX_BLOCK_REPEATS, Math.round(n)));
}

export function createBlock(
  name: string,
  activeLayerIds: readonly string[],
  repeats = 1,
  groove = true,
  id?: string,
): ArrangementBlock {
  return {
    id: id ?? `blk-${blockSerial++}`,
    name: name.trim() || "Section",
    repeats: clampBlockRepeats(repeats),
    activeLayerIds: [...new Set(activeLayerIds)],
    groove,
  };
}

export function totalArrangementCycles(blocks: readonly ArrangementBlock[]): number {
  return blocks.reduce((sum, b) => sum + clampBlockRepeats(b.repeats), 0);
}

export function totalArrangementBars(blocks: readonly ArrangementBlock[], loopBars: number): number {
  return totalArrangementCycles(blocks) * Math.max(1, loopBars);
}

/** Resolve any 0-based transport cycle index onto the repeating song block sequence. */
export function resolveArrangementCycle(
  blocks: readonly ArrangementBlock[],
  cycleIndex: number,
): ResolvedArrangementPosition | null {
  if (blocks.length === 0) return null;
  const totalCycles = totalArrangementCycles(blocks);
  if (totalCycles <= 0) return null;
  const cycleInSong = ((Math.floor(cycleIndex) % totalCycles) + totalCycles) % totalCycles;
  let cursor = 0;
  for (let i = 0; i < blocks.length; i++) {
    const reps = clampBlockRepeats(blocks[i].repeats);
    if (cycleInSong < cursor + reps) {
      return {
        blockIndex: i,
        block: blocks[i],
        repeatIndex: cycleInSong - cursor,
        cycleInSong,
        totalCycles,
        blockStartCycle: cursor,
      };
    }
    cursor += reps;
  }
  return {
    blockIndex: 0,
    block: blocks[0],
    repeatIndex: 0,
    cycleInSong: 0,
    totalCycles,
    blockStartCycle: 0,
  };
}

/** Toggle a single layer's active state inside one arrangement block. */
export function toggleLayerInBlock(
  blocks: readonly ArrangementBlock[],
  blockId: string,
  layerId: string,
): ArrangementBlock[] {
  return blocks.map((b) => {
    if (b.id !== blockId) return b;
    const has = b.activeLayerIds.includes(layerId);
    return {
      ...b,
      activeLayerIds: has ? b.activeLayerIds.filter((id) => id !== layerId) : [...b.activeLayerIds, layerId],
    };
  });
}

/** When a new track is recorded, include it in all existing blocks (or create a default block). */
export function addLayerToArrangement(
  blocks: readonly ArrangementBlock[],
  layerId: string,
): ArrangementBlock[] {
  if (blocks.length === 0) {
    return [createBlock("Main", [layerId], 2, true)];
  }
  return blocks.map((b) =>
    b.activeLayerIds.includes(layerId) ? b : { ...b, activeLayerIds: [...b.activeLayerIds, layerId] },
  );
}

export function removeLayerFromArrangement(
  blocks: readonly ArrangementBlock[],
  layerId: string,
): ArrangementBlock[] {
  return blocks.map((b) => ({
    ...b,
    activeLayerIds: b.activeLayerIds.filter((id) => id !== layerId),
  }));
}

export function duplicateArrangementBlock(
  blocks: readonly ArrangementBlock[],
  blockId: string,
): ArrangementBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  if (idx < 0) return [...blocks];
  const src = blocks[idx];
  const copy = createBlock(src.name, src.activeLayerIds, src.repeats, src.groove);
  const next = [...blocks];
  next.splice(idx + 1, 0, copy);
  return next;
}

export function moveArrangementBlock(
  blocks: readonly ArrangementBlock[],
  blockId: string,
  delta: -1 | 1,
): ArrangementBlock[] {
  const idx = blocks.findIndex((b) => b.id === blockId);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= blocks.length) return [...blocks];
  const next = [...blocks];
  const [item] = next.splice(idx, 1);
  next.splice(target, 0, item);
  return next;
}

export function removeArrangementBlock(
  blocks: readonly ArrangementBlock[],
  blockId: string,
): ArrangementBlock[] {
  if (blocks.length <= 1) return [...blocks];
  return blocks.filter((b) => b.id !== blockId);
}

/** Build a musical multi-section arrangement (Intro → Verse → Chorus → Outro) from the recorded layers. */
export function buildAutoArrangement(layerIds: readonly string[]): ArrangementBlock[] {
  if (layerIds.length === 0) return [];
  const first = [layerIds[0]];
  if (layerIds.length === 1) {
    return [
      createBlock("Intro", first, 1, false),
      createBlock("Main", first, 2, true),
      createBlock("Outro", first, 1, false),
    ];
  }
  if (layerIds.length === 2) {
    return [
      createBlock("Intro", first, 1, false),
      createBlock("Verse", first, 2, true),
      createBlock("Chorus", layerIds, 2, true),
      createBlock("Outro", first, 1, false),
    ];
  }
  const verseLayers = layerIds.slice(0, 2);
  const breakLayers = [layerIds[0], layerIds[layerIds.length - 1]];
  return [
    createBlock("Intro", first, 1, false),
    createBlock("Verse", verseLayers, 2, true),
    createBlock("Chorus", layerIds, 2, true),
    createBlock("Break", breakLayers, 1, false),
    createBlock("Chorus", layerIds, 2, true),
    createBlock("Outro", first, 1, false),
  ];
}
