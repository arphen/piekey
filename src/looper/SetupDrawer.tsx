// Behind the gear: input, monitor, delay and what a new take starts with.

import { type Dispatch, type SetStateAction, useState } from "react";
import { type LooperApi } from "./looperApi";
import { MIN_LOOP_BARS, MAX_LOOP_BARS, clampLoopBars, type InputChannelMode, type MicPlacementMode } from "./presets";
import { Glyph } from "../components/Glyph";
import { Knob } from "./panel";
import { formatDb } from "./EffectsPanel";
import { formatPan } from "./TrackLane";
import { type MonitorMode, type RigTarget } from "./pedalboard";
import { type SwitchSensitivity } from "./switchDetector";
import { type OutputsApi } from "../audio/output";

const INPUT_CHANNEL_OPTIONS: readonly { id: InputChannelMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Follow active channel" },
  { id: "ch1", label: "Ch 1", hint: "Input 1 (Guitar)" },
  { id: "ch2", label: "Ch 2", hint: "Input 2 (Mic)" },
];

const MONITOR_MODES: readonly { id: MonitorMode; label: string; hint: string }[] = [
  { id: "off", label: "Off", hint: "Direct monitor off" },
  { id: "live", label: "Live", hint: "Always monitor live input + active FX in headphones" },
  { id: "rec", label: "Rec", hint: "Monitor only during count-in & recording" },
];

const RIG_TARGETS: readonly { id: RigTarget; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Ch 1 → Guitar FX · Ch 2 → Vocal FX" },
  { id: "guitar", label: "Guitar", hint: "Route live monitor through Guitar Effects" },
  { id: "vocal", label: "Vocal", hint: "Route live monitor through Vocal Effects" },
];

const MIC_PLACEMENTS: readonly { id: MicPlacementMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Automatically applies flat-on-guitar conditioning for phone & wireless mics" },
  { id: "on-guitar", label: "On guitar", hint: "Tames guitar-top rumble, body boom, close strum spikes & phone screen taps" },
  { id: "room", label: "Room", hint: "Neutral raw capture (no body-contact EQ)" },
];

const SWITCH_SENS_OPTIONS: readonly { id: SwitchSensitivity; label: string }[] = [
  { id: "sensitive", label: "Sens" },
  { id: "balanced", label: "Bal" },
  { id: "strict", label: "Strict" },
];

