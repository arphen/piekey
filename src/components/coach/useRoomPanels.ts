// What can lie over an exercise (settings, the guitar's menu, calibration, free play, the tune chooser, an
// instrument, another tab), and the one rule about it: while anything does, the session holds still.

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SessionApi } from "../../song/useSession";
import type { RoomTool } from "./shared";

interface Panels {
  /** Settings. */
  menu: boolean;
  /** The guitar's own menu: which page is up. */
  pad: number | null;
  calib: boolean;
  /** Free play: nothing asked, a click that follows the player. */
  free: boolean;
  choosingTune: boolean;
  tool: RoomTool | null;
}

export type RoomPanels = ReturnType<typeof useRoomPanels>;

export function useRoomPanels({ parked, pendingCover = false, calibrate }: { parked: boolean; pendingCover?: boolean; calibrate: boolean }) {
  const [panels, setPanels] = useState<Panels>({ menu: false, pad: null, calib: calibrate, free: false, choosingTune: false, tool: null });
  const change = useCallback((next: Partial<Panels>) => setPanels((now) => ({ ...now, ...next })), []);
  const actions = useMemo(() => ({
    openMenu: () => change({ menu: true, pad: null }),
    closeMenu: () => change({ menu: false }),
    openPad: () => change({ pad: 0 }),
    turnPad: (page: number) => change({ pad: page }),
    closePad: () => change({ pad: null }),
    openCalib: () => change({ calib: true, menu: false, pad: null }),
    /** The app asks by itself, for an input it has not heard: whatever is open is still there afterwards. */
    askCalib: () => change({ calib: true }),
    closeCalib: () => change({ calib: false }),
    openFree: () => change({ free: true, menu: false, pad: null }),
    closeFree: () => change({ free: false }),
    openChooser: () => change({ choosingTune: true, menu: false, pad: null }),
    closeChooser: () => change({ choosingTune: false }),
    openTool: (tool: RoomTool) => change({ tool, menu: false, pad: null }),
    closeTool: () => change({ tool: null }),
  }), [change]);
  const { menu, pad, calib, free, choosingTune, tool } = panels;
  const covered = menu || pad !== null || calib || free || choosingTune || tool !== null || parked || pendingCover;
  const [holding, setHolding] = useState(false);
  return {
    ...panels,
    ...actions,
    /** Something has the whole screen or the keyboard, so the screens between exercises must not listen. */
    busy: menu || calib || choosingTune || tool !== null,
    covered,
    /** The session must not hear or play. It outlasts `covered` until the pause is off as well, so the session never sees one without the other. */
    suspended: covered || holding,
    setHolding,
  };
}

/** Pauses a session that gets covered, and carries on with it afterwards; one the player paused stays paused. */
export function useHeldSession(session: SessionApi, { covered, setHolding }: Pick<RoomPanels, "covered" | "setHolding">): void {
  const latest = useRef(session);
  latest.current = session;
  const held = useRef(false);
  useLayoutEffect(() => {
    const { running, finished, paused, togglePause } = latest.current;
    const live = running && !finished;
    if (covered) {
      if (!live || paused) return;
      held.current = true;
      setHolding(true);
      togglePause();
    } else if (held.current) {
      held.current = false;
      setHolding(false);
      if (live && paused) togglePause();
    }
  }, [covered, setHolding]);
}
