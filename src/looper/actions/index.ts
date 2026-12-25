// The looper's buttons: the functions of this folder that the room calls, tied to its core.
import * as arranging from "./arranging";
import * as exporting from "./exporting";
import * as readouts from "./readouts";
import * as recording from "./recording";
import * as rig from "./rig";
import * as sessions from "./sessions";
import * as songParts from "./songParts";
import * as syncCheck from "./syncCheck";
import * as tempo from "./tempo";
import * as tracks from "./tracks";
import type { LooperCore } from "./core";

const ACTIONS = {
  setArrangementMode: arranging.setArrangementMode,
  autoBuildArrangement: arranging.autoBuildArrangement,
  addBlock: arranging.addBlock,
  updateBlock: arranging.updateBlock,
  toggleBlockLayer: arranging.toggleBlockLayer,
  duplicateBlock: arranging.duplicateBlock,
  moveBlock: arranging.moveBlock,
  removeBlock: arranging.removeBlock,
  toggleSoloBlock: arranging.toggleSoloBlock,
  exportWav: exporting.exportWav,
  getPhase: readouts.getPhase,
  getTakeProgress: readouts.getTakeProgress,
  endTakeAtBar: recording.endTakeAtBar,
  pedalPress: recording.pedalPress,
  togglePlayStop: recording.togglePlayStop,
  getInputLevel: rig.getInputLevel,
  getMonitorMeters: rig.getMonitorMeters,
  toggleMonitor: rig.toggleMonitor,
  setMonitorMode: rig.setMonitorMode,
  updateMonitor: rig.updateMonitor,
  wakeMonitor: rig.wakeMonitor,
  setMonitorOutputId: rig.setMonitorOutputId,
  updatePedalboard: rig.updatePedalboard,
  applyPedalPreset: rig.applyPedalPreset,
  resetPedalboard: rig.resetPedalboard,
  updateVocalboard: rig.updateVocalboard,
  applyVocalPreset: rig.applyVocalPreset,
  resetVocalboard: rig.resetVocalboard,
  togglePrintPedals: rig.togglePrintPedals,
  toggleSwitchTrigger: rig.toggleSwitchTrigger,
  setSwitchSensitivity: rig.setSwitchSensitivity,
  setInputChannel: rig.setInputChannel,
  clearAll: sessions.clearAll,
  renameCurrentSession: sessions.renameCurrentSession,
  saveCurrentSessionNow: sessions.saveCurrentSessionNow,
  saveSessionCopy: sessions.saveSessionCopy,
  newSession: sessions.newSession,
  loadSavedSession: sessions.loadSavedSession,
  renameSavedSession: sessions.renameSavedSession,
  toggleStarSavedSession: sessions.toggleStarSavedSession,
  duplicateSavedSession: sessions.duplicateSavedSession,
  deleteSavedSession: sessions.deleteSavedSession,
  doubleLoopLength: songParts.doubleLoopLength,
  shrinkLoopLength: songParts.shrinkLoopLength,
  selectPart: songParts.selectPart,
  startNewPart: songParts.startNewPart,
  updatePart: songParts.updatePart,
  removePart: songParts.removePart,
  setPartPlayMode: songParts.setPartPlayMode,
  startCalibration: syncCheck.startCalibration,
  cancelCalibration: syncCheck.cancelCalibration,
  setBpm: tempo.setBpm,
  setBeatsPerBar: tempo.setBeatsPerBar,
  setBarChoice: tempo.setBarChoice,
  setGroove: tempo.setGroove,
  setGrooveGain: tempo.setGrooveGain,
  toggleDrums: tempo.toggleDrums,
  toggleGrooveMute: tempo.toggleGrooveMute,
  toggleAutoFadeClick: tempo.toggleAutoFadeClick,
  toggleAutoAlign: tempo.toggleAutoAlign,
  setDefaultTighten: tempo.setDefaultTighten,
  setOffsetTrimMs: tempo.setOffsetTrimMs,
  undoLayer: tracks.undoLayer,
  restoreRemoved: tracks.restoreRemoved,
  updateLayer: tracks.updateLayer,
  autoAlignLayer: tracks.autoAlignLayer,
  toggleSolo: tracks.toggleSolo,
  removeLayer: tracks.removeLayer,
};

type Bound<T> = { [K in keyof T]: T[K] extends (core: LooperCore, ...args: infer A) => infer R ? (...args: A) => R : never };

/** The same functions for as long as the room is open. */
export function bindLooperActions(core: LooperCore): Bound<typeof ACTIONS> {
  return Object.fromEntries(Object.entries(ACTIONS).map(([name, action]) => [name, (...args: unknown[]) => (action as (...all: unknown[]) => unknown)(core, ...args)])) as Bound<typeof ACTIONS>;
}
