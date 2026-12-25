// Tempo, meter, length, drums, and what a new take starts with.

import { IDLE_BEAT } from "../../song/pulse";
import { clampToolBpm } from "../../tools/timing";
import { clampLoopBars, saveDefaultTighten, saveGrooveGain, saveLooperOffsetTrim, type BarChoice, type GrooveStyle } from "../presets";
import { scheduleAutoSave } from "./autosave";
import type { LooperCore } from "./core";
import { getActivePart, hasAnyRecordedLayers, syncPublicLayers } from "./stage";

export function setBpm(core: LooperCore, next: number): void {
  const { setBpmState } = core.set;
  if (hasAnyRecordedLayers(core)) return;
  const clamped = clampToolBpm(next);
  setBpmState(clamped);
  if (core.drumsPlaying && core.engine.isJamOnly()) {
    core.engine.updateJamTempo(clamped, core.settings.beatsPerBar);
  }
}

export function setBeatsPerBar(core: LooperCore, next: number): void {
  const { setBeatsPerBarState } = core.set;
  if (hasAnyRecordedLayers(core)) return;
  const clamped = Math.max(2, Math.min(7, Math.round(next)));
  setBeatsPerBarState(clamped);
  if (core.drumsPlaying && core.engine.isJamOnly()) {
    core.engine.updateJamTempo(core.settings.bpm, clamped);
  }
}

export function setBarChoice(core: LooperCore, next: BarChoice): void {
  const { setBarChoiceState, setActiveBars } = core.set;
  if (core.layers.length > 0) return;
  if (next === "free") {
    setBarChoiceState("free");
  } else {
    const clamped = clampLoopBars(next);
    setBarChoiceState(clamped);
    setActiveBars(clamped);
    getActivePart(core).bars = clamped;
    syncPublicLayers(core);
  }
}

export function setGroove(core: LooperCore, next: GrooveStyle): void {
  const { setGrooveState, setGrooveMuted, setDrumsPlaying, setBeat } = core.set;
  setGrooveState(next);
  if (next !== "off") {
    setGrooveMuted(false);
  } else if (core.drumsPlaying && core.now.phase === "empty") {
    core.engine.stopTransport();
    core.drumsPlaying = false;
    setDrumsPlaying(false);
    setBeat(IDLE_BEAT);
  }
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

export function setGrooveGain(core: LooperCore, next: number): void {
  const { setGrooveGainState } = core.set;
  const clamped = Math.max(0, Math.min(1, next));
  setGrooveGainState(clamped);
  saveGrooveGain(clamped);
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

/** Independent drum groove toggle: starts/stops free Drum Jam when empty, or mutes/unmutes drums over a loop! */
export function toggleDrums(core: LooperCore): void {
  const { setDrumsPlaying, setBeat, setStatusNote, setGrooveState, setGrooveMuted } = core.set;
  const engine = core.engine;
  if (core.now.phase === "calibrating") return;

  if (core.now.phase === "empty") {
    if (core.drumsPlaying) {
      engine.stopTransport();
      core.drumsPlaying = false;
      setDrumsPlaying(false);
      setBeat(IDLE_BEAT);
      setStatusNote("Drums stopped.");
    } else {
      const s = core.settings;
      const style: GrooveStyle = s.groove === "off" ? "drums" : s.groove;
      if (s.groove === "off") setGrooveState("drums");
      setGrooveMuted(false);
      void engine.init().then(() => {
        if (core.now.phase !== "empty") return;
        engine.startGrooveJam({
          bpm: core.settings.bpm,
          beatsPerBar: core.settings.beatsPerBar,
          style,
          gain: core.settings.grooveGain,
        });
        core.drumsPlaying = true;
        setDrumsPlaying(true);
        setStatusNote("Drums rolling — jam freely, press Space to punch in on Beat 1.");
      });
    }
    return;
  }

  // While a loop is active or stopped: toggle groove mute (auto-switching off -> drums if needed)
  if (core.settings.groove === "off") {
    setGrooveState("drums");
    setGrooveMuted(false);
  } else {
    setGrooveMuted((m) => !m);
  }
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

export function toggleGrooveMute(core: LooperCore): void {
  const { setGrooveMuted } = core.set;
  setGrooveMuted((m) => !m);
  if (hasAnyRecordedLayers(core)) scheduleAutoSave(core);
}

export function toggleAutoFadeClick(core: LooperCore): void {
  const { setAutoFadeClick } = core.set;
  setAutoFadeClick((v) => !v);
}

export function toggleAutoAlign(core: LooperCore): void {
  const { setAutoAlign } = core.set;
  setAutoAlign((v) => !v);
}

export function setDefaultTighten(core: LooperCore, percent: number): void {
  const { setDefaultTightenState } = core.set;
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  setDefaultTightenState(clamped);
  saveDefaultTighten(clamped);
}

export function setOffsetTrimMs(core: LooperCore, ms: number): void {
  const { setOffsetTrimState } = core.set;
  const clamped = Math.max(-180, Math.min(260, Math.round(ms)));
  setOffsetTrimState(clamped);
  saveLooperOffsetTrim(clamped);
}
