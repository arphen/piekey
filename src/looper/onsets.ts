import { fft } from "./irSynth";

// Where the picks and strums are in a finished take. A low string swings slower than the short blocks energy is
// usually measured in, so its own ringing looks like new notes there, and a strum over a chord that still rings
// barely adds energy. So a hit is found by how much of the spectrum jumps at once, then placed by its energy.

export interface LoopTransient {
  sample: number;
  timeS: number;
  strength: number;
}

const COMPRESS = 1000; // log scale from 60 dB below the loudest band up
const LAG_S = 0.016;
const PERIOD = 5; // blocks of 2.7 ms: one swing of the low E string, so its own ups and downs are no attack
const CLEAR_RISE = 0.065; // average rise over the bands, in decades, above what goes on around it
const QUIETEST = 0.0003; // of the loudest frame's power

/** Average rise per frame over quarter-octave bands; a neighbouring band that was already loud (vibrato, a slide) is no rise. */
function spectralRise(x: Float32Array, sampleRate: number, loops: boolean): { rise: Float32Array; power: Float32Array; hop: number } {
  let win = 256;
  while (win * 2 <= sampleRate * 0.024) win *= 2;
  const hop = win / 4;
  const frames = loops ? Math.floor(x.length / hop) : Math.max(0, Math.floor((x.length - win / 2) / hop) + 1); // not past the end, where the cut itself is a jump
  const edges: number[] = [];
  for (let hz = 40; hz < Math.min(11000, sampleRate / 2); hz *= 2 ** 0.25)
    edges.push(Math.max((edges[edges.length - 1] ?? 0) + 1, Math.round((hz * win) / sampleRate)));
  const bands = Math.min(edges.length - 1, edges.filter((e) => e < win / 2).length - 1);
  const window = Float64Array.from({ length: win }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / win));
  const spec = new Float32Array(frames * bands);
  const power = new Float32Array(frames);
  const re = new Float64Array(win);
  const im = new Float64Array(win);
  let top = 1e-9;
  const valueAt = (i: number) => (loops ? x[(i + x.length) % x.length] : i >= 0 && i < x.length ? x[i] : 0);
  // Two frames per transform, one as the real and one as the imaginary part
  for (let f = 0; f < frames; f += 2) {
    const from = f * hop - win / 2;
    for (let i = 0; i < win; i++) {
      re[i] = valueAt(from + i) * window[i];
      im[i] = valueAt(from + hop + i) * window[i];
    }
    fft(re, im);
    for (let b = 0; b < bands; b++) {
      let even = 0;
      let odd = 0;
      for (let k = edges[b]; k < edges[b + 1]; k++) {
        const m = win - k;
        even += (re[k] + re[m]) ** 2 + (im[k] - im[m]) ** 2;
        odd += (im[k] + im[m]) ** 2 + (re[m] - re[k]) ** 2;
      }
      for (const [at, e] of [[f, even / 4], [f + 1, odd / 4]]) if (at < frames) {
        power[at] += e;
        const level = Math.sqrt(e);
        spec[at * bands + b] = level;
        if (level > top) top = level;
      }
    }
  }
  for (let i = 0; i < spec.length; i++) spec[i] = Math.log10(1 + (COMPRESS * spec[i]) / top);
  const lag = Math.max(2, Math.round((LAG_S * sampleRate) / hop));
  const rise = new Float32Array(frames);
  for (let f = loops ? 0 : 1; f < frames; f++) {
    const was = (loops ? (f - lag + frames) % frames : Math.max(0, f - lag)) * bands;
    let sum = 0;
    for (let b = 0; b < bands; b++) {
      const before = Math.max(spec[was + b], spec[was + Math.max(0, b - 1)], spec[was + Math.min(bands - 1, b + 1)]);
      sum += Math.max(0, spec[f * bands + b] - before);
    }
    rise[f] = sum / bands;
  }
  return { rise, power, hop };
}

/**
 * The picks and strums in a take, at the start of each. Within `minGapMs` only the clearest one counts.
 * `loops`: the take repeats, so what comes before its first sample is its end; without this a note right on
 * Beat 1 has nothing to stand out from.
 */
