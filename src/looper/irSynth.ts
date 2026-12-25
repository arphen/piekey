import { biquad, mulberry32 } from "../audio/dsp";

// Deterministic impulse-response synthesis for the looper's speaker cabinets and reverbs.
// Pure typed-array math: no Web Audio nodes, so it runs once per sample rate and is cached by the caller.

let table: { n: number; cos: Float64Array; sin: Float64Array } | null = null; // the last short one: analysis runs thousands alike

function twiddles(n: number) {
  if (table?.n === n) return table;
  const angle = (_: number, k: number) => (2 * Math.PI * k) / n;
  const at = Array.from({ length: n >> 1 }, angle);
  const made = { n, cos: Float64Array.from(at, Math.cos), sin: Float64Array.from(at, Math.sin) };
  if (n <= 4096) table = made; // a reverb's would hold on to megabytes
  return made;
}

/** In-place radix-2 complex FFT (length must be a power of two). `inverse` includes the 1/N scale. */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  // One twiddle table keeps long transforms accurate (a running product drifts).
  const { cos, sin } = twiddles(n);
  const dir = inverse ? 1 : -1;
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < h; k++) {
        const c = cos[k * step];
        const s = dir * sin[k * step];
        const a = i + k;
        const b = a + h;
        const xr = re[b] * c - im[b] * s;
        const xi = re[b] * s + im[b] * c;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/** A frequency response drawn as [Hz, dB] points, read with straight lines over log frequency. */
export type ResponseCurve = readonly (readonly [number, number])[];

function curveDb(curve: ResponseCurve, hz: number): number {
  if (hz <= curve[0][0]) return curve[0][1] - 18 * Math.log2(curve[0][0] / Math.max(5, hz));
  for (let i = 1; i < curve.length; i++) {
    const [f1, d1] = curve[i];
    if (hz <= f1) {
      const [f0, d0] = curve[i - 1];
      const t = Math.log(hz / f0) / Math.log(f1 / f0);
      // Cosine easing rounds the corners between points
      return d0 + (d1 - d0) * (0.5 - 0.5 * Math.cos(Math.PI * t));
    }
  }
  return curve[curve.length - 1][1];
}

/**
 * Minimum-phase impulse response with the drawn magnitude response (real-cepstrum method). Like a miked
 * speaker, it starts at once: no pre-ringing and no added latency.
 */
export function minimumPhaseIr(curve: ResponseCurve, sampleRate: number, length: number): Float32Array {
  const n = 8192;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let k = 0; k <= n / 2; k++) {
    const db = Math.max(-90, curveDb(curve, Math.max(5, (k * sampleRate) / n)));
    const ln = (db / 20) * Math.LN10;
    re[k] = ln;
    re[(n - k) % n] = ln;
  }
  fft(re, im, true);
  for (let i = 1; i < n / 2; i++) {
    re[i] *= 2;
    re[n - i] = 0;
  }
  im.fill(0);
  fft(re, im);
  for (let k = 0; k < n; k++) {
    const mag = Math.exp(re[k]);
    const ph = im[k];
    re[k] = mag * Math.cos(ph);
    im[k] = mag * Math.sin(ph);
  }
  fft(re, im, true);
  const out = new Float32Array(length);
  const fade = Math.floor(length / 4);
  for (let i = 0; i < length && i < n; i++) {
    const tail = length - i;
    out[i] = re[i] * (tail < fade ? 0.5 - 0.5 * Math.cos((Math.PI * tail) / fade) : 1);
  }
  return out;
}

export interface TailBand {
  /** Upper edge of the band in Hz (the last band runs to the top). */
  toHz: number;
  /** Seconds for this band to fall by 60 dB. */
  t60: number;
  /** Starting level in dB. */
  db: number;
}

/**
 * Dense reverb tail whose bands each fade at their own rate: the highs die first, as in a real room or
 * plate, instead of one filter darkening the whole tail.
 */
