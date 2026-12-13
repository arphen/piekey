import { loadFreePlay, PATTERN_LABEL, type Division, type FreeEntry, type Pattern } from "./freeplay";
import { loadFreeSessionBook, type FreeEpisode, type FreeKind, type NeckZones } from "./freeSession";
import { parseScaleId } from "./kin";
import type { ShapeLetter } from "./scaleShapes";

// Pure analytics & Practice Mode bridge over Free Play history.
// Turns unforced, organic free-play episodes into:
//   1. Session & multi-week summaries (keys, patterns, techniques, neck-zone coverage, timing).
//   2. Actionable Practice Mode signals: what you already warmed up on today, which exercises had
//      loose timing/intonation in Free Play, and which clean skills are ready for the next rung.

export type TimingTendency = "steady" | "rushing" | "dragging" | null;

export interface FreeExerciseStat {
  key: string; // cardId or fallback signature
  cardId: string | null;
  label: string;
  kind: FreeKind;
  scaleId: string | null;
  pattern: Pattern | null;
  secs: number;
  episodes: number;
  days: number;
  lastDay: string;
  bestBpm: number;
  bestDivision: Division;
  avgOnGrid: number | null;
  avgSpreadMs: number | null;
  avgAlignmentMs: number | null;
  avgInKey: number | null;
  tendency: TimingTendency;
  shapes: ShapeLetter[];
}

export interface FreeTroubleSpot {
  cardId: string;
  label: string;
  reason: string;
  lastBpm: number;
  suggestedBpm: number | null;
  severity: number; // higher = more urgent
}

export interface FreeNextRung {
  fromCardId: string;
  nextCardId: string;
  label: string;
  reason: string;
}

export interface FreeRecommendation {
  kind: "tighten" | "advance" | "explore-neck";
  cardId: string | null;
  title: string;
  reason: string;
}

export interface FreePlayInsights {
  totalSeconds: number;
  weekSeconds: number;
  totalNotes: number;
  episodeCount: number;
  activeDays: number;
  recentEpisodes: FreeEpisode[];
  exercises: FreeExerciseStat[];
  zones: NeckZones;
  zoneShares: [number, number, number, number];
  neglectedZoneLabel: string | null;
  warmedUpToday: ReadonlySet<string>; // cardIds cleanly warmed up today
  warmedKeysToday: ReadonlySet<string>; // scaleIds played today
  troubleSpots: FreeTroubleSpot[];
  readyToAdvance: FreeNextRung[];
  recommendations: FreeRecommendation[];
  byDaySeconds: ReadonlyMap<string, number>;
}

const ZONE_NAMES: [string, string, string, string] = [
  "open & frets 1–3",
  "lower neck (frets 4–7)",
  "mid neck (frets 8–11)",
  "upper neck (frets 12+)",
];

const NEXT_SCALE_RUNG: Partial<Record<Pattern, { next: string; name: string }>> = {
  run: { next: "thirds", name: "thirds" },
  thirds: { next: "triads", name: "triads" },
  triads: { next: "sevenths", name: "7th arpeggios" },
};

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

function tendencyOf(alignmentMs: number | null, spreadMs: number | null): TimingTendency {
  if (alignmentMs === null && spreadMs === null) return null;
  if (alignmentMs !== null && alignmentMs <= -24) return "rushing";
  if (alignmentMs !== null && alignmentMs >= 24) return "dragging";
  if (spreadMs !== null && spreadMs <= 32) return "steady";
  return null;
}

