import "../sync/journal"; // registers with storage on load, before anything can write
import "./styles";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { openPractice } from "../audio/openPractice";
import { AbyssalWater, type WaterScene } from "../components/AbyssalWater";
import { DeviceSync } from "../components/DeviceSync";
import { Glyph } from "../components/Glyph";
import { GuitarNav } from "../components/GuitarNav";
import { KeyContext, RomanContext } from "../components/keyContext";
import { OverviewView } from "../components/OverviewView";
import type { RoomLaunch } from "../components/PracticeRoom";
import { SaveNotice } from "../components/SaveNotice";
import type { RoomHandle, RoomRequest, RoomSurface } from "../components/SongCoach";
import type { PracticeLaunchOptions } from "../components/TuneView";
import { VolumeControl } from "../components/VolumeControl";
import { getKey } from "../core";
import type { KeyInfo } from "../core/contract";
import { initCalibration } from "../listen/calibration";
import { useInput } from "../listen/useInput";
import { useVirtualGuitar } from "../listen/virtualGuitar";
import type { TutorTargetTab } from "../overview/modes";
import { PlatformStatus } from "../platform/PlatformStatus";
import { offerParkedPractice } from "../platform/practiceWindow";
import { registerOfflineShell } from "../pwa";
import { isCurriculumStudyId } from "../song/curriculum";
import { isKeyStudyId } from "../song/keyStudy";
import { loadAppState, saveAppState } from "../song/resume";
import { clearStorageError, getStoredItem, reportStorageError, setStoredItem } from "../storage";
import { deviceTransferring } from "../sync/devices";
import {
  CurriculumView, EarHub, FocusView, FreePlayView, GuitarTools, LooperView, Opening, PracticeRoom, preloadRooms, ProgressView, ScalesView, SingView, StudioView, TriadsView, TuneView,
} from "./rooms";
import { RoomBoundary } from "./RoomBoundary";
import { HOME, KEY_STORAGE, primaryTab, routeOf, stageReadySelector, TAB_CYCLE, tabRank, toPersistedRoom, trySaveTune, VALID_TABS, type PracticeLaunch, type Route, type ShellTool, type Tab } from "./route";
import { TopBar } from "./TopBar";
import { transitionScreen, type PressOrigin, type TransitionKind } from "./transition";

initCalibration(); // the saved microphone calibration, before the first render
registerOfflineShell();

