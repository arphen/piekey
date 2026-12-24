// The last stage before the speakers. A sound card cuts off anything above full scale, which is heard as
// harsh crackle, so the mix has to end below it however many tracks are stacked.

export const CEILING = 0.98;
const KNEE = 0.86; // untouched below this
/** The curve is read over this many times full scale. */
export const CEILING_RANGE = 4;

/** Straight through up to KNEE, then easing into CEILING. `x` is the sample divided by CEILING_RANGE. */
export function ceilingShape(x: number): number {
  const u = x * CEILING_RANGE;
  const a = Math.abs(u);
  if (a <= KNEE) return u;
  return Math.sign(u) * (KNEE + (CEILING - KNEE) * Math.tanh((a - KNEE) / (CEILING - KNEE)));
}

/**
 * Knee 0 matters: Tone.Limiter leaves the browser's 30 dB knee in place, and so lets peaks through at twice
 * full scale. The release is slow enough not to follow the waves of a low string.
 */
export const LIMITER = { threshold: -1.5, ratio: 20, knee: 0, attack: 0.002, release: 0.1 } as const;
/** Browsers lift a compressor's output by 0.6 of its reduction at full scale; taken back out here. */
export const LIMITER_MAKEUP_DB = -LIMITER.threshold * (1 - 1 / LIMITER.ratio) * 0.6;