/** Synthesize lightweight episode records for legacy `guitar-freeplay` entries not already in the episode log. */
function legacyFallbackEpisodes(episodes: readonly FreeEpisode[], legacy: readonly FreeEntry[]): FreeEpisode[] {
  const existingKeys = new Set(episodes.map((e) => `${e.day}\0${e.key ?? ""}\0${e.pattern ?? ""}`));
  const out: FreeEpisode[] = [];
  for (const e of legacy) {
    if (existingKeys.has(`${e.day}\0${e.key}\0${e.pattern}`)) continue;
    const cardId = e.pattern !== "melody" ? `scale:${e.key}:${e.pattern}` : null;
    out.push({
      uid: `legacy:${e.day}:${e.key}:${e.pattern}`,
      day: e.day,
      at: Date.parse(`${e.day}T12:00:00Z`) || 0,
      secs: e.secs,
      notes: Math.round(e.secs * 2),
      kind: e.pattern === "melody" ? "melody" : "scale",
      label: `${e.key.replace("-", " ")} · ${PATTERN_LABEL[e.pattern]}`,
      cardId,
      key: e.key,
      pattern: e.pattern,
      shape: null,
      windowP: null,
      bpm: e.bpm,
      division: e.division,
      inKey: null,
      onGrid: null,
      spreadMs: null,
      alignmentMs: null,
      zones: [0, 0, 0, 0],
    });
  }
  return out;
}

/**
 * Pure analytics over Free Play episodes (plus legacy entries).
 * Used by ProgressView, the live Free Play analysis drawer, and `planner.ts`.
 */
