import type { Target } from "../tunes/order";
import type { VocalPhrase } from "./phrases";
import type { VocalSample } from "./vocalPitch";

export type SingTolerance = "relaxed" | "standard" | "strict";
export type HitTier = "perfect" | "great" | "good" | "miss";
export type PhraseVerdict = "perfect" | "great" | "good" | "miss";
export type SingRank = "S" | "A" | "B" | "C" | "D";

export interface ToleranceBounds {
  label: string;
  perfectCents: number;
  greatCents: number;
  goodCents: number;
}

export const TOLERANCE_PRESETS: Record<SingTolerance, ToleranceBounds> = {
  relaxed: { label: "Relaxed", perfectCents: 32, greatCents: 55, goodCents: 95 },
  standard: { label: "Standard", perfectCents: 24, greatCents: 44, goodCents: 75 },
  strict: { label: "Strict", perfectCents: 15, greatCents: 28, goodCents: 48 },
};

export interface NoteProgress {
  fill: number; // 0..1 glowing fill shown on the target pitch bar
  accuracy: number; // 0..1 weighted accuracy across evaluated frames
  quality: HitTier | "idle";
  scoredFrames: number;
  hitFrames: number;
  perfectFrames: number;
  weightedSum: number;
  centsSum: number;
  centsCount: number;
}

export interface PhraseScore {
  phraseIndex: number;
  accuracy: number;
  verdict: PhraseVerdict;
  points: number;
  multiplier: number;
  finished: boolean;
}

export interface WeakPhraseReport {
  phraseIndex: number;
  text: string;
  barStart: number;
  barEnd: number;
  startBeat: number;
  endBeat: number;
  accuracyPct: number;
}

export interface SingSummary {
  score: number;
  rank: SingRank;
  accuracyPct: number;
  perfectPct: number;
  maxStreak: number;
  avgCents: number | null;
  stabilityCents: number | null;
  completedPhrases: number;
  totalPhrases: number;
  weakestPhrases: WeakPhraseReport[];
}

export interface FrameEval {
  activeTargetIndex: number | null;
  targetMidi: number | null;
  centsError: number | null;
  tier: HitTier | "free";
  phraseEvent: PhraseScore | null;
}

const MAX_NOTE_POINTS = 8000;
const MAX_PHRASE_POINTS = 2000;
/** Brief scoop-in grace (in beats) at the start of each note so natural vocal attacks aren't penalized. */
const SCOOP_GRACE_BEATS = 0.08;
/** Slight tail forgiveness (in beats) for breaths at the end of held notes. */
const BREATH_TAIL_BEATS = 0.06;

/** Signed pitch error in cents (sung - target). In octave-free mode, folds to the nearest octave (-600..+600c). */
export function pitchErrorCents(sungMidiFloat: number, targetMidi: number, octaveFree: boolean): number {
  let diffSemitones = sungMidiFloat - targetMidi;
  if (octaveFree) {
    diffSemitones = ((((diffSemitones + 6) % 12) + 12) % 12) - 6;
  }
  return diffSemitones * 100;
}

export function classifyCents(absCents: number, tolerance: SingTolerance): HitTier {
  const b = TOLERANCE_PRESETS[tolerance];
  if (absCents <= b.perfectCents) return "perfect";
  if (absCents <= b.greatCents) return "great";
  if (absCents <= b.goodCents) return "good";
  return "miss";
}

export function rankForScore(score: number): SingRank {
  if (score >= 9000) return "S";
  if (score >= 7800) return "A";
  if (score >= 6500) return "B";
  if (score >= 5000) return "C";
  return "D";
}

function tierWeight(tier: HitTier): number {
  if (tier === "perfect") return 1.0;
  if (tier === "great") return 0.84;
  if (tier === "good") return 0.56;
  return 0;
}

function verdictForAccuracy(acc: number): PhraseVerdict {
  if (acc >= 0.88) return "perfect";
  if (acc >= 0.72) return "great";
  if (acc >= 0.52) return "good";
  return "miss";
}

/**
 * SingStar-style continuous pitch scorer.
 * Tracks per-note fill, phrase verdicts, streak multiplier (x1..x4), 10,000-point score,
 * and intonation diagnostics (flat/sharp bias, stability, weakest phrases).
 */
export class VocalScorer {
  readonly targets: readonly Target[];
  readonly phrases: readonly VocalPhrase[];
  tolerance: SingTolerance;
  octaveFree: boolean;

  noteStates: NoteProgress[];
  phraseScores: Map<number, PhraseScore>;
  score = 0;
  streak = 0;
  maxStreak = 0;
  multiplier = 1;

  private notePointsAcc = 0;
  private phrasePointsAcc = 0;
  private totalTargetBeats = 0;
  private allCentsErrors: number[] = [];
  private lastPhraseChecked = -1;

