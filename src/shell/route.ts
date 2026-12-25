// Where the shell is: the tabs, the instruments, and what each looks like in the browser's history.
import type { GlyphName, TutorTargetTab } from "../overview/modes";
import type { UtilityGlyphName } from "../components/Glyph";
import type { PersistedRoomLaunch } from "../song/resume";
import type { RoomLaunch } from "../components/PracticeRoom";
import type { RoomSurface } from "../components/SongCoach";
import type { PracticeLaunchOptions } from "../components/TuneView";
import { saveCurrentTuneId } from "../tunes/library";

export type Tab = "tutor" | "curriculum" | "progress" | "play" | TutorTargetTab;
export type PracticeLaunch = PracticeLaunchOptions & { kind: "song" | "listen"; tuneId?: string };
/** Where the shell is. Mirrored into the browser history, so Back (button, key, swipe) walks it. */
export interface Route { tab: Tab; song: string | null; depth: number }

export const KEY_STORAGE = "guitar-key";
export const HOME: Route = { tab: "tutor", song: null, depth: 0 };
export const TABS: { id: Tab; label: string; glyph: GlyphName | UtilityGlyphName }[] = [
  { id: "tutor", label: "Home", glyph: "home" },
  { id: "curriculum", label: "Curriculum", glyph: "curriculum" },
  { id: "tunes", label: "Library", glyph: "library" },
  { id: "progress", label: "Progress", glyph: "progress" },
];
/** The guitar walks the primary tabs and then Play, the room they lead to. */
export const TAB_CYCLE: Tab[] = ["tutor", "curriculum", "tunes", "progress", "play"];
export const primaryTab = (tab: Tab) => tab === "curriculum" || tab === "tunes" || tab === "progress" ? tab : tab === "play" ? "play" : tab === "free" ? "free" : "tutor";
export type ShellTool = "tuner" | "metronome" | "looper" | "studio" | "sing";
export const tabRank = (route: Route, tool: ShellTool | null = null, surface: RoomSurface = "practice") => {
  if (tool === "sing") return 3.7;
  if (tool === "looper") return 3.8;
  if (tool === "studio") return 3.9;
  if (tool === "tuner") return 4;
  if (tool === "metronome") return 4.5;
  if (route.tab === "play") {
    if (surface === "metronome") return 4.5;
    if (surface === "tuner") return 4;
    if (surface === "studio") return 3.9;
    if (surface === "looper") return 3.8;
    if (surface === "sing") return 3.7;
    if (surface === "free") return 3.5;
    return 3;
  }
  const p = primaryTab(route.tab);
  if (p === "tutor") return route.tab === "tutor" ? 0 : 0.4;
  if (p === "curriculum") return 0.8;
  if (p === "tunes") return route.song ? 1.5 : 1.1;
  if (p === "free") return 3.5;
  return 2;
};

export const BOUNDARY_SETTLED = '.platform-practice[data-state="blocked"], .platform-practice[data-state="error"], .platform-practice[data-state="unsupported"]';
export const stageReadySelector = (tab: Tab, tool: ShellTool | null = null, surface: RoomSurface = "practice"): string | undefined => {
  if (tool === "sing" || (tab === "play" && surface === "sing")) return `.sing-room, ${BOUNDARY_SETTLED}`;
  if (tool === "looper" || (tab === "play" && surface === "looper")) return `.looper-room, ${BOUNDARY_SETTLED}`;
  if (tool === "studio" || (tab === "play" && surface === "studio")) return `.studio-room, ${BOUNDARY_SETTLED}`;
  if (tool === "tuner" || (tab === "play" && surface === "tuner")) return `.guitar-tools.is-tuner, ${BOUNDARY_SETTLED}`;
  if (tool === "metronome" || (tab === "play" && surface === "metronome")) return `.guitar-tools.is-metronome, ${BOUNDARY_SETTLED}`;
  if (tab === "free" || (tab === "play" && surface === "free")) return `.fp-room, ${BOUNDARY_SETTLED}`;
  if (tab === "play") return `.room-host:not([hidden]) :is(.ss-ready, .ss-run, .ss-summary, .ss-cal, .room-empty), ${BOUNDARY_SETTLED}`;
  return undefined;
};
export const routeOf = (state: unknown): Route | null => {
  const route = (state as { ffl?: Route } | null)?.ffl;
  return route && typeof route.tab === "string" && typeof route.depth === "number" ? route : null;
};
export const trySaveTune = (id: string) => { try { saveCurrentTuneId(id); } catch { /* the save notice reports it */ } };

export const VALID_TABS = new Set<Tab>(["tutor", "curriculum", "progress", "play", "tunes", "free", "changes", "scales", "reading", "ear", "triads"]);
export const toPersistedRoom = (room: RoomLaunch | null): PersistedRoomLaunch | null =>
  room
    ? {
        tuneId: room.tuneId,
        cardId: room.cardId,
        focus: room.focus,
        curriculum: room.curriculum,
        mixIds: room.mixIds,
        studyHubIds: room.studyHubIds,
        chosenTuneId: room.chosenTuneId ?? null,
      }
    : null;
