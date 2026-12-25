import type { Deck, Focus } from "./deck";
import type { AttemptConditions } from "./leitner";
import type { SessionPlan } from "./planner";
import type { Spot } from "./spot";
import type { Outcome, PassEntry, Phase } from "./useSession";
import type { VisitState } from "./visit";

// Device-local operational checkpoints of an unfinished practice session and the open room/route
// so navigating to Tuner/Mic/Devices, switching tabs, or reloading the browser keeps the active
// exercise open and preserves full operational state (tempo, pass log, banked clean pass, spot,
// visit state). Permanent progress (bar mastery, clean tempo peaks, boxes, attempts) also writes
// directly to the Leitner store and sync journal as passes land; these checkpoints are local only.

export const PARTIAL_SESSION_KEY = "guitar-partial-sessions-v1";
export const APP_STATE_KEY = "guitar-app-state-v1";
const MAX_SAVED_SESSIONS = 6;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type VisitMemoryStage = "page" | "landmarks" | "hidden";

export interface VisitSnapshot {
  cardId: string;
  phase: Phase;
  bpm: number;
  target: number;
  startBpm: number;
  handTempo: boolean;
  heardBpm: number | null;
  banked: { bpm: number; share: number; conditions: AttemptConditions } | null;
  passes: number[];
  passLog: PassEntry[];
  takes: { clean: number; unclean: number };
  lastTake: { hit: number; total: number; clean: boolean } | null;
  loopLocked: boolean;
  freeRide: boolean;
  wrapUp: boolean;
  slowed: number;
  backed: number;
  spotted: number;
  spot: Spot | null;
  memoryStage: VisitMemoryStage;
  memorySeen: VisitMemoryStage[];
  exposed: boolean;
  heard?: boolean; // the music was played to the player during a memory visit
  committed?: boolean;
  cardMs: number;
  visitState: VisitState;
  spotFrom?: "pace" | "time"; // where the exercise was when the part was taken out
  unit?: { bpm: number; visit: VisitState } | null; // the whole exercise's tempo while one bar works alone
}

export interface SessionSnapshot {
  queue: string[];
  pos: number;
  log: Outcome[];
  selfGuided: boolean;
  activeMs: number;
  recordedOutcomes: number;
  recordedMs: number;
  visit?: VisitSnapshot | null;
}

export interface PartialSession extends SessionSnapshot {
  v: 1;
  tuneId: string;
  focus: Focus;
  savedAt: number;
  day: string;
  blocks: SessionPlan["blocks"];
  gapIds: string[];
}

export interface PersistedRoomLaunch {
  tuneId: string | null;
  cardId?: string;
  focus?: Focus;
  curriculum?: boolean;
  mixIds?: string[];
  studyHubIds?: string[];
  autoStart?: boolean;
  chosenTuneId?: string | null;
}

export interface PersistedAppState {
  v: 1;
  savedAt: number;
  route: { tab: string; song: string | null };
  room: PersistedRoomLaunch | null;
  roomLive: boolean;
  surface: "practice" | "free" | "looper" | "studio" | "sing" | "tuner" | "metronome";
}

export const partialSessionKey = (tuneId: string, focus: Focus): string => `${tuneId}\u0000${focus}`;

function validVisit(value: unknown): value is VisitSnapshot {
  if (!value || typeof value !== "object") return false;
  const v = value as Partial<VisitSnapshot>;
  return (
    typeof v.cardId === "string" &&
    v.cardId.length > 0 &&
    typeof v.phase === "string" &&
    typeof v.bpm === "number" &&
    Number.isFinite(v.bpm) &&
    v.bpm > 0 &&
    typeof v.target === "number" &&
    Number.isFinite(v.target) &&
    typeof v.startBpm === "number" &&
    Number.isFinite(v.startBpm) &&
    Array.isArray(v.passes) &&
    Array.isArray(v.passLog) &&
    typeof v.cardMs === "number" &&
    Number.isFinite(v.cardMs) &&
    v.cardMs >= 0 &&
    Boolean(v.visitState && typeof v.visitState === "object")
  );
}

function validSession(value: unknown): value is PartialSession {
  if (!value || typeof value !== "object") return false;
  const s = value as Partial<PartialSession>;
  return (
    s.v === 1 &&
    typeof s.tuneId === "string" &&
    s.tuneId.length > 0 &&
    typeof s.focus === "string" &&
    typeof s.savedAt === "number" &&
    Number.isFinite(s.savedAt) &&
    typeof s.day === "string" &&
    Array.isArray(s.queue) &&
    s.queue.every((id) => typeof id === "string") &&
    typeof s.pos === "number" &&
    Number.isInteger(s.pos) &&
    s.pos >= 0 &&
    s.pos < s.queue.length &&
    Array.isArray(s.log) &&
    Array.isArray(s.blocks) &&
    Array.isArray(s.gapIds) &&
    typeof s.selfGuided === "boolean" &&
    typeof s.activeMs === "number" &&
    Number.isFinite(s.activeMs) &&
    s.activeMs >= 0 &&
    typeof s.recordedOutcomes === "number" &&
    Number.isInteger(s.recordedOutcomes) &&
    s.recordedOutcomes >= 0 &&
    typeof s.recordedMs === "number" &&
    Number.isFinite(s.recordedMs) &&
    s.recordedMs >= 0 &&
    (s.visit === undefined || s.visit === null || validVisit(s.visit))
  );
}