  constructor(
    targets: readonly Target[],
    phrases: readonly VocalPhrase[],
    tolerance: SingTolerance = "standard",
    octaveFree = false,
  ) {
    this.targets = targets;
    this.phrases = phrases;
    this.tolerance = tolerance;
    this.octaveFree = octaveFree;
    this.totalTargetBeats = Math.max(
      0.01,
      targets.reduce((sum, t) => sum + Math.max(0.08, t.dur), 0),
    );
    this.noteStates = targets.map(() => emptyNoteProgress());
    this.phraseScores = new Map();
  }

  reset(rangeStartBeat = 0): void {
    this.noteStates = this.targets.map(() => emptyNoteProgress());
    this.phraseScores.clear();
    this.score = 0;
    this.streak = 0;
    this.maxStreak = 0;
    this.multiplier = 1;
    this.notePointsAcc = 0;
    this.phrasePointsAcc = 0;
    this.allCentsErrors = [];
    this.lastPhraseChecked = this.phrases.findIndex((p) => p.endBeat > rangeStartBeat) - 1;
  }

  /** Find the target index covering `beat`, or null if in a rest. */
  findTargetAt(beat: number): number | null {
    // Binary search for the target whose [t, t + dur) contains beat
    let lo = 0;
    let hi = this.targets.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const t = this.targets[mid];
      if (beat < t.t) hi = mid - 1;
      else if (beat >= t.t + t.dur) lo = mid + 1;
      else return mid;
    }
    return null;
  }

  /** Evaluate one real-time frame at musical position `beat` with elapsed beat delta `dtBeats`. */
  step(beat: number, dtBeats: number, sample: VocalSample): FrameEval {
    const idx = this.findTargetAt(beat);
    let targetMidi: number | null = null;
    let centsError: number | null = null;
    let tier: HitTier | "free" = "free";

    if (idx !== null) {
      const target = this.targets[idx];
      const state = this.noteStates[idx];
      targetMidi = target.midi;
      const intoNote = beat - target.t;
      const remaining = target.t + target.dur - beat;
      const inScoop = target.dur > 0.32 && intoNote < SCOOP_GRACE_BEATS;
      const inBreathTail = target.dur > 0.45 && remaining < BREATH_TAIL_BEATS;

      if (sample.voiced && sample.midiFloat !== null) {
        centsError = pitchErrorCents(sample.midiFloat, target.midi, this.octaveFree);
        const absErr = Math.abs(centsError);
        const rawTier = classifyCents(absErr, this.tolerance);
        tier = rawTier;

        // Only penalize misses outside scoop/breath edges; always reward hits immediately
        if (rawTier !== "miss" || (!inScoop && !inBreathTail)) {
          state.scoredFrames += 1;
          const w = tierWeight(rawTier);
          state.weightedSum += w;
          if (rawTier !== "miss") {
            state.hitFrames += 1;
            if (rawTier === "perfect") state.perfectFrames += 1;
          }
          // Record intonation stats when within ±2.5 semitones so wild room noise doesn't skew bias
          if (absErr <= 250) {
            state.centsSum += centsError;
            state.centsCount += 1;
            this.allCentsErrors.push(centsError);
          }

          if (dtBeats > 0 && w > 0) {
            const clampedDt = Math.min(dtBeats, target.dur);
            const noteBudget = (Math.max(0.08, target.dur) / this.totalTargetBeats) * MAX_NOTE_POINTS;
            const earn = noteBudget * (clampedDt / Math.max(0.08, target.dur)) * w;
            this.notePointsAcc = Math.min(MAX_NOTE_POINTS, this.notePointsAcc + earn);
          }

          state.accuracy = state.scoredFrames > 0 ? state.weightedSum / state.scoredFrames : 0;
          const elapsedFrac = Math.min(1, Math.max(0, intoNote / Math.max(0.08, target.dur)));
          state.fill = Math.min(1, Math.max(state.fill, elapsedFrac * Math.min(1, state.accuracy * 1.12)));
          state.quality =
            state.accuracy >= 0.85
              ? "perfect"
              : state.accuracy >= 0.68
                ? "great"
                : state.accuracy >= 0.45
                  ? "good"
                  : "miss";
        }
      } else if (!inScoop && !inBreathTail) {
        // Silence during the body of a target note counts as missed frames
        state.scoredFrames += 1;
        state.accuracy = state.scoredFrames > 0 ? state.weightedSum / state.scoredFrames : 0;
        if (state.hitFrames === 0 && intoNote > Math.min(0.35, target.dur * 0.5)) {
          state.quality = "miss";
        }
        tier = "miss";
      }
    }

    // Check if any phrase just completed
    let phraseEvent: PhraseScore | null = null;
    for (let pi = Math.max(0, this.lastPhraseChecked + 1); pi < this.phrases.length; pi++) {
      const phrase = this.phrases[pi];
      if (beat >= phrase.endBeat + 0.08) {
        phraseEvent = this.finalizePhrase(pi);
        this.lastPhraseChecked = pi;
      } else {
        break;
      }
    }

    this.score = Math.min(10000, Math.round(this.notePointsAcc + this.phrasePointsAcc));
    return { activeTargetIndex: idx, targetMidi, centsError, tier, phraseEvent };
  }

  /** Force-finalize any remaining phrases up to `endBeat` (e.g. when song finishes). */
  finish(endBeat = Infinity): SingSummary {
    for (let pi = Math.max(0, this.lastPhraseChecked + 1); pi < this.phrases.length; pi++) {
      if (this.phrases[pi].startBeat < endBeat) {
        this.finalizePhrase(pi);
        this.lastPhraseChecked = pi;
      }
    }
    this.score = Math.min(10000, Math.round(this.notePointsAcc + this.phrasePointsAcc));
    return this.summary();
  }

  private finalizePhrase(phraseIndex: number): PhraseScore {
    const existing = this.phraseScores.get(phraseIndex);
    if (existing) return existing;

    const phrase = this.phrases[phraseIndex];
    let weightedBeats = 0;
    let totalBeats = 0;
    for (const ni of phrase.noteIndices) {
      const dur = Math.max(0.08, this.targets[ni].dur);
      const st = this.noteStates[ni];
      totalBeats += dur;
      weightedBeats += dur * (st.scoredFrames > 0 ? st.accuracy : 0);
    }
    const accuracy = totalBeats > 0 ? weightedBeats / totalBeats : 0;
    const verdict = verdictForAccuracy(accuracy);

    if (verdict === "perfect" || verdict === "great") {
      this.streak += 1;
      if (this.streak > this.maxStreak) this.maxStreak = this.streak;
    } else if (verdict === "miss") {
      this.streak = 0;
    }
    this.multiplier = Math.min(4, 1 + Math.floor(this.streak / 2));

    const perPhraseBase = MAX_PHRASE_POINTS / Math.max(1, this.phrases.length);
    const verdictMult = verdict === "perfect" ? 1 : verdict === "great" ? 0.8 : verdict === "good" ? 0.45 : 0;
    const streakBonus = 0.75 + 0.25 * (this.multiplier / 4);
    const points = Math.round(perPhraseBase * verdictMult * streakBonus);
    this.phrasePointsAcc = Math.min(MAX_PHRASE_POINTS, this.phrasePointsAcc + points);

    const record: PhraseScore = {
      phraseIndex,
      accuracy,
      verdict,
      points,
      multiplier: this.multiplier,
      finished: true,
    };
    this.phraseScores.set(phraseIndex, record);
    return record;
  }

  summary(): SingSummary {
    let totalScored = 0;
    let totalWeighted = 0;
    let totalPerfect = 0;
    for (const st of this.noteStates) {
      totalScored += st.scoredFrames;
      totalWeighted += st.weightedSum;
      totalPerfect += st.perfectFrames;
    }
    const accuracyPct = totalScored > 0 ? Math.round((totalWeighted / totalScored) * 100) : 0;
    const perfectPct = totalScored > 0 ? Math.round((totalPerfect / totalScored) * 100) : 0;

    let avgCents: number | null = null;
    let stabilityCents: number | null = null;
    if (this.allCentsErrors.length >= 4) {
      const mean = this.allCentsErrors.reduce((a, b) => a + b, 0) / this.allCentsErrors.length;
      const variance =
        this.allCentsErrors.reduce((sum, x) => sum + (x - mean) * (x - mean), 0) / this.allCentsErrors.length;
      avgCents = Math.round(mean);
      stabilityCents = Math.round(Math.sqrt(variance));
    }

    const weakestPhrases: WeakPhraseReport[] = [...this.phraseScores.values()]
      .filter((ps) => ps.accuracy < 0.85)
      .sort((a, b) => a.accuracy - b.accuracy)
      .slice(0, 3)
      .map((ps) => {
        const p = this.phrases[ps.phraseIndex];
        return {
          phraseIndex: ps.phraseIndex,
          text: p.text || `Bars ${p.barStart}–${p.barEnd}`,
          barStart: p.barStart,
          barEnd: p.barEnd,
          startBeat: p.startBeat,
          endBeat: p.endBeat,
          accuracyPct: Math.round(ps.accuracy * 100),
        };
      });

    return {
      score: this.score,
      rank: rankForScore(this.score),
      accuracyPct,
      perfectPct,
      maxStreak: this.maxStreak,
      avgCents,
      stabilityCents,
      completedPhrases: this.phraseScores.size,
      totalPhrases: this.phrases.length,
      weakestPhrases,
    };
  }
}

function emptyNoteProgress(): NoteProgress {
  return {
    fill: 0,
    accuracy: 0,
    quality: "idle",
    scoredFrames: 0,
    hitFrames: 0,
    perfectFrames: 0,
    weightedSum: 0,
    centsSum: 0,
    centsCount: 0,
  };
}
