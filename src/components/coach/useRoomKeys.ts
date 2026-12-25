// The room from a keyboard or a page-turner pedal. All optional: Space pauses, the arrows skip and go again,
// −/+ change the tempo, S opens the settings, Escape leaves whatever is open.

import { useEffect, useRef } from "react";
import type { ScoreZoom } from "../../song/scoreZoom";
import type { SessionApi } from "../../song/useSession";
import { claimSpace, isSpaceKey } from "../keyboard";
import type { RoomPanels } from "./useRoomPanels";

interface RoomKeysOptions {
  session: SessionApi;
  panels: RoomPanels;
  parked: boolean;
  /** Instruments are open inside free play and take the keys themselves. */
  freeInstruments: boolean;
  /** Closes what is open inside free play; false when nothing was. */
  escapeFree(): boolean;
  inExercise: boolean;
  /** Set when the score can be moved closer or further away. */
  zoom: ScoreZoom | null;
  /** Begin, or go on with what was left open. */
  start(): void;
  carryOn(): void;
  close(): void;
  endCalib(): void;
  barAlone(): void;
  cycleScoreLabels(): void;
  toggleLabels(): void;
}

const isField = (el: HTMLElement | null) => Boolean(el && ["INPUT", "SELECT", "TEXTAREA"].includes(el.tagName));

export function useRoomKeys(options: RoomKeysOptions): void {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !handle(event, latest.current)) return;
      event.preventDefault();
      (document.activeElement as HTMLElement | null)?.blur?.();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/** True when the key did something here. */
function handle(event: KeyboardEvent, room: RoomKeysOptions): boolean {
  const { session, panels } = room;
  const { key } = event;
  if (room.parked || panels.choosingTune || panels.tool || room.freeInstruments) return false;
  if (panels.calib) return key === "Escape" && did(room.endCalib);
  if (panels.free) return key === "Escape" && did(() => {
    if (panels.menu) panels.closeMenu();
    else if (!room.escapeFree()) panels.closeFree();
  });
  // Space owns pause/resume (and Ready/Result/Summary carry-on) outside overlays and text fields,
  // even when a button, range slider, select or fretboard cell still holds focus.
  if (panels.pad === null && !panels.menu && isSpaceKey(event)) {
    if (claimSpace(event) && !goOn(room)) session.togglePause();
    return false; // claimed already
  }
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const target = event.target as HTMLElement | null;
  if (isField(target) || (target?.tagName === "BUTTON" && key === "Enter")) return false;

  if (key === "Escape") {
    if (panels.pad !== null) panels.closePad();
    else if (panels.menu) panels.closeMenu();
    else if (document.fullscreenElement) return false; // the browser leaves full screen
    else room.close();
    return true;
  }
  if (key === "m" && !panels.menu && room.inExercise) return did(panels.pad === null ? panels.openPad : panels.closePad);
  if (panels.pad !== null) return false;
  if (key === "s" || key === ",") return did(panels.menu ? panels.closeMenu : panels.openMenu);
  if (panels.menu) return false;
  if (key === "f") return did(panels.openFree);
  if (key === "Enter") return goOn(room);
  if (!room.inExercise) return false;
  const action = exerciseKey(key, room);
  if (action) action();
  return Boolean(action);
}

function did(action: () => void): true {
  action();
  return true;
}

/** From the lobby, a result or the summary to what comes next; false in the middle of an exercise. */
function goOn({ session, start, carryOn }: RoomKeysOptions): boolean {
  if (!session.running) return did(start);
  if (session.finished) return did(carryOn);
  return session.phase === "result" && did(session.next);
}

function exerciseKey(key: string, { session, zoom, barAlone, cycleScoreLabels, toggleLabels }: RoomKeysOptions): (() => void) | undefined {
  switch (key) {
    case "ArrowRight": case "PageDown": return session.skip;
    case "ArrowLeft": case "PageUp": return session.again;
    case "h": return session.hear;
    case "b": return barAlone;
    case "p": return () => session.prev?.();
    case "n": return session.next;
    case "-": case "_": return () => session.tempo(-4);
    case "+": case "=": return () => session.tempo(4);
    case "c": return () => session.setClick((c) => !c);
    case "g": return () => session.updateSettings({ guide: !session.settings.guide });
    case "l": return session.card?.view === "score" ? cycleScoreLabels : toggleLabels;
    case "z": return zoom ? () => zoom.step(1) : undefined;
    case "x": return zoom ? () => zoom.step(-1) : undefined;
  }
}