export function bandedTail(
  length: number,
  sampleRate: number,
  bands: readonly TailBand[],
  onsetS: number,
  riseS: number,
  seed: number,
): Float32Array {
  const rng = mulberry32(seed);
  const rest = new Float32Array(length);
  // Sum of two uniforms: smoother than plain uniform noise, so single samples do not poke out
  for (let i = 0; i < length; i++) rest[i] = rng() + rng() - 1;
  const out = new Float32Array(length);
  const onset = Math.floor(onsetS * sampleRate);
  const low = new Float32Array(length);
  bands.forEach((band, index) => {
    const last = index === bands.length - 1;
    if (last) low.set(rest);
    else {
      // Two one-pole passes split off everything under `toHz`; the remainder feeds the next band
      const a = 1 - Math.exp((-2 * Math.PI * band.toHz) / sampleRate);
      let s1 = 0;
      let s2 = 0;
      for (let i = 0; i < length; i++) {
        s1 += a * (rest[i] - s1);
        s2 += a * (s1 - s2);
        low[i] = s2;
        rest[i] -= s2;
      }
    }
    // Equal loudness per band before `db`: a narrow band of white noise is quiet
    let e = 0;
    for (let i = 0; i < length; i++) e += low[i] * low[i];
    const norm = Math.pow(10, band.db / 20) / Math.sqrt(Math.max(1e-12, e / length));
    const fall = Math.exp(-6.9078 / (band.t60 * sampleRate));
    let env = norm;
    for (let i = 0; i < length; i++) {
      low[i] *= i < onset ? 0 : env;
      if (i >= onset) env *= fall;
    }
    // Keep a slow-fading band's skirt from holding the highs up after they should be gone
    if (!last) biquad(low, "lowpass", band.toHz * 1.5, 0.707, sampleRate);
    for (let i = onset; i < length; i++) out[i] += low[i];
  });
  const rise = Math.max(1, Math.floor(riseS * sampleRate));
  for (let i = 0; i < rise && onset + i < length; i++) {
    const t = i / rise;
    out[onset + i] *= t * t * (3 - 2 * t);
  }
  return out;
}

/**
 * One reverb spring. High notes travel along a coil more slowly than low ones, so every echo is a
 * chirp and each round trip stretches it further: the "drip" of a spring tank. All round trips are
 * summed in one closed form in the frequency domain.
 */
export function springResponse(
  length: number,
  sampleRate: number,
  spring: { delayS: number; t60: number; cutoffHz: number; dispersion: number; seed: number },
): Float32Array {
  let n = 1;
  while (n < length * 1.2) n <<= 1;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const rng = mulberry32(spring.seed);
  const wobble = Array.from({ length: 5 }, () => [0.0011 + rng() * 0.0032, rng() * Math.PI * 2] as const);
  const df = sampleRate / n;
  let phase = 0;
  for (let k = 1; k < n / 2; k++) {
    const f = k * df;
    const x = f / spring.cutoffHz;
    let t = spring.delayS * (1 + spring.dispersion * Math.min(1.6, x * x));
    // Uneven coils smear the echoes slightly differently at every pitch
    for (const [w, p] of wobble) t += 0.00035 * Math.sin(f * w + p);
    phase -= 2 * Math.PI * t * df;
    const pass = 1 / (1 + Math.pow(x, 14));
    const g = Math.pow(10, (-3 * t) / spring.t60) * pass;
    const hr = g * Math.cos(phase);
    const hi = g * Math.sin(phase);
    // H / (1 + H): the wave flips over at each end of the coil
    const dr = 1 + hr;
    const d = dr * dr + hi * hi;
    re[k] = (hr * dr + hi * hi) / d;
    im[k] = (hi * dr - hr * hi) / d;
    re[n - k] = re[k];
    im[n - k] = -im[k];
  }
  fft(re, im, true);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) out[i] = re[i];
  return out;
}
