// The arrangement as the engine plays it: which block a round belongs to, and so which tracks and drums are in it.

import { resolveArrangementCycle, type ArrangementBlock } from "./arrangement";

export class ArrangementGates {
  private enabled = false;
  private blocks: ArrangementBlock[] = [];
  private soloId: string | null = null;

  set(opts: { enabled: boolean; blocks: ArrangementBlock[]; soloBlockId: string | null }): void {
    this.enabled = opts.enabled;
    this.blocks = opts.blocks;
    this.soloId = opts.soloBlockId;
  }

  get active(): boolean {
    return this.enabled && this.blocks.length > 0;
  }

  /** The block played in this round, or null where everything plays. */
  block(cycle: number): ArrangementBlock | null {
    if (!this.active) return null;
    return this.blocks.find((b) => b.id === this.soloId) ?? resolveArrangementCycle(this.blocks, cycle)?.block ?? null;
  }
}
