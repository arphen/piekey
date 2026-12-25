// The guitar's own menu: four pages of six rows, one row for each string.

import type { OutputsApi } from "../../audio/output";
import type { ScoreZoom } from "../../song/scoreZoom";
import type { SessionApi } from "../../song/useSession";
import type { PadRow } from "../GuitarPad";
import { flows, type RoomTool } from "./shared";
import type { RoomPanels } from "./useRoomPanels";
import type { Shapes } from "./useShapes";

interface PadItem extends PadRow {
  run(): void;
  /** Leaves the menu up, for what is changed more than once. */
  stays?: boolean;
}

export interface PadPage {
  title: string;
  rows: PadItem[];
}

interface PadContext {
  session: SessionApi;
  panels: RoomPanels;
  shapes: Shapes;
  outputs: OutputsApi;
  zoom: ScoreZoom;
  cycleLoopMode(): void;
  barAlone(): void;
  openTool(tool: RoomTool): void;
  chooseTune?: () => void;
}

const EXERCISE = 0;
const SESSION = 1;
const SOUND = 2;
const TUNE = 3;

export function padPage(page: number, context: PadContext): PadPage {
  return [exercisePage, sessionPage, soundPage, tunePage][page](context);
}

/** What a row does, and whether the menu closes with it. */
export function firePad(item: PadItem | undefined, panels: RoomPanels): void {
  if (!item) return;
  if (!item.stays) panels.closePad();
  item.run();
}

const turn = (panels: RoomPanels, label: string, page: number): PadItem => ({ label, run: () => panels.turnPad(page), stays: true });
const back = (): PadItem => ({ label: "Return to playing", run: () => undefined });

function exercisePage({ session, panels }: PadContext): PadPage {
  const recall = session.memoryStage && !session.spot;
  return {
    title: `${session.card?.title ?? ""} · ♩ ${session.bpm}`,
    rows: [
      back(),
      { label: "Restart exercise", run: session.again },
      recall
        ? { label: session.memoryStage === "page" ? "Use landmarks" : "Reveal page", run: session.toggleMemoryPage }
        : { label: "Hear again", run: session.hear },
      { label: "Slower", value: "−4 bpm", run: () => session.tempo(-4), stays: true },
      { label: "Faster", value: "+4 bpm", run: () => session.tempo(4), stays: true },
      turn(panels, "Session controls", SESSION),
    ],
  };
}

function sessionPage({ session, panels, shapes, cycleLoopMode, barAlone }: PadContext): PadPage {
  return {
    title: "Session",
    rows: [
      turn(panels, "Exercise controls", EXERCISE),
      { label: session.selfGuided ? "Done practising" : "Next exercise", run: session.next },
      { label: "Click", value: session.click ? "on" : "off", run: () => session.setClick((c) => !c), stays: true },
      { label: "Loop", value: session.loopMode, run: cycleLoopMode, stays: true },
      !session.spot && shapes.shapes.length > 1
        ? { label: "Shape", value: shapes.label, run: shapes.cycle, stays: true }
        : { label: session.spot ? "Return to the piece" : "Practise this bar", run: barAlone },
      turn(panels, "Sound & setup", SOUND),
    ],
  };
}

function soundPage({ session, panels, outputs }: PadContext): PadPage {
  return {
    title: "Sound & setup",
    rows: [
      turn(panels, "Tune & session", TUNE),
      { label: "Sound output", value: outputs.supported ? outputs.label : "system output", run: outputs.cycle, stays: true },
      { label: "Free play", run: panels.openFree },
      { label: "Settings", run: panels.openMenu },
      { label: "Calibrate guitar", run: panels.openCalib },
      { label: session.ending ? "Finishing after this pass" : "Finish after this pass", run: session.finishAfterPass },
    ],
  };
}

function tunePage({ session, panels, zoom, openTool, chooseTune }: PadContext): PadPage {
  const { card } = session;
  return {
    title: "Tune & session",
    rows: [
      turn(panels, "Sound & setup", SOUND),
      { label: chooseTune ? "Choose tune" : "", run: () => chooseTune?.(), stays: !chooseTune },
      session.pos > 0 ? { label: "Previous exercise", run: () => session.prev?.() } : turn(panels, "Session controls", SESSION),
      { label: "Tuner", run: () => openTool("tuner") },
      { label: "Metronome", run: () => openTool("metronome") },
      card && flows(card)
        ? { label: "Score", value: zoom.name, run: zoom.cycle, stays: true }
        : !session.spot && card && !card.once ? { label: "Accept & exclude", run: () => session.accept?.() } : back(),
    ],
  };
}
