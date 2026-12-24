import { afterEach, describe, expect, it } from "vitest";
import { ghostSpot } from "../components/coach/shared";
import { OPEN_MIDI } from "../core/scales";
import { applyProfile, fitProfile, type StringTake } from "../listen/calibration";
import {
  classifyString,
  createStretch,
  createStringTracker,
  extractHarmonicSignature,
  fitStringModel,
  getActiveStringModel,
  predictBeta,
  predictHiLoDb,
  setActiveStringModel,
  STOCK_STRING_MODEL,
  type HarmonicSignature,
  type StringModel,
} from "../listen/stringDetect";
import { renderFrame } from "../listen/virtualGuitar";
import { analysePitch } from "../pitchDetection";
import { initialLiveBoard, refineLiveSpot, stepLiveBoard } from "../song/liveFretboard";

const RATE = 48000;
const SIZE = 4096;

/** Synthesize a single plucked-string sustain buffer with exact inharmonicity beta and harmonic tilt. */
function synthString(
  f0: number,
  beta: number,
  opts: { hiLoDb?: number; outlierK?: number; outlierCents?: number; harmonics?: number } = {},
): Float32Array {
  const buf = new Float32Array(SIZE);
  const hiLoDb = opts.hiLoDb ?? -14;
  const hiScale = 10 ** (hiLoDb / 20);
  const maxK = opts.harmonics ?? 11;
  for (let i = 0; i < SIZE; i++) {
    const t = i / RATE;
    let sum = 0;
    for (let k = 1; k <= maxK; k++) {
      let fk = k * f0 * Math.sqrt(1 + beta * k * k);
      if (opts.outlierK === k && opts.outlierCents) {
        fk *= 2 ** (opts.outlierCents / 1200);
      }
      if (fk >= RATE * 0.43) break;
      const amp = k <= 3 ? 1 / k ** 0.55 : (hiScale * 1.45) / (k - 3) ** 0.35;
      sum += amp * Math.sin(2 * Math.PI * fk * t + k * 0.41);
    }
    buf[i] = 0.16 * sum;
  }
  return buf;
}

const midiHz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

afterEach(() => {
  setActiveStringModel(null);
});

