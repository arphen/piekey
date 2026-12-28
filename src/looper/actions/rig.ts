// What the player hears of themselves: the monitor, the pedals and the voice effects.

import { defaultPedalboardState, mergeMonitorPatch, mergePedalboardPatch, PEDALBOARD_PRESETS, saveMonitorSettings, savePedalboardState, savePrintPedals, type MonitorMeters, type MonitorMode, type MonitorSettingsPatch, type PedalboardPatch } from "../pedalboard";
import { saveInputChannelMode, saveMicPlacementMode, saveSwitchSensitivity, saveSwitchTriggerMode, type InputChannelMode, type MicPlacementMode, type SwitchTriggerMode } from "../presets";
import type { SwitchSensitivity } from "../switchDetector";
import { defaultVocalBoardState, mergeVocalBoardPatch, saveVocalBoardState, VOCAL_BOARD_PRESETS, type VocalBoardPatch } from "../vocalboard";
import type { LooperCore } from "./core";

export function updateMonitor(core: LooperCore, patch: MonitorSettingsPatch): void {
  const { input } = core.now;
  const { setMicMonitorConfirmed, setMonitorSettingsState } = core.set;
  // Any explicit user choice to enable monitoring confirms intent even before input devices populate.
  if (patch.mode && patch.mode !== "off") {
    setMicMonitorConfirmed(true);
    core.rig.wake();
    if (input.status !== "listening" || input.paused) {
      void input.start();
    }
  }
  setMonitorSettingsState((prev) => {
    const next = mergeMonitorPatch(prev, patch);
    saveMonitorSettings(next);
    return next;
  });
}

export function setMonitorMode(core: LooperCore, next: MonitorMode): void {
  updateMonitor(core, { mode: next });
}

export function wakeMonitor(core: LooperCore): void {
  const { input } = core.now;
  const { setMicMonitorConfirmed } = core.set;
  setMicMonitorConfirmed(true);
  core.rig.wake();
  if (input.status !== "listening" || input.paused) {
    void input.start();
  }
}

export function toggleMonitor(core: LooperCore): void {
  const { effectiveMonitorMode } = core.now;
  setMonitorMode(core, effectiveMonitorMode === "off" ? "live" : effectiveMonitorMode === "live" ? "rec" : "off");
}

export function setMonitorOutputId(core: LooperCore, id: string): void {
  const { setMonitorOutputIdState } = core.set;
  setMonitorOutputIdState(id);
}

export function updatePedalboard(core: LooperCore, patch: PedalboardPatch): void {
  const { setPedalboardState } = core.set;
  setPedalboardState((prev) => {
    const next = mergePedalboardPatch(prev, patch);
    savePedalboardState(next);
    return next;
  });
}

export function applyPedalPreset(core: LooperCore, presetId: string): void {
  const { setPedalboardState } = core.set;
  const preset = PEDALBOARD_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  const next = mergePedalboardPatch(defaultPedalboardState(), preset.state);
  setPedalboardState(next);
  savePedalboardState(next);
}

export function resetPedalboard(core: LooperCore): void {
  const { setPedalboardState } = core.set;
  const next = defaultPedalboardState();
  setPedalboardState(next);
  savePedalboardState(next);
}

export function updateVocalboard(core: LooperCore, patch: VocalBoardPatch): void {
  const { setVocalboardState } = core.set;
  setVocalboardState((prev) => {
    const next = mergeVocalBoardPatch(prev, patch);
    saveVocalBoardState(next);
    return next;
  });
}

export function applyVocalPreset(core: LooperCore, presetId: string): void {
  const { setVocalboardState } = core.set;
  const preset = VOCAL_BOARD_PRESETS.find((p) => p.id === presetId);
  if (!preset) return;
  const next = mergeVocalBoardPatch(defaultVocalBoardState(), preset.state);
  setVocalboardState(next);
  saveVocalBoardState(next);
}

export function resetVocalboard(core: LooperCore): void {
  const { setVocalboardState } = core.set;
  const next = defaultVocalBoardState();
  setVocalboardState(next);
  saveVocalBoardState(next);
}

export function togglePrintPedals(core: LooperCore): void {
  const { setPrintPedalsState } = core.set;
  setPrintPedalsState((prev) => {
    const next = !prev;
    savePrintPedals(next);
    return next;
  });
}

export function toggleSwitchTrigger(core: LooperCore): void {
  const { switchInputKind } = core.now;
  const { setSwitchTriggerModeState } = core.set;
  setSwitchTriggerModeState((prev) => {
    let next: SwitchTriggerMode;
    if (switchInputKind === "interface") {
      next = prev === "off" ? "auto" : "off";
    } else {
      // On a built-in/room mic: cycle auto (paused) -> on (forced) -> off (disabled) -> auto
      next = prev === "on" ? "auto" : "on";
    }
    saveSwitchTriggerMode(next);
    return next;
  });
}

export function setSwitchSensitivity(core: LooperCore, next: SwitchSensitivity): void {
  const { setSwitchSensitivityState } = core.set;
  setSwitchSensitivityState(next);
  saveSwitchSensitivity(next);
}

export function setInputChannel(core: LooperCore, next: InputChannelMode): void {
  const { setInputChannelState } = core.set;
  setInputChannelState(next);
  saveInputChannelMode(next);
}

export function setMicPlacementMode(core: LooperCore, next: MicPlacementMode): void {
  const { setMicPlacementModeState } = core.set;
  setMicPlacementModeState(next);
  saveMicPlacementMode(next);
}

export function getInputLevel(core: LooperCore): number {
  const { input } = core.now;
  return core.engine?.getLiveInputLevel() ?? input.level.current;
}

export function getMonitorMeters(core: LooperCore): MonitorMeters {
  const { activeLiveRig } = core.now;
  return core.rig?.getMeters() ?? {
        input: 0,
        output: 0,
        clipping: false,
        latencyMs: 0,
        state: "off",
        activeRig: activeLiveRig,
      };
}

// Drive ultra-low-latency live headphone monitor (Guitar FX & Vocal FX) on dedicated interactive AudioContext.
export function applyRig(core: LooperCore) {
  const { phase, active, inputReady, effectiveMonitorMode, input, pedalboard, vocalboard, effectiveMonitorSettings, bpm, inputChannel, monitorOutputId } = core.now;
  const rig = core.rig;
  const isRecPhase =
    phase === "armed-strum" ||
    phase === "count-in" ||
    phase === "recording" ||
    phase === "armed-overdub" ||
    phase === "overdubbing";
  const rigActive = active && inputReady && effectiveMonitorMode !== "off";
  const rigMuted = effectiveMonitorMode === "rec" ? !isRecPhase : false;
  const stream = rigActive ? (input.stream?.() ?? null) : null;
  // Keep Tone's slow playback monitor disabled so LiveGuitarRig is the sole low-latency monitor.
  core.engine.setMonitor(false);
  rig.configure({
    stream,
    active: rigActive,
    muted: rigMuted,
    state: pedalboard,
    vocalState: vocalboard,
    monitor: effectiveMonitorSettings,
    bpm,
    channelMode: inputChannel,
    outputId: monitorOutputId,
  });
}
