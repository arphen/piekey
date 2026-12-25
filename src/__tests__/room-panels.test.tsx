// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useHeldSession, useRoomPanels, type RoomPanels } from "../components/coach/useRoomPanels";
import type { SessionApi } from "../song/useSession";

describe("what lies over an exercise holds it still", () => {
  let root: Root;
  let panels: RoomPanels;
  let session: { running: boolean; finished: boolean; paused: boolean; togglePause: () => void };

  function Room({ parked }: { parked: boolean }) {
    panels = useRoomPanels({ parked, calibrate: false });
    useHeldSession(session as unknown as SessionApi, panels.covered);
    return null;
  }
  const render = (parked = false) => act(async () => root.render(<Room parked={parked} />));

  beforeEach(async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    session = { running: true, finished: false, paused: false, togglePause: vi.fn(() => { session.paused = !session.paused; }) };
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
});
