// What the looper room sees of the looper (useLooper.ts): its state and everything it can be asked to do.

import { type LayerTone, type LayerFx, type BarChoice, type StartMode, type GrooveStyle, type SwitchTriggerMode, type InputChannelMode, type MicPlacementMode } from "./presets";
import { type AutotuneSettings } from "./autotune";
import { type WaveformBucket, type TightenMarker } from "./dsp";
import { type MonitorMode, type MonitorSettings, type MonitorRuntimeState, type PedalboardState, type MonitorMeters, type MonitorSettingsPatch, type PedalboardPatch } from "./pedalboard";
import { type VocalBoardState, type VocalBoardPatch } from "./vocalboard";
import { type SwitchInputKind, type SwitchSensitivity } from "./switchDetector";
import { type SongPartSummary, type PartPlayMode } from "./parts";
import { type ArrangementBlock } from "./arrangement";
import { type BeatSignal } from "../song/pulse";
import { type LoopSessionSummary } from "./library";
import { type LoopPosition } from "./loopClock";

export type LooperPhase =
  | "empty"
  | "armed-strum"
  | "count-in"
  | "recording"
  | "playing"
  | "armed-overdub"
  | "overdubbing"
  | "stopped"
  | "calibrating";

export interface LooperLayer {
  id: string;
  name: string;
  tone: LayerTone;
  fx: LayerFx;
  autotune: AutotuneSettings;
  volume: number;
  pan: number;
  muted: boolean;
  pocketShiftMs: number;
  autoPocketMs: number;
  tighten: number; // 0..100
  peaks: WaveformBucket[];
  markers: TightenMarker[];
  alignedCount: number;
  medianErrorBeforeMs: number | null;
  medianErrorAfterMs: number | null;
  tailWrapped: boolean;
  /** Original bar length at which this layer was recorded (retained even when tiled across a longer loop). */
  nativeBars: number;
}

export type SessionSaveState = "idle" | "saving" | "saved" | "error";

export interface CalibrationStatus {
  running: boolean;
  beatsPlayed: number;
  totalBeats: number;
  heardCount: number;
  message: string;
}

export interface PendingCutState {
  endTimeS: number;
  endFrame: number;
  targetBars: number;
}

export interface TakeProgress {
  bar: number; // 1-based bar within current take
  beat: number; // 1-based beat within current bar
  cycle: number; // 1-based cycle (useful for multi-cycle overdubs)
  dynamic: boolean;
}

export interface LooperLayerPatch {
  name?: string;
  volume?: number;
  pan?: number;
  tone?: LayerTone;
  fx?: Partial<LayerFx>;
  autotune?: Partial<AutotuneSettings>;
  muted?: boolean;
  pocketShiftMs?: number;
  tighten?: number;
}

