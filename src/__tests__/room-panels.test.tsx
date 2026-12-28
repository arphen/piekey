// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHeldSession, useRoomPanels, type RoomPanels } from "../components/coach/useRoomPanels";
import { useShellLink, type RoomRequest } from "../components/coach/useShellLink";
import type { SessionApi } from "../song/useSession";

describe("what lies over an exercise holds it still", () => {
  let root: Root;
  let panels: RoomPanels;
  let seen: { suspended: boolean; paused: boolean }[];
  let session: { running: boolean; finished: boolean; paused: boolean; togglePause: () => void };

  function Room({ parked, request }: { parked: boolean; request?: RoomRequest }) {
    const served = useRef(0);
    const pendingCover = Boolean(request && !parked && served.current !== request.serial && request.kind !== "practice");
    panels = useRoomPanels({ parked, pendingCover, calibrate: false });
    useHeldSession(session as unknown as SessionApi, panels);
    useShellLink({ parked, request, served, live: true, panels, leave: async () => undefined });
    seen.push({ suspended: panels.suspended, paused: session.paused });
    return null;
  }
  const render = (parked = false, request?: RoomRequest) => act(async () => root.render(<Room parked={parked} request={request} />));

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    session = { running: true, finished: false, paused: false, togglePause: vi.fn(() => { session.paused = !session.paused; }) };
    seen = [];
    root = createRoot(document.createElement("div"));
    await render();
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });

  it("stays held from one panel to the next and goes on when the last one closes", async () => {
    await act(async () => panels.openPad());
    await act(async () => panels.openMenu());
    await act(async () => panels.openCalib());
    await act(async () => panels.openFree());
    await act(async () => panels.openTool("tuner"));
    await act(async () => panels.closeCalib());
    await act(async () => panels.closeTool());
    expect(session.paused).toBe(true); // free play is still open
    await act(async () => panels.closeFree());
    expect(session.paused).toBe(false);
    expect(session.togglePause).toHaveBeenCalledTimes(2);
  });

  it("lets the session hear again only once the pause is off as well: a guitar lost meanwhile is noticed at that moment", async () => {
    await act(async () => panels.openTool("tuner"));
    seen = [];
    await act(async () => panels.closeTool());
    expect(seen[seen.length - 1]).toEqual({ suspended: false, paused: false });
    expect(seen.filter((state) => state.paused && !state.suspended)).toEqual([]);
  });

  it("asks for calibration over settings that are open, and gives them back", async () => {
    await act(async () => panels.openMenu());
    await act(async () => panels.askCalib());
    await act(async () => panels.closeCalib());
    expect(panels.menu).toBe(true);
    expect(session.paused).toBe(true);
  });

  it("keeps a session the player paused paused", async () => {
    session.paused = true;
    await act(async () => panels.openMenu());
    await act(async () => panels.closeMenu());
    await render(true);
    await render(false);
    expect(session.paused).toBe(true);
    expect(session.togglePause).not.toHaveBeenCalled();
  });

  it("holds through a visit to another tab with settings left open", async () => {
    await act(async () => panels.openMenu());
    await render(true);
    await render(false);
    expect(session.paused).toBe(true);
    await act(async () => panels.closeMenu());
    expect(session.paused).toBe(false);
  });

  it("does not pause again what was started from the panel itself", async () => {
    await act(async () => panels.openPad());
    await act(async () => { session.paused = false; panels.closePad(); }); // "Hear again"
    expect(session.paused).toBe(false);
    expect(session.togglePause).toHaveBeenCalledTimes(1);
  });

  it("keeps a parked session paused without waking it when returning straight to a shell tool", async () => {
    await render(true);
    expect(session.paused).toBe(true);
    expect(session.togglePause).toHaveBeenCalledTimes(1);

    await render(false, { serial: 1, kind: "tuner" });
    expect(panels.tool).toBe("tuner");
    expect(session.paused).toBe(true);
    expect(session.togglePause).toHaveBeenCalledTimes(1); // never transiently unpaused
  });

  it("keeps free play open when a shell tool request is blocked by calibration", async () => {
    await act(async () => { panels.openFree(); panels.askCalib(); });
    await render(false, { serial: 2, kind: "tuner" });
    expect(panels.free).toBe(true);
    expect(panels.tool).toBeNull();
  });
});
