// The practice room and the app around it: what the room tells the shell, and what the shell may ask of it.

import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from "react";
import type { RoomTool } from "./shared";
import type { RoomPanels } from "./useRoomPanels";

export type RoomSurface = "practice" | "free" | RoomTool;

export interface RoomRequest {
  serial: number;
  kind: "practice" | "free" | "settings" | RoomTool;
  tuneId?: string | null;
}

export interface RoomHandle {
  /** End the session (recording what was played) and wait for practice saves. */
  leave(): Promise<void>;
}

export interface ShellLinkProps {
  /** Behind another tab: no input reaches the room, the session holds still, the pool rests. */
  parked?: boolean;
  /** Lets the host finish and save the session before it replaces the room's music. */
  handle?: MutableRefObject<RoomHandle | null>;
  /** Whether a session is under way, for the Play tab's live mark while parked. */
  onLive?(live: boolean): void;
  /** Which surface inside the room is visible, so the shell's topbar and water stay in sync. */
  onSurface?(surface: RoomSurface): void;
  /** The shell asks the room for its own instruments or free play (a new serial each time), so they never compete with it. */
  request?: RoomRequest;
  /** The last request carried out, kept outside the tune-keyed room so a tune change does not repeat it. */
  served?: MutableRefObject<number>;
}

interface ShellLinkOptions extends ShellLinkProps {
  live: boolean;
  panels: RoomPanels;
  leave: RoomHandle["leave"];
}

export function useShellLink({ parked = false, handle, onLive, onSurface, request, served: servedBefore, live, panels, leave }: ShellLinkOptions): void {
  const latest = useRef({ panels, leave });
  latest.current = { panels, leave };

  useEffect(() => { onLive?.(live); }, [live, onLive]);
  useEffect(() => () => onLive?.(false), [onLive]);
  const surface: RoomSurface = panels.tool ?? (panels.free ? "free" : "practice");
  useEffect(() => { onSurface?.(surface); }, [surface, onSurface]);

  // behind another tab the room's own instruments close: they make sound
  const { closeTool, closeFree } = panels;
  useEffect(() => {
    if (!parked) return;
    closeTool();
    closeFree();
  }, [parked, closeTool, closeFree]);

  // Carried out once the room is in view, and before anything else happens in it: back from another tab for the
  // tuner, the session it held must not start up in between.
  const ownServed = useRef(0);
  const served = servedBefore ?? ownServed;
  useLayoutEffect(() => {
    if (!request || parked || served.current === request.serial) return;
    served.current = request.serial;
    carryOut(request.kind, latest.current.panels);
  }, [request, parked, served]);

  useEffect(() => {
    if (!handle) return;
    handle.current = { leave: () => latest.current.leave() };
    return () => { handle.current = null; };
  }, [handle]);
}

function carryOut(kind: RoomRequest["kind"], panels: RoomPanels): void {
  if (kind === "settings") {
    panels.closeTool();
    panels.openMenu();
  } else if (kind === "practice") {
    panels.closeTool();
    panels.closeFree();
  } else if (kind === "free") {
    panels.closeTool();
    if (!panels.free) panels.openFree();
  } else {
    panels.closeFree();
    if (!panels.calib && !panels.choosingTune) panels.openTool(kind);
  }
}
