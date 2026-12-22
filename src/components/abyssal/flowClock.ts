// The pond flows for ever without tearing because it is two ponds. Each is carried along by the
// current from the moment it starts; before one is stretched too far the other has grown over it,
// and only then, unseen, does it start again from a new place in the photographs.

export interface FlowClock {
  /** Position in the cycle, in periods. Pond A restarts at every whole number, pond B halfway between. */
  at: number;
  /** How often each pond has started again: picks the place in the photographs it grows from. */
  a: number;
  b: number;
}

export interface FlowTick {
  clock: FlowClock;
  resetA: boolean;
  resetB: boolean;
}

/** Starts halfway, where pond A is all that shows, still unstretched. */
export const startClock = (): FlowClock => ({ at: 0.5, a: 0, b: 1 });

export function advanceClock(clock: FlowClock, dt: number, period: number): FlowTick {
  const at = clock.at + Math.min(0.25, Math.max(0, dt) / period);
  const resetA = Math.floor(at) > Math.floor(clock.at);
  const resetB = Math.floor(at + 0.5) > Math.floor(clock.at + 0.5);
  return { clock: { at, a: clock.a + (resetA ? 2 : 0), b: clock.b + (resetB ? 2 : 0) }, resetA, resetB };
}

/** How far pond B has taken over, 0–1. Exactly 1 where A restarts and 0 where B does, resting at both ends. */
export function turnOf(clock: FlowClock): number {
  const t = Math.abs(2 * (clock.at - Math.floor(clock.at)) - 1);
  return t * t * (3 - 2 * t);
}

/** Where in the endless lagoon a pond starts: an even, never-repeating scatter (R2 sequence); the first stays home. */
export function placeOf(generation: number): [number, number] {
  if (generation === 0) return [0, 0];
  return [((generation * 0.7548776662) % 1) * 11, ((generation * 0.5698402910) % 1) * 11];
}