function hasProgress(s: Pick<PartialSession, "pos" | "log" | "visit">): boolean {
  return s.pos > 0 || s.log.length > 0 || Boolean(s.visit);
}

function readAll(now = Date.now()): Record<string, PartialSession> {
  try {
    const raw = localStorage.getItem(PARTIAL_SESSION_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, PartialSession> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (validSession(v) && now - v.savedAt <= MAX_AGE_MS && hasProgress(v)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(entries: Record<string, PartialSession>): void {
  try {
    const trimmed = Object.entries(entries)
      .sort((a, b) => b[1].savedAt - a[1].savedAt)
      .slice(0, MAX_SAVED_SESSIONS);
    if (!trimmed.length) localStorage.removeItem(PARTIAL_SESSION_KEY);
    else localStorage.setItem(PARTIAL_SESSION_KEY, JSON.stringify(Object.fromEntries(trimmed)));
  } catch {
    // convenience only: ignore quota or unavailable storage
  }
}

export function loadPartialSession(tuneId: string, focus: Focus, now = Date.now()): PartialSession | null {
  const all = readAll(now);
  return all[partialSessionKey(tuneId, focus)] ?? null;
}

export function savePartialSession(session: PartialSession): void {
  if (session.pos >= session.queue.length || !hasProgress(session)) {
    clearPartialSession(session.tuneId, session.focus);
    return;
  }
  const all = readAll(session.savedAt);
  all[partialSessionKey(session.tuneId, session.focus)] = session;
  writeAll(all);
}

export function clearPartialSession(tuneId: string, focus: Focus): void {
  const all = readAll();
  const key = partialSessionKey(tuneId, focus);
  if (!(key in all)) return;
  delete all[key];
  writeAll(all);
}

/**
 * Reconciles a saved partial session against the current deck (for example if a mixed guest tune
 * was removed or toggled off). Returns null if no unfinished exercises remain.
 */
export function resolvePartialSession(saved: PartialSession | null, deck: Deck): PartialSession | null {
  if (!saved) return null;
  const valid = new Set(deck.cards.map((c) => c.id));
  const queue: string[] = [];
  const indexMap = new Map<number, number>();
  let pos = 0;
  saved.queue.forEach((id, i) => {
    if (!valid.has(id)) return;
    indexMap.set(i, queue.length);
    queue.push(id);
    if (i < saved.pos) pos++;
  });
  if (!queue.length || pos >= queue.length) return null;
  const visit = saved.visit && saved.visit.cardId === queue[pos] ? saved.visit : null;
  if (pos === 0 && saved.log.length === 0 && !visit) return null;
  const keptSet = new Set(queue);
  const log = saved.log.map((entry) => ({ ...entry, at: indexMap.get(entry.at) ?? -1 }));
  const blocks = saved.blocks
    .map((block) => ({ ...block, cards: block.cards.filter((id) => keptSet.has(id)) }))
    .filter((block) => block.cards.length > 0);
  const gapIds = saved.gapIds.filter((id) => keptSet.has(id));
  return {
    ...saved,
    queue,
    pos,
    log,
    blocks,
    gapIds,
    visit,
    recordedOutcomes: Math.min(saved.recordedOutcomes, log.length),
  };
}

export function partialSessionProgress(saved: PartialSession): { done: number; total: number; remaining: number } {
  const total = saved.queue.length;
  const done = Math.min(total, Math.max(0, saved.pos));
  return { done, total, remaining: Math.max(0, total - done) };
}

export function loadAppState(now = Date.now()): PersistedAppState | null {
  try {
    const raw = localStorage.getItem(APP_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedAppState> | null;
    if (!parsed || parsed.v !== 1 || typeof parsed.savedAt !== "number" || now - parsed.savedAt > MAX_AGE_MS) return null;
    if (!parsed.route || typeof parsed.route.tab !== "string") return null;
    const surface = parsed.surface === "free" || parsed.surface === "looper" || parsed.surface === "studio" || parsed.surface === "sing" || parsed.surface === "tuner" || parsed.surface === "metronome" ? parsed.surface : "practice";
    const room = parsed.room && typeof parsed.room === "object" && (parsed.room.tuneId === null || typeof parsed.room.tuneId === "string") ? parsed.room : null;
    return {
      v: 1,
      savedAt: parsed.savedAt,
      route: { tab: parsed.route.tab, song: typeof parsed.route.song === "string" ? parsed.route.song : null },
      room,
      roomLive: Boolean(parsed.roomLive && room),
      surface,
    };
  } catch {
    return null;
  }
}

export function saveAppState(state: Omit<PersistedAppState, "v" | "savedAt">): void {
  try {
    const payload: PersistedAppState = { v: 1, savedAt: Date.now(), ...state };
    localStorage.setItem(APP_STATE_KEY, JSON.stringify(payload));
  } catch {
    // convenience only: ignore quota or unavailable storage
  }
}

export function clearAppState(): void {
  try {
    localStorage.removeItem(APP_STATE_KEY);
  } catch {
    // ignore
  }
}