export default function MainApp() {
  const [initialApp] = useState(() => loadAppState());
  const [route, setRoute] = useState<Route>(() => {
    const fromHistory = routeOf(history.state);
    if (fromHistory) return fromHistory;
    if (initialApp && VALID_TABS.has(initialApp.route.tab as Tab)) {
      return { tab: initialApp.route.tab as Tab, song: initialApp.route.song, depth: 0 };
    }
    return HOME;
  });
  const [navDir, setNavDir] = useState<"right" | "left" | "fade">("fade");
  const routeRef = useRef(route);
  routeRef.current = route;
  const tab = route.tab;
  const [launch, setLaunch] = useState<PracticeLaunch>();
  // the Play tab's room: mounted from the first visit, parked (not unmounted) behind other tabs,
  // and restored across page reloads or Devices/Ear/Triads visits so open exercises stay durable.
  const [room, setRoom] = useState<RoomLaunch | null>(() => {
    if (initialApp?.room) return { ...initialApp.room, serial: 1, autoStart: false, autoResume: initialApp.roomLive };
    return route.tab === "play" ? { serial: 1, tuneId: null } : null;
  });
  const roomRef = useRef<RoomLaunch | null>(room);
  roomRef.current = room;
  const suspendedRoomRef = useRef<RoomLaunch | null>(null);
  const roomSerial = useRef(1);
  const roomHandle = useRef<RoomHandle | null>(null);
  const leaving = useRef(0);
  /**
   * Let the room finish and save, for one asker at a time: whoever asked last goes on. False when a
   * newer choice took over, or when practice could not be saved (the room then stays as it was).
   */
  const leaveRoom = useCallback(async (): Promise<boolean> => {
    const turn = ++leaving.current;
    try {
      await roomHandle.current?.leave();
      if (turn === leaving.current) clearStorageError("practice-leave");
    } catch (error) {
      if (turn === leaving.current) reportStorageError("practice-leave", error, error instanceof Error ? error.message : undefined);
      return false;
    }
    return turn === leaving.current;
  }, []);
  const [roomLive, setRoomLive] = useState(() => Boolean(initialApp?.roomLive && initialApp?.room));
  const roomLiveRef = useRef(roomLive);
  roomLiveRef.current = roomLive;
  const initialSurface: RoomSurface = initialApp?.room && route.tab === "play" ? initialApp.surface : "practice";
  const [roomSurface, setRoomSurface] = useState<RoomSurface>(initialSurface);
  const roomSurfaceRef = useRef<RoomSurface>(initialSurface);
  roomSurfaceRef.current = roomSurface;
  const [roomRequest, setRoomRequest] = useState<RoomRequest | undefined>(() =>
    initialSurface !== "practice" ? { serial: 1, kind: initialSurface } : undefined,
  );
  const lastPress = useRef<PressOrigin | null>(null);
  useEffect(() => {
    const press = (event: PointerEvent) => { lastPress.current = { el: event.target as Element | null, x: event.clientX, y: event.clientY }; };
    window.addEventListener("pointerdown", press, true);
    return () => window.removeEventListener("pointerdown", press, true);
  }, []);
  /** Save the room and close it, keeping what it takes to open it again as it was. False if it could not save. */
  const suspendRoom = useCallback(async (): Promise<boolean> => {
    const wasLive = roomLiveRef.current;
    if (!(await leaveRoom())) return false;
    const current = roomRef.current; // the tune may have changed while the room was saving
    if (current) suspendedRoomRef.current = { ...current, autoStart: false, autoResume: wasLive };
    setRoom(null);
    setRoomLive(false);
    roomSurfaceRef.current = "practice";
    setRoomSurface("practice");
    return true;
  }, [leaveRoom]);
  const reopenRoom = useCallback(() => {
    const suspended = suspendedRoomRef.current;
    if (!suspended) return;
    suspendedRoomRef.current = null;
    roomSerial.current += 1;
    setRoom({ ...suspended, serial: roomSerial.current });
  }, []);
  const [stateRevision, setStateRevision] = useState(0);
  const [devicesOpen, setDevicesOpen] = useState(() => new URLSearchParams(location.hash.slice(1)).has("pair"));
  const [toolsTool, setToolsTool] = useState<ShellTool | null>(null);
  const [singTuneId, setSingTuneId] = useState<string | null>(null);
  const toolsRef = useRef(toolsTool);
  toolsRef.current = toolsTool;
  const devicesRef = useRef(devicesOpen);
  devicesRef.current = devicesOpen;
  const closeDevicesRef = useRef<() => void>(() => undefined);
  const toolsOpen = toolsTool !== null;
  const handleRoomSurface = useCallback((surface: RoomSurface) => {
    roomSurfaceRef.current = surface;
    setRoomSurface(surface);
  }, []);
  const topbar = useRef<HTMLElement>(null);
  useEffect(() => {
    const header = topbar.current;
    if (!header) return;
    const measure = () => document.documentElement.style.setProperty("--topbar-h", `${header.getBoundingClientRect().height}px`);
    measure();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    observer?.observe(header);
    return () => { observer?.disconnect(); document.documentElement.style.removeProperty("--topbar-h"); };
  }, []);

  // ---------- routes and the browser history ----------
  const backRef = useRef<() => void>(() => undefined);
  const leftSurface = useRef<RoomSurface>("practice"); // what was open in the room when the player went to another tab
  useEffect(() => {
    try { history.replaceState({ ...(history.state ?? {}), ffl: routeRef.current }, ""); } catch { /* history is a convenience */ }
    const onPop = (event: PopStateEvent) => {
      const prev = routeRef.current;
      const prevTool = toolsRef.current;
      const prevSurface = roomSurfaceRef.current;
      const nextRoute = routeOf(event.state) ?? HOME;
      // Back with something open over the page closes that first, like the app's own Back.
      if (nextRoute.depth < prev.depth && (devicesRef.current || prevTool || (prev.tab === "play" && prevSurface !== "practice"))) {
        try { history.pushState({ ffl: prev }, ""); } catch { /* history is a convenience */ }
        if (!devicesRef.current) backRef.current();
        else if (!deviceTransferring()) closeDevicesRef.current(); // a transfer under way has its own Cancel
        return;
      }
      if (devicesRef.current && deviceTransferring()) {
        try { history.replaceState({ ffl: prev }, ""); } catch { /* history is a convenience */ }
        return;
      }
      if (devicesRef.current) closeDevicesRef.current();
      const diff = tabRank(nextRoute, null, "practice") - tabRank(prev, prevTool, prevSurface);
      const dir: TransitionKind = diff > 0 ? "right" : diff < 0 ? "left" : "fade";
      routeRef.current = nextRoute;
      toolsRef.current = null;
      // Back to the room: with the instrument that was open in it, which closed while the room was out of sight
      const surface: RoomSurface = nextRoute.tab === "play" && prev.tab !== "play" && roomRef.current ? leftSurface.current : "practice";
      roomSurfaceRef.current = surface;
      transitionScreen(
        dir,
        () => {
          setToolsTool(null);
          setRoomSurface(surface);
          if (surface !== "practice") setRoomRequest((held) => ({ serial: (held?.serial ?? 0) + 1, kind: surface }));
          setLaunch(undefined);
          setNavDir(dir);
          setRoute(nextRoute);
        },
        { waitSelector: stageReadySelector(nextRoute.tab, null, surface) },
      );
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  /** Move to a place. Returns whether a history entry was added. */
  const go = useCallback((tab: Tab, song: string | null = null, replace = false, commit?: () => void, targetSurface: RoomSurface = "practice"): boolean => {
    const now = routeRef.current;
    const prevTool = toolsRef.current;
    const prevSurface = roomSurfaceRef.current;
    if (now.tab === tab && now.song === song && !prevTool && (tab !== "play" || prevSurface === targetSurface)) {
      commit?.();
      return false;
    }
    const next: Route = { tab, song, depth: replace ? now.depth : tab === "tutor" && song === null ? 0 : now.depth + 1 };
    const diff = tabRank(next, null, targetSurface) - tabRank(now, prevTool, prevSurface);
    const dir: TransitionKind = diff > 0 ? "right" : diff < 0 ? "left" : "fade";
    const toPractice = tab === "play" && targetSurface === "practice";
    if (now.tab === "play" && tab !== "play") leftSurface.current = prevSurface;
    routeRef.current = next;
    toolsRef.current = null;
    roomSurfaceRef.current = targetSurface;
    const apply = () => {
      setToolsTool(null);
      setRoomSurface(targetSurface);
      setNavDir(dir);
      commit?.();
      setRoute(next);
      window.scrollTo?.(0, 0);
    };
    transitionScreen(dir, apply, {
      morphFrom: toPractice ? lastPress.current?.el ?? null : null,
      waitSelector: stageReadySelector(tab, null, targetSurface),
    });
    try {
      if (replace || next.depth === 0) history.replaceState({ ffl: next }, "");
      else history.pushState({ ffl: next }, "");
    } catch { /* history is a convenience */ }
    return !replace && next.depth > 0;
  }, []);
  const historyBack = useCallback(() => { history.back(); }, []);
  const closeTools = useCallback(() => {
    if (!toolsRef.current) return;
    const prev = routeRef.current;
    const diff = tabRank(prev, null, "practice") - tabRank(prev, toolsRef.current, roomSurfaceRef.current);
    const dir: TransitionKind = diff > 0 ? "right" : diff < 0 ? "left" : "left";
    toolsRef.current = null;
    transitionScreen(dir, () => {
      setNavDir(dir);
      setToolsTool(null);
    }, { waitSelector: stageReadySelector(prev.tab, null, "practice") });
  }, []);

  // the key only drives the scale-shape explorer; songs bring their own
  const [key, setKey] = useState<KeyInfo>(() => {
    try {
      return getKey(getStoredItem(KEY_STORAGE) ?? "A");
    } catch {
      return getKey("A");
    }
  });
  const changeKey = useCallback((tonic: string) => {
    setKey(getKey(tonic));
    try {
      setStoredItem(KEY_STORAGE, tonic);
    } catch {
      // preference only
    }
  }, []);
  const refreshState = useCallback(() => {
    setLaunch(undefined);
    try { setKey(getKey(getStoredItem(KEY_STORAGE) ?? "A")); } catch { /* Existing key remains usable. */ }
    setStateRevision((revision) => revision + 1);
  }, []);

  // one guitar input for the whole shell: the menus, the tune views and every session share it
  // On the dev server, ?virtual-guitar swaps in a scriptable guitar (listen/virtualGuitar.ts).
  const input = useVirtualGuitar(useInput({ fftSize: 4096, intervalMs: 25 }));
  useEffect(preloadRooms, []);
  const { autoStart } = input;
  useEffect(() => { autoStart(); }, [autoStart]);

  // ---------- the Play tab's room ----------
  /** Replace what the room plays, after a session under way there has finished and saved. */
  const startPractice = useCallback(async (tuneId: string | null, cardId?: string, prepared = false, options?: PracticeLaunchOptions) => {
    if (!prepared) openPractice(input); // before anything is awaited: browsers open sound only inside the tap
    if (!(await leaveRoom())) return;
    if (tuneId && !isKeyStudyId(tuneId) && !isCurriculumStudyId(tuneId)) trySaveTune(tuneId);
    setLaunch(undefined);
    suspendedRoomRef.current = null;
    roomSerial.current += 1;
    const nextRoom: RoomLaunch = { serial: roomSerial.current, tuneId, cardId, ...options };
    go("play", null, false, () => {
      setRoomRequest(undefined);
      setRoom(nextRoom);
    });
  }, [input, go, leaveRoom]);
  const startTune = useCallback((tuneId: string | null, cardId?: string, prepared = false, options?: PracticeLaunchOptions) => { void startPractice(tuneId, cardId, prepared, options); }, [startPractice]);
  const startCurriculum = useCallback(() => { void startPractice(null, undefined, false, { curriculum: true }); }, [startPractice]);
  /** The Play tab: back to the room as it was left, or the next session when none is open. */
  const openPlay = useCallback(() => {
    setLaunch(undefined);
    if (!room) {
      const suspended = suspendedRoomRef.current;
      if (suspended) {
        suspendedRoomRef.current = null;
        roomSerial.current += 1;
        const restored: RoomLaunch = { ...suspended, serial: roomSerial.current };
        go("play", null, false, () => {
          setRoomRequest(undefined);
          setRoom(restored);
        }, "practice");
        return;
      }
      void startPractice(null, undefined, false, { curriculum: true });
      return;
    }
    if (routeRef.current.tab === "play" && !toolsRef.current) {
      if (roomSurfaceRef.current === "practice") return;
      const diff = tabRank(routeRef.current, null, "practice") - tabRank(routeRef.current, null, roomSurfaceRef.current);
      const dir: TransitionKind = diff > 0 ? "right" : diff < 0 ? "left" : "fade";
      roomSurfaceRef.current = "practice";
      transitionScreen(dir, () => {
        setNavDir(dir);
        setRoomSurface("practice");
        setRoomRequest((prev) => ({ serial: (prev?.serial ?? 0) + 1, kind: "practice" }));
      }, { waitSelector: stageReadySelector("play", null, "practice") });
      return;
    }
    go("play", null, false, () => {
      setRoomRequest((prev) => ({ serial: (prev?.serial ?? 0) + 1, kind: "practice" }));
    }, "practice");
  }, [room, go, startPractice]);
  const back = useCallback(() => {
    if (toolsOpen) { closeTools(); return; }
    if (routeRef.current.tab === "play" && roomSurfaceRef.current !== "practice") { openPlay(); return; }
    setLaunch(undefined);
    if (routeRef.current.depth > 0) historyBack();
    else go("tutor");
  }, [go, toolsOpen, closeTools, historyBack, openPlay]);
  backRef.current = back;
  /** The room closed itself (Esc, another window took the practice): it unmounts, the shell steps back. */
  const closeRoom = useCallback(() => {
    suspendedRoomRef.current = null;
    setRoom(null);
    setRoomLive(false);
    roomSurfaceRef.current = "practice";
    setRoomSurface("practice");
    if (routeRef.current.tab !== "play") return;
    if (routeRef.current.depth > 0) historyBack();
    else go("tutor");
  }, [go, historyBack]);
  // arriving on Play through history with no room (after a reload or a closed room): the next session
  useEffect(() => {
    if (tab !== "play" || room || devicesOpen) return; // Devices keeps practice closed until it is done
    const suspended = suspendedRoomRef.current;
    suspendedRoomRef.current = null;
    roomSerial.current += 1;
    setRoom(suspended ? { ...suspended, serial: roomSerial.current } : { serial: roomSerial.current, tuneId: null, curriculum: true });
  }, [tab, room, devicesOpen]);
  /** Devices pairs only outside practice: save and park the room snapshot, then reopen it on close. */
  const changeDevices = useCallback((open: boolean) => {
    if (!open) {
      leaving.current++; // an opening still waiting for the room to save is called off
      setToolsTool(null);
      setDevicesOpen(false);
      reopenRoom();
      return;
    }
    void (async () => {
      if (!(await suspendRoom())) return;
      setToolsTool(null);
      setDevicesOpen(true);
    })();
  }, [suspendRoom, reopenRoom]);
  closeDevicesRef.current = () => changeDevices(false);
  const handleChosenTune = useCallback((tuneId: string) => {
    setRoom((prev) => (prev ? { ...prev, chosenTuneId: tuneId } : prev));
  }, []);
  // Persist the shell's route and open room state so reloading or reopening the app restores
  // the exact tune/exercise cleanly.
  useEffect(() => {
    const activeRoom = room ?? suspendedRoomRef.current;
    const liveFlag = room ? roomLive : Boolean(suspendedRoomRef.current?.autoResume);
    saveAppState({
      route: { tab: route.tab, song: route.song },
      room: toPersistedRoom(activeRoom),
      roomLive: liveFlag,
      surface: roomSurface,
    });
  }, [route.tab, route.song, room, roomLive, roomSurface, devicesOpen]);

  const moveTab = useCallback((dir: 1 | -1) => {
    setLaunch(undefined);
    const at = TAB_CYCLE.indexOf(primaryTab(routeRef.current.tab));
    const next = TAB_CYCLE[(at + dir + TAB_CYCLE.length) % TAB_CYCLE.length];
    if (next === "play") openPlay();
    else go(next);
  }, [go, openPlay]);

  const openLibrary = useCallback(() => { setLaunch(undefined); go("tunes", null); }, [go]);
  const openCurriculum = useCallback(() => { setLaunch(undefined); go("curriculum", null); }, [go]);
  const openTunes = openLibrary;
  const openSong = useCallback((tuneId: string) => {
    trySaveTune(tuneId);
    setLaunch({ kind: "song", tuneId });
    go("tunes", tuneId);
  }, [go]);
  const listenSong = useCallback((tuneId: string) => {
    trySaveTune(tuneId);
    setLaunch({ kind: "listen", tuneId });
    go("tunes", tuneId);
  }, [go]);
  /** TuneView moves between its library and a song itself (a pick, a tune change in guitar mode). */
  const songRoute = useCallback((tuneId: string | null, replace = false) => { go("tunes", tuneId, replace); }, [go]);

  /**
   * One practice surface per window owns the practice lock, so with a room open the shell never
   * mounts a second one: instruments and free play open inside the room, and the separate
   * trainers (Triads, Ear) first let the room finish and save.
   */
  const askRoom = useCallback((kind: RoomRequest["kind"], tuneId?: string | null) => {
    setLaunch(undefined);
    const targetSurface: RoomSurface = kind === "settings" ? "practice" : kind;
    const now = routeRef.current;
    const prevTool = toolsRef.current;
    if (now.tab === "play" && !prevTool) {
      if (kind !== "settings" && roomSurfaceRef.current === targetSurface && tuneId === undefined) return;
      const diff = tabRank(now, null, targetSurface) - tabRank(now, null, roomSurfaceRef.current);
      const dir: TransitionKind = diff > 0 ? "right" : diff < 0 ? "left" : "fade";
      roomSurfaceRef.current = targetSurface;
      if (kind === "settings" && dir === "fade") {
        setRoomRequest((prev) => ({ serial: (prev?.serial ?? 0) + 1, kind, tuneId }));
        return;
      }
      transitionScreen(dir, () => {
        setNavDir(dir);
        setRoomSurface(targetSurface);
        setRoomRequest((prev) => ({ serial: (prev?.serial ?? 0) + 1, kind, tuneId }));
      }, { waitSelector: stageReadySelector("play", null, targetSurface) });
      return;
    }
    go("play", null, false, () => {
      setRoomRequest((prev) => ({ serial: (prev?.serial ?? 0) + 1, kind, tuneId }));
    }, targetSurface);
  }, [go]);
  const openTools = useCallback((tool: ShellTool, tuneId?: string | null) => {
    setDevicesOpen(false);
    if (tool === "sing" && tuneId !== undefined) setSingTuneId(tuneId);
    if (room && roomHandle.current) { askRoom(tool, tuneId); return; }
    if (toolsRef.current === tool && tuneId === undefined) return;
    const diff = tabRank(routeRef.current, tool, "practice") - tabRank(routeRef.current, toolsRef.current, roomSurfaceRef.current);
    const dir: TransitionKind = diff > 0 ? "right" : diff < 0 ? "left" : "fade";
    toolsRef.current = tool;
    transitionScreen(dir, () => {
      if (room) setRoom(null); // drop an empty or still-loading PracticeRoom so two PracticeWindowBoundaries never race
      setNavDir(dir);
      setToolsTool(tool);
    }, { waitSelector: stageReadySelector(routeRef.current.tab, tool, "practice") });
  }, [room, askRoom]);
  const openSingSong = useCallback((tuneId: string) => { openTools("sing", tuneId); }, [openTools]);
  const openSettings = useCallback(() => {
    setDevicesOpen(false);
    if (room && roomHandle.current) askRoom("settings");
    else openPlay();
  }, [room, askRoom, openPlay]);
  const openMode = useCallback((target: TutorTargetTab) => {
    if (target === "free") {
      openPractice(input);
      if (room && roomHandle.current) { askRoom("free"); return; } // clears the launch itself
    }
    if ((target === "triads" || target === "ear") && room) {
      void (async () => {
        if (!(await suspendRoom())) return;
        setLaunch(undefined);
        go(target);
      })();
      return;
    }
    setLaunch(undefined);
    go(target);
  }, [input, go, room, askRoom, suspendRoom]);
  const launched = useCallback(() => setLaunch(undefined), []);
  const closeFree = back;

  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, [route.tab, route.song]);

  const canGoBack = route.depth > 0 || toolsOpen || (tab === "play" && roomSurface !== "practice");
  const roomParked = tab !== "play" || toolsOpen || devicesOpen;
  // Rooms with a practice lock of their own, reached through the browser's history: the parked room makes way
  const ownRoom = !devicesOpen && (tab === "ear" || tab === "triads" || tab === "free");
  useEffect(() => { if (ownRoom && room) void suspendRoom(); }, [ownRoom, room, suspendRoom]);
  // Restoring a backup or checking for an update needs practice to be idle; a room behind another tab is, once saved
  const offering = Boolean(room) && roomParked;
  useEffect(() => offering ? offerParkedPractice(async () => (await suspendRoom()) ? reopenRoom : null) : undefined, [offering, suspendRoom, reopenRoom]);
  const inRoom = tab === "play" && !toolsOpen ? roomSurface : null;
  const toolShown: ShellTool | null = toolsTool ?? (inRoom && inRoom !== "practice" && inRoom !== "free" ? inRoom : null);
  const waterScene: WaterScene =
    toolsTool ??
    (tab === "play"
      ? roomSurface
      : tab === "free"
        ? "free"
        : tab === "progress"
          ? "progress"
          : tab === "tunes"
            ? route.song ? "song" : "library"
            : "home");
  // Keep one continuous abyssal lagoon alive behind every screen; suspend only behind the Devices modal.
  const waterSuspended = devicesOpen;
  return (
    <KeyContext.Provider value={key}>
      <RomanContext.Provider value={true}>
        <div className={`app tab-${tab} dir-${navDir} ${toolsOpen ? "has-tools" : ""}`}>
          <AbyssalWater scene={waterScene} suspended={waterSuspended} />
          <TopBar
            ref={topbar}
            tab={toolsOpen ? null : primaryTab(tab)}
            practice={inRoom === "practice" ? "open" : roomLive ? "waiting" : "off"}
            free={!toolsOpen && (tab === "free" || inRoom === "free")}
            tool={toolShown}
            canGoBack={canGoBack}
            onBack={back}
            onTab={(next) => { setLaunch(undefined); go(next); }}
            onPractice={openPlay}
            onFree={() => openMode("free")}
            onTool={openTools}
          >
            <VolumeControl />
            <button type="button" className="device-sync-trigger shell-settings" onClick={openSettings} aria-label="Practice settings" title="Practice settings"><Glyph name="gear" size={20} /><span>Settings</span></button>
            <DeviceSync open={devicesOpen} onOpenChange={changeDevices} onUpdated={refreshState} />
          </TopBar>

          <SaveNotice />
          <PlatformStatus />

          <RoomBoundary key={toolsTool ?? tab}>
            <Suspense fallback={<Opening />}>
          {devicesOpen ? <main className="device-sync-placeholder" aria-hidden="true" /> : toolsTool === "sing" ? <SingView input={input} initialTuneId={singTuneId} onClose={closeTools} /> : toolsTool === "looper" ? <LooperView input={input} onClose={closeTools} /> : toolsTool === "studio" ? <StudioView input={input} onClose={closeTools} /> : toolsTool ? <GuitarTools input={input} initialTool={toolsTool} onToolChange={(next) => { toolsRef.current = next; setToolsTool(next); }} onClose={closeTools} /> : tab === "play" ? null : tab === "tutor" ? (
            <OverviewView key={stateRevision} input={input} onOpenMode={openMode} onOpenSong={openSong} onOpenLibrary={openLibrary} onOpenCurriculum={openCurriculum} onListenSong={listenSong} onStartPractice={startTune} />
          ) : tab === "curriculum" ? (
            <CurriculumView key={stateRevision} input={input} onPracticeCurriculum={startCurriculum} onStartPractice={startTune} onOpenSong={openSong} onOpenLibrary={openLibrary} onOpenMode={openMode} />
          ) : tab === "progress" ? (
            <ProgressView key={stateRevision} onOpenSong={openSong} onStartPractice={startTune} />
          ) : tab === "tunes" ? (
            <TuneView key={stateRevision} input={input} launch={launch} onLaunched={launched} songId={route.song} onSong={songRoute} onStartPractice={startTune} onSing={openSingSong} />
          ) : tab === "free" ? (
            <FreePlayView key={stateRevision} input={input} onClose={closeFree} />
          ) : tab === "changes" ? (
            <FocusView key={stateRevision} focus="changes" input={input} onOpenTunes={openTunes} onStartPractice={startTune} />
          ) : tab === "scales" ? (
            <ScalesView key={stateRevision} keyInfo={key} input={input} onKey={changeKey} onOpenTunes={openTunes} onStartPractice={startTune} />
          ) : tab === "reading" ? (
            <FocusView key={stateRevision} focus="reading" input={input} onOpenTunes={openTunes} onStartPractice={startTune} />
          ) : tab === "triads" ? (
            <TriadsView key={stateRevision} input={input} onExit={back} />
          ) : (
            <EarHub key={stateRevision} input={input} onOpenTunes={openTunes} />
          )}
            </Suspense>
          </RoomBoundary>
          {room && !devicesOpen ? (
            <div className="room-host" hidden={roomParked}>
              <RoomBoundary key={room.serial}>
                <Suspense fallback={<Opening />}>
                  <PracticeRoom input={input} launch={room} parked={roomParked} request={roomRequest} handle={roomHandle} onClose={closeRoom} onLive={setRoomLive} onSurface={handleRoomSurface} onChosenTune={handleChosenTune} onOpenLibrary={openLibrary} onOpenCurriculum={openCurriculum} />
                </Suspense>
              </RoomBoundary>
            </div>
          ) : null}
          <footer className="app-legal" data-nav-skip>
            <a href={import.meta.env.VITE_SOURCE_URL} target="_blank" rel="noreferrer">Source</a>
            <a href={`${import.meta.env.BASE_URL}licenses/index.html`} target="_blank" rel="noreferrer">AGPLv3 · licenses</a>
            <span>No warranty</span>
          </footer>
          <GuitarNav input={input} onHome={back} onTab={moveTab} />
        </div>
      </RomanContext.Provider>
    </KeyContext.Provider>
  );
}