export function buildFreePlayInsights(
  day: string,
  episodesInput?: readonly FreeEpisode[],
  legacyInput?: readonly FreeEntry[],
): FreePlayInsights {
  const rawEpisodes = episodesInput ?? loadFreeSessionBook().episodes;
  const legacy = legacyInput ?? (episodesInput ? [] : loadFreePlay());
  const all = [...legacyFallbackEpisodes(rawEpisodes, legacy), ...rawEpisodes].sort((a, b) => a.at - b.at);

  let totalSeconds = 0;
  let weekSeconds = 0;
  let totalNotes = 0;
  const days = new Set<string>();
  const byDaySeconds = new Map<string, number>();
  const zones: NeckZones = [0, 0, 0, 0];

  const warmedUpToday = new Set<string>();
  const warmedKeysToday = new Set<string>();

  type Bucket = {
    key: string;
    cardId: string | null;
    label: string;
    kind: FreeKind;
    scaleId: string | null;
    pattern: Pattern | null;
    secs: number;
    episodes: number;
    days: Set<string>;
    lastDay: string;
    bestBpm: number;
    bestDivision: Division;
    onGridSum: number;
    onGridN: number;
    spreadSum: number;
    spreadN: number;
    alignSum: number;
    alignN: number;
    inKeySum: number;
    inKeyN: number;
    recentSecs: number;
    recentSpreadSum: number;
    recentSpreadN: number;
    recentOnGridSum: number;
    recentOnGridN: number;
    recentInKeySum: number;
    recentInKeyN: number;
    recentMaxBpm: number;
    shapes: Set<ShapeLetter>;
  };

  const buckets = new Map<string, Bucket>();

  for (const ep of all) {
    totalSeconds += ep.secs;
    totalNotes += ep.notes;
    days.add(ep.day);
    byDaySeconds.set(ep.day, (byDaySeconds.get(ep.day) ?? 0) + ep.secs);

    const age = daysBetween(ep.day, day);
    if (age >= 0 && age < 7) weekSeconds += ep.secs;

    for (let z = 0; z < 4; z++) zones[z] += ep.zones[z] ?? 0;

    if (ep.day === day && ep.secs >= 35) {
      if (ep.cardId && (ep.onGrid === null || ep.onGrid >= 0.72)) warmedUpToday.add(ep.cardId);
      if (ep.key) warmedKeysToday.add(ep.key);
    }

    const bKey = ep.cardId ?? `${ep.kind}:${ep.key ?? ep.label}`;
    let b = buckets.get(bKey);
    if (!b) {
      b = {
        key: bKey,
        cardId: ep.cardId,
        label: ep.label,
        kind: ep.kind,
        scaleId: ep.key,
        pattern: ep.pattern,
        secs: 0,
        episodes: 0,
        days: new Set(),
        lastDay: ep.day,
        bestBpm: 0,
        bestDivision: ep.division,
        onGridSum: 0,
        onGridN: 0,
        spreadSum: 0,
        spreadN: 0,
        alignSum: 0,
        alignN: 0,
        inKeySum: 0,
        inKeyN: 0,
        recentSecs: 0,
        recentSpreadSum: 0,
        recentSpreadN: 0,
        recentOnGridSum: 0,
        recentOnGridN: 0,
        recentInKeySum: 0,
        recentInKeyN: 0,
        recentMaxBpm: 0,
        shapes: new Set(),
      };
      buckets.set(bKey, b);
    }
    b.secs += ep.secs;
    b.episodes++;
    b.days.add(ep.day);
    if (ep.day > b.lastDay) {
      b.lastDay = ep.day;
      b.label = ep.label;
    }
    if (ep.bpm * ep.division > b.bestBpm * b.bestDivision) {
      b.bestBpm = ep.bpm;
      b.bestDivision = ep.division;
    }
    if (ep.shape) b.shapes.add(ep.shape);
    if (ep.onGrid !== null) { b.onGridSum += ep.onGrid; b.onGridN++; }
    if (ep.spreadMs !== null) { b.spreadSum += ep.spreadMs; b.spreadN++; }
    if (ep.alignmentMs !== null) { b.alignSum += ep.alignmentMs; b.alignN++; }
    if (ep.inKey !== null) { b.inKeySum += ep.inKey; b.inKeyN++; }

    if (age >= 0 && age <= 14) {
      b.recentSecs += ep.secs;
      if (ep.bpm > b.recentMaxBpm) b.recentMaxBpm = ep.bpm;
      if (ep.spreadMs !== null) { b.recentSpreadSum += ep.spreadMs; b.recentSpreadN++; }
      if (ep.onGrid !== null) { b.recentOnGridSum += ep.onGrid; b.recentOnGridN++; }
      if (ep.inKey !== null) { b.recentInKeySum += ep.inKey; b.recentInKeyN++; }
    }
  }

  const exercises: FreeExerciseStat[] = [];
  const troubleSpots: FreeTroubleSpot[] = [];
  const readyToAdvance: FreeNextRung[] = [];

  for (const b of buckets.values()) {
    const avgOnGrid = b.onGridN ? b.onGridSum / b.onGridN : null;
    const avgSpreadMs = b.spreadN ? Math.round(b.spreadSum / b.spreadN) : null;
    const avgAlignmentMs = b.alignN ? Math.round(b.alignSum / b.alignN) : null;
    const avgInKey = b.inKeyN ? b.inKeySum / b.inKeyN : null;

    exercises.push({
      key: b.key,
      cardId: b.cardId,
      label: b.label,
      kind: b.kind,
      scaleId: b.scaleId,
      pattern: b.pattern,
      secs: b.secs,
      episodes: b.episodes,
      days: b.days.size,
      lastDay: b.lastDay,
      bestBpm: b.bestBpm,
      bestDivision: b.bestDivision,
      avgOnGrid,
      avgSpreadMs,
      avgAlignmentMs,
      avgInKey,
      tendency: tendencyOf(avgAlignmentMs, avgSpreadMs),
      shapes: [...b.shapes],
    });

    if (!b.cardId || b.recentSecs < 20) continue;

    const rSpread = b.recentSpreadN ? b.recentSpreadSum / b.recentSpreadN : null;
    const rGrid = b.recentOnGridN ? b.recentOnGridSum / b.recentOnGridN : null;
    const rKey = b.recentInKeyN ? b.recentInKeySum / b.recentInKeyN : null;

    // Detect timing/intonation trouble spots from Free Play
    const looseTiming = (rSpread !== null && rSpread >= 40) || (rGrid !== null && rGrid < 0.72);
    const shakyNotes = rKey !== null && rKey < 0.82 && b.kind === "scale";
    if (looseTiming || shakyNotes) {
      const bpm = b.recentMaxBpm || b.bestBpm;
      const suggestedBpm = bpm >= 52 ? Math.max(44, Math.round((bpm * 0.86) / 2) * 2) : null;
      const detail = looseTiming
        ? rSpread !== null
          ? `±${Math.round(rSpread)} ms spread${bpm ? ` at ♩ ${bpm}` : ""}`
          : `${Math.round((rGrid ?? 0) * 100)}% on grid`
        : `${Math.round((rKey ?? 0) * 100)}% in-key notes`;
      troubleSpots.push({
        cardId: b.cardId,
        label: b.label,
        reason: `Free Play · ${b.label} (${detail}${suggestedBpm ? ` — tighten at ♩ ${suggestedBpm}` : ""})`,
        lastBpm: bpm,
        suggestedBpm,
        severity: (looseTiming ? (rSpread ? rSpread / 40 : 1.2) : 0) + (shakyNotes ? 1.1 : 0),
      });
    } else if (
      b.kind === "scale" &&
      b.scaleId &&
      b.pattern &&
      b.recentSecs >= 45 &&
      (rGrid === null || rGrid >= 0.84) &&
      (rKey === null || rKey >= 0.9)
    ) {
      const next = NEXT_SCALE_RUNG[b.pattern];
      if (next) {
        const nextCardId = `scale:${b.scaleId}:${next.next}`;
        const parsed = parseScaleId(b.cardId);
        if (parsed && !buckets.has(nextCardId)) {
          readyToAdvance.push({
            fromCardId: b.cardId,
            nextCardId,
            label: `${b.scaleId.replace("-", " ")} · ${next.name}`,
            reason: `Solid ${PATTERN_LABEL[b.pattern]} in Free Play${b.bestBpm ? ` (♩ ${b.bestBpm})` : ""} — ready for ${next.name}`,
          });
        }
      }
    }
  }

  exercises.sort((a, b) => b.secs - a.secs);
  troubleSpots.sort((a, b) => b.severity - a.severity);

  // Neck zone coverage analysis
  const totalZoneNotes = zones[0] + zones[1] + zones[2] + zones[3];
  const zoneShares: [number, number, number, number] = totalZoneNotes > 0
    ? [zones[0] / totalZoneNotes, zones[1] / totalZoneNotes, zones[2] / totalZoneNotes, zones[3] / totalZoneNotes]
    : [0, 0, 0, 0];

  let neglectedZoneLabel: string | null = null;
  if (totalZoneNotes >= 40) {
    // Focus on core playable zones 0..2 first (frets 0-11), then 12+
    const core = [0, 1, 2] as const;
    const minIdx = core.reduce((best, i) => (zoneShares[i] < zoneShares[best] ? i : best), 0 as 0 | 1 | 2);
    if (zoneShares[minIdx] < 0.12) neglectedZoneLabel = ZONE_NAMES[minIdx];
    else if (zoneShares[3] < 0.05) neglectedZoneLabel = ZONE_NAMES[3];
  }

  const recommendations: FreeRecommendation[] = [];
  for (const spot of troubleSpots.slice(0, 2)) {
    recommendations.push({
      kind: "tighten",
      cardId: spot.cardId,
      title: `Tighten ${spot.label}`,
      reason: spot.reason,
    });
  }
  for (const rung of readyToAdvance.slice(0, 2)) {
    recommendations.push({
      kind: "advance",
      cardId: rung.nextCardId,
      title: `Next rung · ${rung.label}`,
      reason: rung.reason,
    });
  }
  if (neglectedZoneLabel) {
    recommendations.push({
      kind: "explore-neck",
      cardId: null,
      title: `Explore ${neglectedZoneLabel}`,
      reason: `Only ${Math.round((zoneShares[ZONE_NAMES.indexOf(neglectedZoneLabel)] ?? 0) * 100)}% of your Free Play notes land there — pin your fretboard window higher or lower next session.`,
    });
  }

  return {
    totalSeconds,
    weekSeconds,
    totalNotes,
    episodeCount: all.length,
    activeDays: days.size,
    recentEpisodes: [...all].reverse().slice(0, 20),
    exercises,
    zones,
    zoneShares,
    neglectedZoneLabel,
    warmedUpToday,
    warmedKeysToday,
    troubleSpots,
    readyToAdvance,
    recommendations,
    byDaySeconds,
  };
}
