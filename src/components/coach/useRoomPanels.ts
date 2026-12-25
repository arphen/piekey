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

export function useRoomPanels({ parked, calibrate }: { parked: boolean; calibrate: boolean }) {
  const [panels, setPanels] = useState<Panels>({ menu: false, pad: null, calib: calibrate, free: false, choosingTune: false, tool: null });
  const change = useCallback((next: Partial<Panels>) => setPanels((now) => ({ ...now, ...next })), []);
  const actions = useMemo(() => ({
    openMenu: () => change({ menu: true, pad: null }),
    closeMenu: () => change({ menu: false }),
    openPad: () => change({ pad: 0 }),
    turnPad: (page: number) => change({ pad: page }),
    closePad: () => change({ pad: null }),
    openCalib: () => change({ calib: true, menu: false, pad: null }),
    closeCalib: () => change({ calib: false }),
    openFree: () => change({ free: true, menu: false, pad: null }),
    closeFree: () => change({ free: false }),
    openChooser: () => change({ choosingTune: true, menu: false, pad: null }),
    closeChooser: () => change({ choosingTune: false }),
    openTool: (tool: RoomTool) => change({ tool, menu: false, pad: null }),
    closeTool: () => change({ tool: null }),
  }), [change]);
  const { menu, pad, calib, free, choosingTune, tool } = panels;
  return {
    ...panels,
    ...actions,
    /** Something has the whole screen or the keyboard, so the screens between exercises must not listen. */
    busy: menu || calib || choosingTune || tool !== null,
    covered: menu || pad !== null || calib || free || choosingTune || tool !== null || parked,
  };
}

/** Pauses a session that gets covered, and carries on with it afterwards; one the player paused stays paused. */
export function useHeldSession(session: SessionApi, covered: boolean): void {
  const latest = useRef(session);
  latest.current = session;
  const held = useRef(false);
  useLayoutEffect(() => {
    const { running, finished, paused, togglePause } = latest.current;
    const live = running && !finished;
    if (covered) {
      if (!live || paused) return;
      held.current = true;
      togglePause();
    } else if (held.current) {
      held.current = false;
      if (live && paused) togglePause();
    }
  }, [covered]);
}