describe("acoustic string detection (T22)", () => {
  it("extracts inharmonicity beta accurately across guitar ranges and resists a body-mode outlier", () => {
    const cases = [
      { f0: midiHz(64), beta: 2.2e-5 },
      { f0: midiHz(64), beta: 9.8e-5 },
      { f0: midiHz(64), beta: 2.1e-4 },
      { f0: midiHz(45), beta: 2.6e-4 },
    ];
    for (const c of cases) {
      const sig = extractHarmonicSignature(synthString(c.f0, c.beta), RATE, c.f0);
      expect(sig.beta).not.toBeNull();
      expect(sig.betaQuality).toBeGreaterThan(0.5);
      expect(Math.abs(Math.log(sig.beta! / c.beta))).toBeLessThan(0.15);
    }

    // Corrupt harmonic k=4 by +28 cents (simulating an acoustic body resonance)
    const cleanBeta = 1.6e-4;
    const robust = extractHarmonicSignature(
      synthString(midiHz(64), cleanBeta, { outlierK: 4, outlierCents: 28 }),
      RATE,
      midiHz(64),
    );
    expect(robust.beta).not.toBeNull();
    expect(Math.abs(Math.log(robust.beta! / cleanBeta))).toBeLessThan(0.22);
  });

  it("returns low/zero confidence on pure harmonic-free synthetic tones so hand continuity stays untouched", () => {
    const { buf } = renderFrame([{ midi: 64, startedAt: 0 }], 120, SIZE, RATE);
    const sig = extractHarmonicSignature(buf, RATE, midiHz(64));
    expect(sig.beta).toBeNull();
    const est = classifyString(sig, 64, STOCK_STRING_MODEL, 1);
    expect(est).not.toBeNull();
    expect(est!.confidence).toBeLessThan(0.25);
  });

  it("separates unison notes played on different strings (E4 across e-0, B-5, G-9, D-14 and A2 on A-0 vs E-5)", () => {
    const known: StringModel = { ...STOCK_STRING_MODEL, calibrated: true, strings: STOCK_STRING_MODEL.strings.map((s) => ({ ...s, samples: 5 })) };
    const e4Spots = [
      { string: 0, fret: 0 },
      { string: 1, fret: 5 },
      { string: 2, fret: 9 },
      { string: 3, fret: 14 },
    ];
    for (const spot of e4Spots) {
      const beta = predictBeta(spot.string, spot.fret, STOCK_STRING_MODEL);
      const hiLoDb = predictHiLoDb(spot.string, spot.fret, STOCK_STRING_MODEL);
      const sig = extractHarmonicSignature(synthString(midiHz(64), beta, { hiLoDb }), RATE, midiHz(64));
      const est = classifyString(sig, 64, known, 3);
      expect(est).not.toBeNull();
      expect(est!.string).toBe(spot.string);
      expect(est!.fret).toBe(spot.fret);
      expect(est!.confidence).toBeGreaterThan(0.35);
    }

    // A2 on open A (string 4) vs low E fret 5 (string 5)
    for (const spot of [
      { string: 4, fret: 0 },
      { string: 5, fret: 5 },
    ]) {
      const beta = predictBeta(spot.string, spot.fret, STOCK_STRING_MODEL);
      const hiLoDb = predictHiLoDb(spot.string, spot.fret, STOCK_STRING_MODEL);
      const sig = extractHarmonicSignature(synthString(midiHz(45), beta, { hiLoDb }), RATE, midiHz(45));
      const est = classifyString(sig, 45, STOCK_STRING_MODEL, 3);
      expect(est!.string).toBe(spot.string);
      expect(est!.fret).toBe(spot.fret);
    }

    // Unique-string low E2 (MIDI 40) gets instant high certainty
    const lowE = classifyString({ beta: null, betaQuality: 0, hiLoDb: null }, 40, STOCK_STRING_MODEL, 1);
    expect(lowE!.string).toBe(5);
    expect(lowE!.fret).toBe(0);
    expect(lowE!.confidence).toBeGreaterThan(0.95);
    expect(lowE!.margin).toBe(1);
  });

  it("fits per-guitar calibration for both wound-G acoustic and plain-G electric guitars", () => {
    // Acoustic with wound G (lower beta0 than plain B, darker upper harmonics)
    const acousticBase: { string: number; beta0: number; hiLoDb0: number }[] = [
      { string: 0, beta0: 2.0e-5, hiLoDb0: -10 },
      { string: 1, beta0: 5.8e-5, hiLoDb0: -12 },
      { string: 2, beta0: 4.3e-5, hiLoDb0: -18 }, // wound G!
      { string: 3, beta0: 6.2e-5, hiLoDb0: -17 },
      { string: 4, beta0: 9.4e-5, hiLoDb0: -18 },
      { string: 5, beta0: 1.5e-4, hiLoDb0: -19 },
    ];
    const takes: StringTake[] = [...acousticBase].reverse().map((b) => {
      const midi = OPEN_MIDI[b.string];
      const f0 = midiHz(midi);
      const buf = synthString(f0, b.beta0, { hiLoDb: b.hiLoDb0 });
      const sig = extractHarmonicSignature(buf, RATE, f0);
      const pa = analysePitch(buf, RATE);
      return {
        midi,
        frames: Array.from({ length: 12 }, () => pa),
        timbre: Array.from({ length: 5 }, () => sig),
      };
    });

    const profile = fitProfile(0.0005, takes, "2026-12-15");
    expect(profile.stringModel?.calibrated).toBe(true);
    applyProfile(profile);
    expect(getActiveStringModel().calibrated).toBe(true);

    // Verify calibrated wound-G model separates B3 on open B (string 1) vs G fret 4 (string 2)
    const bOpenSig = extractHarmonicSignature(
      synthString(midiHz(59), acousticBase[1].beta0, { hiLoDb: acousticBase[1].hiLoDb0 }),
      RATE,
      midiHz(59),
    );
    const gFret4Beta = acousticBase[2].beta0 * 2 ** ((4 * 0.96) / 6);
    const gFret4Sig = extractHarmonicSignature(
      synthString(midiHz(59), gFret4Beta, { hiLoDb: acousticBase[2].hiLoDb0 - 4 * 0.45 }),
      RATE,
      midiHz(59),
    );

    expect(classifyString(bOpenSig, 59, getActiveStringModel(), 4)!.string).toBe(1);
    expect(classifyString(gFret4Sig, 59, getActiveStringModel(), 4)!.string).toBe(2);

    // Electric with plain G (higher beta0 than plain B)
    const electricModel: StringModel = fitStringModel([
      { midi: 64, signatures: [extractHarmonicSignature(synthString(midiHz(64), 2.1e-5, { hiLoDb: -10 }), RATE, midiHz(64)), extractHarmonicSignature(synthString(midiHz(64), 2.2e-5, { hiLoDb: -10 }), RATE, midiHz(64))] },
      { midi: 59, signatures: [extractHarmonicSignature(synthString(midiHz(59), 4.8e-5, { hiLoDb: -11 }), RATE, midiHz(59)), extractHarmonicSignature(synthString(midiHz(59), 4.9e-5, { hiLoDb: -11 }), RATE, midiHz(59))] },
      { midi: 55, signatures: [extractHarmonicSignature(synthString(midiHz(55), 1.1e-4, { hiLoDb: -12 }), RATE, midiHz(55)), extractHarmonicSignature(synthString(midiHz(55), 1.12e-4, { hiLoDb: -12 }), RATE, midiHz(55))] },
      { midi: 50, signatures: [extractHarmonicSignature(synthString(midiHz(50), 6.4e-5, { hiLoDb: -15 }), RATE, midiHz(50)), extractHarmonicSignature(synthString(midiHz(50), 6.6e-5, { hiLoDb: -15 }), RATE, midiHz(50))] },
      { midi: 45, signatures: [extractHarmonicSignature(synthString(midiHz(45), 9.2e-5, { hiLoDb: -16 }), RATE, midiHz(45)), extractHarmonicSignature(synthString(midiHz(45), 9.5e-5, { hiLoDb: -16 }), RATE, midiHz(45))] },
      { midi: 40, signatures: [extractHarmonicSignature(synthString(midiHz(40), 1.4e-4, { hiLoDb: -17 }), RATE, midiHz(40)), extractHarmonicSignature(synthString(midiHz(40), 1.45e-4, { hiLoDb: -17 }), RATE, midiHz(40))] },
    ]);
    expect(electricModel.calibrated).toBe(true);
    const elecGFret9Sig = extractHarmonicSignature(
      synthString(midiHz(64), predictBeta(2, 9, electricModel), { hiLoDb: predictHiLoDb(2, 9, electricModel) }),
      RATE,
      midiHz(64),
    );
    expect(classifyString(elecGFret9Sig, 64, electricModel, 4)!.string).toBe(2);
  });

  it("accumulates sustain frames via createStringTracker using virtualGuitar string synthesis", () => {
    const tracker = createStringTracker(() => STOCK_STRING_MODEL);
    const f0 = midiHz(64);
    let est = null;
    for (let step = 0; step < 5; step++) {
      const now = 20 + step * 35;
      const { buf, rms } = renderFrame([{ midi: 64, startedAt: 0, string: 2 }], now, SIZE, RATE);
      est = tracker.push({ buf, sampleRate: RATE, now, rms }, 64, f0, step === 0);
    }
    expect(est).not.toBeNull();
    expect(est!.string).toBe(2);
    expect(est!.fret).toBe(9);
    expect(est!.frames).toBeGreaterThanOrEqual(3);
  });

  it("refines Free Play live fretboard spots and Practice Coach ghost spots when acoustics are confident", () => {
    // Hand is parked in 5th position: without acoustics, E4 (64) defaults to B-string fret 5
    const baseBoard = stepLiveBoard(initialLiveBoard(5), 64, [64], null, 100);
    expect(baseBoard.active?.string).toBe(1);
    expect(baseBoard.active?.fret).toBe(5);
    expect(baseBoard.active?.source).toBe("inferred");

    // Low-confidence acoustic reading must NOT disturb hand continuity
    const weakAcoustic = {
      midi: 64,
      string: 2,
      fret: 9,
      confidence: 0.15,
      margin: 0.2,
      beta: null,
      hiLoDb: null,
      frames: 1,
      calibrated: true,
      candidates: [
        { string: 2, fret: 9, prob: 0.6, expectedBeta: 1.8e-4, score: 0 },
        { string: 1, fret: 5, prob: 0.4, expectedBeta: 9.6e-5, score: 0.4 },
      ],
    };
    const unchanged = refineLiveSpot(baseBoard, weakAcoustic, null);
    expect(unchanged).toBe(baseBoard);

    // High-confidence calibrated reading for G-string fret 9 snaps active spot + updates fretHits + shifts window
    const strongAcoustic = {
      midi: 64,
      string: 2,
      fret: 9,
      confidence: 0.88,
      margin: 0.84,
      beta: 1.8e-4,
      hiLoDb: -19,
      frames: 4,
      calibrated: true,
      candidates: [
        { string: 2, fret: 9, prob: 0.91, expectedBeta: 1.8e-4, score: 0 },
        { string: 1, fret: 5, prob: 0.07, expectedBeta: 9.6e-5, score: 2.5 },
        { string: 0, fret: 0, prob: 0.02, expectedBeta: 2.2e-5, score: 3.8 },
      ],
    };
    const refined = refineLiveSpot(baseBoard, strongAcoustic, null);
    expect(refined.active?.string).toBe(2);
    expect(refined.active?.fret).toBe(9);
    expect(refined.active?.source).toBe("acoustic");
    expect(refined.fretHits["2:9"]).toBe(1);
    expect(refined.fretHits["1:5"]).toBeUndefined();
    expect(refined.windowP).toBe(8);

    // Practice Coach ghostSpot also honors high-confidence acoustic string detection
    const target = { string: 1, fret: 6 }; // F4 (MIDI 65) at fret 6
    const inferredGhost = ghostSpot(64, target, 5); // without acoustics: B fret 5
    expect(inferredGhost).toEqual({ string: 1, fret: 5 });
    const acousticGhost = ghostSpot(64, target, 5, strongAcoustic); // with acoustics: G fret 9!
    expect(acousticGhost).toEqual({ string: 2, fret: 9 });
  });
});