export interface LooperApi {
  phase: LooperPhase;
  bpm: number;
  beatsPerBar: number;
  barChoice: BarChoice;
  activeBars: number;
  totalBeats: number;
  startMode: StartMode;
  groove: GrooveStyle;
  grooveMuted: boolean;
  grooveGain: number;
  drumsPlaying: boolean;
  autoFadeClick: boolean;
  autoAlign: boolean;
  defaultTighten: number;
  monitor: boolean;
  monitorMode: MonitorMode;
  monitorSettings: MonitorSettings;
  monitorRuntimeState: MonitorRuntimeState;
  monitorPausedForMic: boolean;
  activeLiveRig: "guitar" | "vocal";
  pedalboard: PedalboardState;
  vocalboard: VocalBoardState;
  printPedals: boolean;
  roundTripMs: number;
  offsetTrimMs: number;
  latencyCalibrated: boolean;
  /** True when the active input is a wireless / Continuity iPhone / Bluetooth microphone. */
  wirelessInput: boolean;
  /** Mic placement conditioning mode (`auto` enables on-guitar EQ/de-thump for wireless/phone mics). */
  micPlacementMode: MicPlacementMode;
  /** Effective state of flat-on-guitar acoustic conditioning & screen-tap thump suppression. */
  onGuitarActive: boolean;
  // Pickup-switch trigger & input channel state
  switchTrigger: boolean; // effective active state (auto-paused on laptop/room mics)
  switchTriggerMode: SwitchTriggerMode;
  switchInputKind: SwitchInputKind;
  switchSensitivity: SwitchSensitivity;
  inputChannel: InputChannelMode;
  switchFlashSerial: number;
  pendingCut: PendingCutState | null;
  // Tracks, Multi-Section Song Parts & Song Arrangement state
  layers: LooperLayer[];
  soloId: string | null;
  parts: SongPartSummary[];
  activePartId: string;
  queuedPartId: string | null;
  queuedRecordNew: boolean;
  partPlayMode: PartPlayMode;
  chainRepeatIndex: number;
  hasAnyLayers: boolean;
  arrangementMode: boolean;
  blocks: ArrangementBlock[];
  soloBlockId: string | null;
  canUndo: boolean;
  /** Name of the track or part that `restoreRemoved` would bring back, or null. */
  restorableName: string | null;
  baseLoopBars: number;
  canShrinkBars: boolean;
  statusNote: string;
  error: string;
  beat: BeatSignal;
  calibration: CalibrationStatus | null;
  // Local Loop Library state & management
  librarySessions: LoopSessionSummary[];
  activeSessionId: string | null;
  sessionName: string;
  sessionStarred: boolean;
  sessionSaveState: SessionSaveState;
  getPhase(): LoopPosition;
  getTakeProgress(): TakeProgress | null;
  getInputLevel(): number;
  getMonitorMeters(): MonitorMeters;
  setBpm(next: number): void;
  setBeatsPerBar(next: number): void;
  setBarChoice(next: BarChoice): void;
  setStartMode(next: StartMode): void;
  setGroove(next: GrooveStyle): void;
  setGrooveGain(next: number): void;
  toggleDrums(): void;
  toggleGrooveMute(): void;
  toggleAutoFadeClick(): void;
  toggleAutoAlign(): void;
  setDefaultTighten(percent: number): void;
  setOffsetTrimMs(ms: number): void;
  toggleMonitor(): void;
  setMonitorMode(mode: MonitorMode): void;
  updateMonitor(patch: MonitorSettingsPatch): void;
  wakeMonitor(): void;
  setMonitorOutputId(id: string): void;
  updatePedalboard(patch: PedalboardPatch): void;
  applyPedalPreset(presetId: string): void;
  resetPedalboard(): void;
  updateVocalboard(patch: VocalBoardPatch): void;
  applyVocalPreset(presetId: string): void;
  resetVocalboard(): void;
  togglePrintPedals(): void;
  toggleSwitchTrigger(): void;
  setSwitchSensitivity(next: SwitchSensitivity): void;
  setInputChannel(next: InputChannelMode): void;
  setMicPlacementMode(next: MicPlacementMode): void;
  endTakeAtBar(): void;
  pedalPress(): void;
  togglePlayStop(): void;
  retake(): void;
  undoLayer(): void;
  clearActivePart(): void;
  restoreRemoved(): void;
  clearAll(): void;
  doubleLoopLength(): void;
  shrinkLoopLength(): void;
  updateLayer(id: string, patch: LooperLayerPatch): void;
  autoAlignLayer(id: string): void;
  toggleSolo(id: string): void;
  removeLayer(id: string): void;
  // Song Parts controls (multi-section looping: Verse / Chorus / Bridge + Chain A->B)
  selectPart(partId: string): void;
  startNewPart(): void;
  updatePart(partId: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  removePart(partId: string): void;
  setPartPlayMode(mode: PartPlayMode): void;
  // Arrangement controls
  setArrangementMode(enabled: boolean): void;
  autoBuildArrangement(): void;
  addBlock(name?: string): void;
  updateBlock(id: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  toggleBlockLayer(blockId: string, layerId: string): void;
  duplicateBlock(blockId: string): void;
  moveBlock(blockId: string, delta: -1 | 1): void;
  removeBlock(blockId: string): void;
  toggleSoloBlock(blockId: string): void;
  exportWav(): void;
  startCalibration(): void;
  cancelCalibration(): void;
  // Loop Library management actions
  renameCurrentSession(name: string): void;
  saveCurrentSessionNow(): void;
  saveSessionCopy(): void;
  newSession(): void;
  loadSavedSession(sessionId: string): void;
  renameSavedSession(sessionId: string, name: string): void;
  toggleStarSavedSession(sessionId: string): void;
  duplicateSavedSession(sessionId: string): void;
  deleteSavedSession(sessionId: string): void;
}

