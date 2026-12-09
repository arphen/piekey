import { getStoredItem, setStoredItem } from "../storage";
import type { SingRank, SingTolerance } from "./scoring";
import type { VocalChannel, VocalGate } from "./vocalPitch";

export const SING_HISTORY_KEY = "guitar-sing-v1";
export const SING_PREFS_KEY = "guitar-sing-prefs";

export interface SingSongRecord {
  tuneId: string;
  title: string;
  bestScore: number;
  bestAccuracy: number;
  bestRank: SingRank;
  attempts: number;
  lastAt: number;
}

export interface SingPrefs {
  channel: VocalChannel;
  gate: VocalGate;
  tolerance: SingTolerance;
  octaveFree: boolean;
  guideVocal: boolean;
  band: boolean;
  click: boolean;
  countIn: boolean;
}

export const DEFAULT_SING_PREFS: SingPrefs = {
  channel: "auto",
  gate: "normal",
  tolerance: "standard",
  octaveFree: false,
  guideVocal: true,
  band: true,
  click: false,
  countIn: true,
};

export function loadSingHistory(): Record<string, SingSongRecord> {
  try {
    const raw = getStoredItem(SING_HISTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, SingSongRecord>;
  } catch {
    return {};
  }
}

export function recordSingAttempt(
  tuneId: string,
  title: string,
  score: number,
  accuracyPct: number,
  rank: SingRank,
): { record: SingSongRecord; isNewBest: boolean } {
  const all = loadSingHistory();
  const prev = all[tuneId];
  const isNewBest = !prev || score > prev.bestScore;
  const record: SingSongRecord = {
    tuneId,
    title,
    bestScore: prev ? Math.max(prev.bestScore, score) : score,
    bestAccuracy: prev ? Math.max(prev.bestAccuracy, accuracyPct) : accuracyPct,
    bestRank: isNewBest ? rank : prev.bestRank,
    attempts: (prev?.attempts ?? 0) + 1,
    lastAt: Date.now(),
  };
  all[tuneId] = record;
  try {
    setStoredItem(SING_HISTORY_KEY, JSON.stringify(all));
  } catch {
    // storage failure reported via storage.ts
  }
  return { record, isNewBest };
}

export function loadSingPrefs(): SingPrefs {
  try {
    const raw = getStoredItem(SING_PREFS_KEY);
    if (!raw) return DEFAULT_SING_PREFS;
    const p = JSON.parse(raw) as Partial<SingPrefs>;
    return {
      channel: p.channel === "ch1" || p.channel === "ch2" ? p.channel : "auto",
      gate: p.gate === "low" || p.gate === "high" ? p.gate : "normal",
      tolerance: p.tolerance === "relaxed" || p.tolerance === "strict" ? p.tolerance : "standard",
      octaveFree: Boolean(p.octaveFree),
      guideVocal: p.guideVocal !== undefined ? Boolean(p.guideVocal) : true,
      band: p.band !== undefined ? Boolean(p.band) : true,
      click: Boolean(p.click),
      countIn: p.countIn !== undefined ? Boolean(p.countIn) : true,
    };
  } catch {
    return DEFAULT_SING_PREFS;
  }
}

export function saveSingPrefs(prefs: SingPrefs): void {
  try {
    setStoredItem(SING_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // preference only
  }
}