/**
 * A low string as real recordings have it: stretched partials far up, and below them, louder, exact
 * harmonics of the same pitch from distortion.
 */
function lowStringWithGhosts(f0: number, beta: number, samples: number): Float32Array {
  const buf = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    const t = i / RATE;
    let x = 0;
    for (let k = 1; k <= 24; k++) {
      x += 10 ** (-(k - 1) / 11) * Math.sin(2 * Math.PI * k * f0 * Math.sqrt(1 + beta * k * k) * t + k * 0.7);
      if (k >= 4 && k <= 10) x += 1.6 * 10 ** (-(k - 1) / 11) * Math.sin(2 * Math.PI * k * f0 * t + k * 1.9);
    }
    buf[i] = 0.1 * x;
  }
  return buf;
}

describe("low E against A", () => {
  it("hears a fretted low E as the low E although exact harmonics cover its lower partials", () => {
    for (const [string, fret] of [[5, 5], [5, 7], [5, 8], [5, 10], [4, 0], [4, 2], [4, 5]]) {
      const midi = OPEN_MIDI[string] + fret;
      const x = lowStringWithGhosts(midiHz(midi), predictBeta(string, fret, STOCK_STRING_MODEL), 16384);
      const tracker = createStringTracker(() => STOCK_STRING_MODEL);
      let est = null;
      for (let end = SIZE, now = 0; now <= 260; now += 25, end += 1200) {
        if (end > x.length) break;
        est = tracker.push({ buf: x.slice(end - SIZE, end), sampleRate: RATE, now, rms: 0.1 }, midi, midiHz(midi), now === 0);
      }
      expect(`${midi}: string ${est!.string}`).toBe(`${midi}: string ${string}`);
    }
  });

  it("joins overlapping input frames sample for sample, and starts again after a gap", () => {
    const x = Float32Array.from({ length: 12000 }, (_, i) => Math.sin(i * 0.031) + 0.3 * Math.sin(i * 0.171));
    const stretch = createStretch(8192);
    for (const end of [4096, 5301, 5301, 6490, 7700]) stretch.push(x.slice(end - SIZE, end));
    expect(stretch.newest(99999)).toEqual(x.slice(0, 7700));
    expect(stretch.newest(1000)).toEqual(x.slice(6700, 7700));
    expect(stretch.newestWhole(1000)).toEqual(x.slice(7700 - 768, 7700));
    expect(stretch.newestWhole(99999).length % 256).toBe(0);
    const other = Float32Array.from({ length: SIZE }, (_, i) => Math.cos(i * 0.057));
    stretch.push(other);
    expect(stretch.newest(99999)).toEqual(other);
  });

  it("shows a clearly heard string even when the hand was last elsewhere on that same pitch", () => {
    const heard = (string: number, midi: number, calibrated: boolean, margin = 0.6) => ({
      midi, string, fret: midi - OPEN_MIDI[string], confidence: 0.6, margin, beta: 1e-4, hiLoDb: null, frames: 4, calibrated,
      candidates: [string, string === 5 ? 4 : string + 1].map((s, i) => ({ string: s, fret: midi - OPEN_MIDI[s], prob: i ? 0.12 : 0.88, expectedBeta: 1e-4, score: i * 2 })),
    });
    // Open A, then the same A on the low E's 5th fret
    const openA = stepLiveBoard(initialLiveBoard(0), 45, [45], null, 0);
    expect(openA.active?.string).toBe(4);
    const again = stepLiveBoard(openA, 45, [45, 45], null, 400);
    expect(again.active?.string).toBe(4);
    expect(refineLiveSpot(again, heard(5, 45, false), null).active).toMatchObject({ string: 5, fret: 5, source: "acoustic" });
    expect(ghostSpot(45, { string: 4, fret: 2 }, 0, heard(5, 45, false))).toEqual({ string: 5, fret: 5 });

    // Uncalibrated, the other strings vary with the string set: a close call leaves the hand its say
    const onB = stepLiveBoard(stepLiveBoard(initialLiveBoard(5), 64, [64], null, 0), 64, [64, 64], null, 400);
    expect(onB.active?.string).toBe(1);
    expect(refineLiveSpot(onB, heard(2, 64, false), null).active?.string).toBe(1);
    expect(refineLiveSpot(onB, heard(2, 64, false, 0.9), null).active?.string).toBe(2);
    expect(refineLiveSpot(onB, heard(2, 64, true), null).active?.string).toBe(2);
  });
});

