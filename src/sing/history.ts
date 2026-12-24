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

/** What a song was last sung with, so it comes back in your key. Device-local, like the rest of the prefs. */
export interface SingSongSetup {
  transpose?: number;
  bpm?: number;
  partId?: string;
  offsetMs?: number; // backing recording against the chart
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
  songs: Record<string, SingSongSetup>;
}

export const DEFAULT_SING_PREFS: SingPrefs = {
  channel: "auto",
  gate: "normal",
  tolerance: "standard",
  octaveFree: true,
  guideVocal: true,
  band: true,
  click: false,
  countIn: true,
  songs: {},
};

const finite = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

const within = (v: unknown, lo: number, hi: number): number | undefined => {
  const n = finite(v);
  return n === undefined ? undefined : Math.max(lo, Math.min(hi, n));
};

function parseSongs(raw: unknown): Record<string, SingSongSetup> {
  const out: Record<string, SingSongSetup> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const v = value as Record<string, unknown>;
    out[id] = { transpose: within(v.transpose, -12, 12), bpm: within(v.bpm, 40, 220), offsetMs: finite(v.offsetMs), partId: typeof v.partId === "string" ? v.partId : undefined };
  }
  return out;
}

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
    const p = JSON.parse(raw) as Partial<SingPrefs> & { v?: number };
    return {
      channel: p.channel === "ch1" || p.channel === "ch2" ? p.channel : "auto",
      gate: p.gate === "low" || p.gate === "high" ? p.gate : "normal",
      tolerance: p.tolerance === "relaxed" || p.tolerance === "strict" ? p.tolerance : "standard",
      // Before v2 every saved preference stored the old default, off, so it says nothing about a choice.
      octaveFree: p.v === 2 ? Boolean(p.octaveFree) : true,
      guideVocal: p.guideVocal !== undefined ? Boolean(p.guideVocal) : true,
      band: p.band !== undefined ? Boolean(p.band) : true,
      click: Boolean(p.click),
      countIn: p.countIn !== undefined ? Boolean(p.countIn) : true,
      songs: parseSongs(p.songs),
    };
  } catch {
    return DEFAULT_SING_PREFS;
  }
}

export function saveSingPrefs(prefs: SingPrefs): void {
  try {
    setStoredItem(SING_PREFS_KEY, JSON.stringify({ v: 2, ...prefs }));
  } catch {
    // preference only
  }
}