export function detectLoopTransients(
  samples: Float32Array,
  sampleRate: number,
  opts: { minGapMs?: number; sensitivity?: number; loops?: boolean } = {},
): LoopTransient[] {
  if (!(sampleRate >= 8000) || samples.length < sampleRate * 0.016) return [];
  let energy = 0;
  for (let i = 0; i < samples.length; i++) energy = Math.max(energy, Math.abs(samples[i]));
  if (!(energy >= 0.0015) || !Number.isFinite(energy)) return []; // silence, or not sound at all

  const loops = Boolean(opts.loops) && samples.length > sampleRate * 0.25;
  const { rise, power, hop } = spectralRise(samples, sampleRate, loops);
  const wrap = (f: number) => (loops ? (f + rise.length) % rise.length : f);
  const first = (f: number) => (loops ? f : Math.max(0, f));
  const final = (f: number) => (loops ? f : Math.min(rise.length - 1, f));
  let loudest = 0;
  for (const p of power) if (p > loudest) loudest = p;
  const clear = CLEAR_RISE / Math.max(0.4, opts.sensitivity ?? 1);
  const frames = (ms: number) => Math.max(1, Math.round(((ms / 1000) * sampleRate) / hop));
  const beside = frames(32);
  const before = frames(107);
  const after = frames(53);
  const minGap = ((opts.minGapMs ?? 85) / 1000) * sampleRate;

  const hits: LoopTransient[] = [];
  for (let f = 0; f < rise.length; f++) {
    const v = rise[f];
    if (v < clear) continue;
    let highest = true;
    for (let k = first(f - beside); k <= final(f + beside) && highest; k++) if (rise[wrap(k)] > v || (rise[wrap(k)] === v && k < f)) highest = false;
    if (!highest) continue;
    let around = 0;
    let loud = 0;
    const from = first(f - before);
    const to = final(f + after);
    for (let k = from; k <= to; k++) around += rise[wrap(k)];
    for (let k = f; k <= final(f + beside); k++) loud = Math.max(loud, power[wrap(k)]);
    if (v < around / (to - from + 1) + clear || loud < loudest * QUIETEST) continue;

    const sample = attackStart(samples, sampleRate, f * hop, hop, loops);
    hits.push({ sample, timeS: sample / sampleRate, strength: v });
  }
  hits.sort((a, b) => a.sample - b.sample); // in a loop, the first frames can find a note picked just before the end
  const found: LoopTransient[] = [];
  for (const hit of hits) {
    const last = found[found.length - 1];
    if (!last || hit.sample - last.sample >= minGap) found.push(hit);
    else if (hit.strength > last.strength) found[found.length - 1] = hit;
  }
  if (!loops) return found;
  const [head, tail] = [found[0], found[found.length - 1]];
  // One hit across the seam is one
  if (found.length > 1 && head.sample + samples.length - tail.sample < minGap) found.splice(head.strength >= tail.strength ? found.length - 1 : 0, 1);
  return found;
}

/** The first rising edge of the attack whose spectrum had changed most by `centre`. */
function attackStart(x: Float32Array, sampleRate: number, centre: number, hop: number, loops: boolean): number {
  const block = Math.max(16, Math.round(sampleRate * 0.0027));
  const from = centre - Math.round(LAG_S * sampleRate) - 2 * hop - PERIOD * block;
  const to = loops ? centre + hop : Math.min(x.length, centre + hop);
  const valueAt = (i: number) => (loops ? x[(i + x.length) % x.length] : i >= 0 ? x[i] : 0);
  const change = (i: number) => (i > 0 || loops ? valueAt(i) - valueAt(i - 1) : valueAt(i));
  const blocks = Math.floor((to - from) / block);
  const treble = new Float32Array(Math.max(0, blocks));
  for (let b = 0; b < blocks; b++)
    for (let i = from + b * block; i < from + (b + 1) * block; i++) treble[b] += change(i) ** 2;
  let steepest = 0;
  const step = (b: number) => Math.sqrt(treble[b]) - Math.sqrt(Math.max(...treble.subarray(b - PERIOD, b)));
  for (let b = PERIOD; b < blocks; b++) steepest = Math.max(steepest, step(b));
  let at = PERIOD;
  while (at < blocks - 1 && step(at) < steepest * 0.5) at++;

  // Back to where that block's rise begins
  const start = loops ? from + (at - 1) * block : Math.max(0, from + (at - 1) * block);
  const end = Math.min(to, from + (at + 1) * block);
  let peak = 0;
  for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(change(i)));
  for (let i = start; i < end; i++) if (Math.abs(change(i)) >= peak * 0.3) return (i + x.length) % x.length;
  return (start + x.length) % x.length;
}
