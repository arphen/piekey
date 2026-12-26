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
/** Barely there: it used to work from -22 dBFS on, so the whole band swelled up again after every beat. */
export const GLUE = { threshold: -10, ratio: 1.6, knee: 10, attack: 0.03, release: 0.35 } as const;
/** Two native DynamicsCompressorNodes (GLUE + LIMITER) in buildMaster each add 6 ms of browser look-ahead. */
export const MASTER_BUS_DELAY_S = 0.012;

/**
 * How far browsers lift a compressor's output: 0.6 of what it would take off a signal at full scale. The master
 * bus takes both lifts back out, so what goes in quietly comes out as it was and the make-up gain is only what
 * volume.ts says. The curve in the knee is the one every browser inherited: it bends from the threshold on,
 * and `bend` is what makes it as flat as `ratio` where the knee ends. Knees up to full scale only.
 */
export function autoMakeupDb({ threshold, ratio, knee }: { threshold: number; ratio: number; knee: number }): number {
  const from = 10 ** (threshold / 20);
  const to = 10 ** ((threshold + knee) / 20);
  const curve = (x: number, bend: number) => from + (1 - Math.exp(-bend * (x - from))) / bend;
  let kneeEnd = threshold;
  if (knee > 0) {
    const slope = (bend: number) => (Math.exp(-bend * (to - from)) * to) / curve(to, bend); // dB out per dB in
    let low = 0.01;
    let high = 10000;
    for (let i = 0; i < 40; i++) {
      const mid = Math.sqrt(low * high);
      if (slope(mid) > 1 / ratio) low = mid;
      else high = mid;
    }
    kneeEnd = 20 * Math.log10(curve(to, low));
  }
  return -0.6 * (kneeEnd - (threshold + knee) / ratio);
}