export function SetupDrawer({ looper, setSyncOpen, outputs, chooseOutput, switchLedLit, barsLocked }: {
  looper: LooperApi;
  setSyncOpen: Dispatch<SetStateAction<boolean>>;
  outputs: OutputsApi;
  chooseOutput: (id: string) => void;
  switchLedLit: boolean;
  barsLocked: boolean;
}) {
  const [barsDraft, setBarsDraft] = useState<string | null>(null);
  const editCustomBars = (text: string) => {
    if (barsLocked) return;
    setBarsDraft(text);
    const val = Number(text);
    if (text.trim() && Number.isInteger(val) && val >= MIN_LOOP_BARS && val <= MAX_LOOP_BARS) {
      looper.setBarChoice(val);
    }
  };
  const commitCustomBars = () => {
    if (barsDraft === null) return;
    if (barsDraft.trim() && Number.isFinite(Number(barsDraft))) {
      looper.setBarChoice(clampLoopBars(Number(barsDraft)));
    }
    setBarsDraft(null);
  };
  const stepBars = (delta: number) => {
    if (barsLocked) return;
    const base = looper.barChoice === "free" ? looper.activeBars : looper.barChoice;
    looper.setBarChoice(clampLoopBars(base + delta));
  };
  return (
    <section className="lp-sync-panel" data-pool="calm" aria-label="Sync calibration and looper feel">
      <div className="lp-sync-row">
        <div className="lp-sync-title">
          <span className={`lp-bay-led ${looper.latencyCalibrated ? "is-lit" : ""}`} aria-hidden="true" />
          <span className="lp-mon-latency" title={looper.latencyCalibrated ? "Measured delay" : "Estimated delay"}>
            {looper.latencyCalibrated ? "" : "~"}{looper.roundTripMs}ms
          </span>
        </div>
        <div className="lp-sync-row-actions">
          {looper.phase === "calibrating" ? (
            <button type="button" className="lp-pill is-danger" onClick={looper.cancelCalibration}>
              Cancel
            </button>
          ) : (
            <button type="button" className="lp-pill is-on" title="Pluck along with ten clicks to measure the delay" onClick={looper.startCalibration}>
              Calibrate
            </button>
          )}
          <button type="button" className="lp-mini-btn" aria-label="Close setup" onClick={() => setSyncOpen(false)}>
            <Glyph name="close" size={11} />
          </button>
        </div>
      </div>
      {looper.calibration ? (
        <p className="lp-calib-live" role="status">
          {looper.calibration.beatsPlayed}/{looper.calibration.totalBeats} · {looper.calibration.heardCount} heard
        </p>
      ) : null}

      {/* Row 1: Input, Pickup Switch, Monitor Mode & Routing */}
      <div className="lp-sync-controls lp-mon-console">
        <div className="lp-bay" role="group" aria-label="Recording input channel">
          <span className="lp-bay-title">IN</span>
          <div className="lp-seg-group">
            {INPUT_CHANNEL_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`lp-seg-btn ${looper.inputChannel === opt.id ? (opt.id === "ch2" ? "is-vocal-on" : "is-on") : ""}`}
                aria-pressed={looper.inputChannel === opt.id}
                title={opt.hint}
                onClick={() => looper.setInputChannel(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="lp-bay" role="group" aria-label="Headphone monitor mode">
          <span className="lp-bay-title">MON</span>
          <div className="lp-seg-group">
            {MONITOR_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`lp-seg-btn ${
                  looper.monitorMode === m.id
                    ? m.id === "off"
                      ? "is-on"
                      : looper.switchInputKind === "mic"
                        ? "is-warn-on"
                        : "is-on"
                    : ""
                }`}
                aria-pressed={looper.monitorMode === m.id}
                title={m.hint}
                onClick={() => looper.setMonitorMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        <div className="lp-bay" role="group" aria-label="Live monitor effects chain">
          <span className="lp-bay-title">RIG</span>
          <div className="lp-seg-group">
            {RIG_TARGETS.map((rt) => (
              <button
                key={rt.id}
                type="button"
                className={`lp-seg-btn ${looper.monitorSettings.rigTarget === rt.id ? (rt.id === "vocal" ? "is-vocal-on" : "is-on") : ""}`}
                aria-pressed={looper.monitorSettings.rigTarget === rt.id}
                title={rt.hint}
                onClick={() => looper.updateMonitor({ rigTarget: rt.id })}
              >
                {rt.label}
              </button>
            ))}
          </div>
        </div>

        {outputs.supported && outputs.devices.length > 1 ? (
          <select
            className="lp-select lp-out-select"
            aria-label="Audio output device"
            value={outputs.id}
            onChange={(e) => chooseOutput(e.currentTarget.value)}
          >
            {outputs.devices.map((d) => (
              <option key={d.id || "sys"} value={d.id}>{d.label}</option>
            ))}
          </select>
        ) : null}

        <div className="lp-bay" role="group" aria-label="Microphone placement conditioning">
          <span className="lp-bay-title">{looper.onGuitarActive ? "MIC · ON GUITAR" : "MIC"}</span>
          <div className="lp-seg-group">
            {MIC_PLACEMENTS.map((mp) => (
              <button
                key={mp.id}
                type="button"
                className={`lp-seg-btn ${looper.micPlacementMode === mp.id ? "is-on" : ""}`}
                aria-pressed={looper.micPlacementMode === mp.id}
                title={mp.hint}
                onClick={() => looper.setMicPlacementMode(mp.id)}
              >
                {mp.label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className={`lp-pill lp-switch-pill ${
            looper.switchTrigger
              ? looper.switchInputKind !== "interface"
                ? "is-warn-on"
                : "is-on"
              : ""
          } ${switchLedLit ? "is-flash" : ""}`}
          aria-pressed={looper.switchTrigger}
          title="Guitar pickup-switch trigger"
          onClick={looper.toggleSwitchTrigger}
        >
          <span className={`lp-switch-led ${switchLedLit ? "is-lit" : ""}`} aria-hidden="true" />
          <span>
            {looper.switchTrigger
              ? looper.switchInputKind !== "interface"
                ? "Switch (mic)"
                : "Switch"
              : looper.switchTriggerMode === "auto" && looper.switchInputKind === "mic"
                ? "Switch (off)"
                : "Switch"}
          </span>
        </button>

        <div className="lp-bay" role="group" aria-label="Pickup switch sensitivity">
          <div className="lp-seg-group">
            {SWITCH_SENS_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`lp-seg-btn ${looper.switchSensitivity === opt.id ? "is-on" : ""}`}
                aria-pressed={looper.switchSensitivity === opt.id}
                onClick={() => looper.setSwitchSensitivity(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Row 2: Fine Monitor Levels & Sync/Timing */}
      <div className="lp-mon-sliders" role="group" aria-label="Monitor adjustments">
        <Knob
          label="Vol"
          ariaLabel="Live monitor volume"
          min={0}
          max={150}
          value={Math.round(looper.monitorSettings.level * 100)}
          readout={`${Math.round(looper.monitorSettings.level * 100)}%`}
          onChange={(v) => looper.updateMonitor({ level: v / 100 })}
          onReset={() => looper.updateMonitor({ level: 0.92 })}
        />
        <Knob
          label="Gain"
          ariaLabel="Monitor input gain"
          min={-12}
          max={18}
          step={0.5}
          value={looper.monitorSettings.inputGainDb}
          readout={formatDb(looper.monitorSettings.inputGainDb)}
          onChange={(v) => looper.updateMonitor({ inputGainDb: v })}
          onReset={() => looper.updateMonitor({ inputGainDb: 0 })}
        />
        <Knob
          label="FX"
          ariaLabel="Monitor FX dry wet mix"
          min={0}
          max={100}
          value={looper.monitorSettings.fxMix}
          readout={looper.monitorSettings.fxMix === 0 ? "Dry" : `${looper.monitorSettings.fxMix}%`}
          onChange={(v) => looper.updateMonitor({ fxMix: v })}
          onReset={() => looper.updateMonitor({ fxMix: 100 })}
        />
        <Knob
          label="Pan"
          ariaLabel="Monitor stereo pan"
          min={-100}
          max={100}
          step={5}
          value={Math.round(looper.monitorSettings.pan * 100)}
          readout={formatPan(looper.monitorSettings.pan)}
          onChange={(v) => looper.updateMonitor({ pan: v / 100 })}
          onReset={() => looper.updateMonitor({ pan: 0 })}
        />
      </div>

      <div className="lp-sync-controls">
        <Knob
          label="Trim"
          ariaLabel="Sync offset trim"
          min={-180}
          max={450}
          step={2}
          value={looper.offsetTrimMs}
          readout={`${looper.offsetTrimMs > 0 ? "+" : ""}${looper.offsetTrimMs}ms`}
          onChange={looper.setOffsetTrimMs}
          onReset={() => looper.setOffsetTrimMs(0)}
        />
        <Knob
          label="Tight"
          ariaLabel="Default groove tighten"
          min={0}
          max={100}
          step={5}
          value={looper.defaultTighten}
          readout={`${looper.defaultTighten}%`}
          onChange={looper.setDefaultTighten}
        />
        <button
          type="button"
          className={`lp-pill lp-align-pill ${looper.autoAlign ? "is-on" : ""}`}
          aria-pressed={looper.autoAlign}
          onClick={looper.toggleAutoAlign}
        >
          <Glyph name="spark" size={11} />
          <span>Auto-Align</span>
        </button>
        <div className="lp-bay" role="group" aria-label="Start mode">
          <span className="lp-bay-title">START</span>
          <div className="lp-seg-group">
            <button
              type="button"
              className={`lp-seg-btn ${looper.startMode === "count-in" ? "is-on" : ""}`}
              aria-pressed={looper.startMode === "count-in"}
              onClick={() => looper.setStartMode("count-in")}
            >
              Count
            </button>
            <button
              type="button"
              className={`lp-seg-btn ${looper.startMode === "on-strum" ? "is-on" : ""}`}
              aria-pressed={looper.startMode === "on-strum"}
              onClick={() => looper.setStartMode("on-strum")}
            >
              Strum
            </button>
          </div>
        </div>
        <span className="lp-bar-stepper" aria-label="Custom bar count">
          <span className="lp-bay-title">BARS</span>
          <button
            type="button"
            className="lp-step-btn"
            disabled={barsLocked || looper.activeBars <= MIN_LOOP_BARS}
            aria-label="Fewer bars"
            onClick={() => stepBars(-1)}
          >
            −
          </button>
          <input
            className="lp-bars-input"
            type="number"
            aria-label="Custom loop bars"
            min={MIN_LOOP_BARS}
            max={MAX_LOOP_BARS}
            disabled={barsLocked}
            value={barsDraft ?? (looper.barChoice === "free" ? looper.activeBars : looper.barChoice)}
            onChange={(e) => editCustomBars(e.currentTarget.value)}
            onBlur={commitCustomBars}
            onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
          />
          <button
            type="button"
            className="lp-step-btn"
            disabled={barsLocked || looper.activeBars >= MAX_LOOP_BARS}
            aria-label="More bars"
            onClick={() => stepBars(1)}
          >
            +
          </button>
        </span>
        <button
          type="button"
          className={`lp-pill ${looper.autoFadeClick ? "is-on" : ""}`}
          aria-pressed={looper.autoFadeClick}
          onClick={looper.toggleAutoFadeClick}
        >
          Fade click
        </button>
      </div>
    </section>
  );
}