describe("uncalibrated guitars", () => {
  it("recognises a plain G and a wound G alike", () => {
    // Stiffness of the open G on a solid-body with a plain G, and on an archtop with a wound one
    for (const beta0 of [1.03e-4, 4.3e-5]) {
      for (const fret of [0, 2]) {
        const midi = OPEN_MIDI[2] + fret;
        const x = lowStringWithGhosts(midiHz(midi), beta0 * 2 ** ((fret * 0.96) / 6), 8192);
        const est = classifyString(extractHarmonicSignature(x, RATE, midiHz(midi)), midi, STOCK_STRING_MODEL, 4)!;
        expect(`${beta0} fret ${fret}: ${est.string}`).toBe(`${beta0} fret ${fret}: 2`);
      }
    }
  });
});

describe("calibration only claims what it measured", () => {
  const nothing = (f0: number, frame: number) => // eight exact partials: a pitch, but no stiffness to read
    Float32Array.from({ length: 8192 }, (_, i) => {
      let x = 0;
      for (let k = 1; k <= 8; k++) x += 10 ** (-(k - 1) / 11) * Math.sin((2 * Math.PI * k * f0 * (i + frame * 1200)) / RATE + k);
      return 0.1 * x;
    });
  const takes = (measured: (string: number) => boolean) =>
    OPEN_MIDI.map((midi, string) => ({
      midi,
      signatures: [0, 1, 2].map((frame) =>
        extractHarmonicSignature(
          measured(string) ? lowStringWithGhosts(midiHz(midi), STOCK_STRING_MODEL.strings[string].beta0, 8192) : nothing(midiHz(midi), frame),
          RATE,
          midiHz(midi),
        )),
    }));

  it("stays uncalibrated when no string's stiffness could be heard", () => {
    const model = fitStringModel(takes(() => false));
    expect(model.calibrated).toBe(false);
    expect(model.strings.every((s) => s.samples < 2)).toBe(true);
  });

  it("does not vouch for a string it could not read", () => {
    const model = fitStringModel(takes((string) => string !== 1));
    expect(model.calibrated).toBe(true);
    expect(model.strings[1].samples).toBeLessThan(2);
    const read = (string: number, fret: number) => {
      const midi = OPEN_MIDI[string] + fret;
      return classifyString(extractHarmonicSignature(lowStringWithGhosts(midiHz(midi), predictBeta(string, fret, model), 8192), RATE, midiHz(midi)), midi, model, 4)!;
    };
    expect(read(5, 5).calibrated).toBe(true); // low E or A, both measured
    expect(read(0, 0).calibrated).toBe(false); // the unread B could play it too
  });
});

describe("harmonic signature edge cases", () => {
  it("handles silence or out-of-range hints gracefully", () => {
    const empty: HarmonicSignature = extractHarmonicSignature(new Float32Array(SIZE), RATE, 330);
    expect(empty.beta).toBeNull();
    expect(empty.harmonics).toBe(0);
    expect(extractHarmonicSignature(new Float32Array(SIZE), RATE, 20).beta).toBeNull();
    expect(extractHarmonicSignature(new Float32Array(SIZE).fill(NaN), RATE, 330).rms).toBe(0);
    expect(extractHarmonicSignature(new Float32Array(SIZE).fill(0.1), 0, 330).evidence).toBeNull();
  });

  it("shows a note beyond the neck on the outer string, not as an open one", () => {
    expect(stepLiveBoard(initialLiveBoard(12), 88, [88], null, 0).active).toMatchObject({ string: 0, fret: 24 });
    expect(stepLiveBoard(initialLiveBoard(0), 38, [38], null, 0).active).toMatchObject({ string: 5, fret: 0 });
  });
});
