import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useOutputs } from "../audio/output";
import { Glyph } from "../components/Glyph";
import { GuitarPad, SummonVisual, useSummon, type PadRow } from "../components/GuitarPad";
import { InputBar } from "../components/InputBar";
import { claimSpace, isSpaceKey, isTextEntryTarget } from "../components/keyboard";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { clampToolBpm, MAX_TOOL_BPM, MIN_TOOL_BPM, tapTempo } from "../tools/timing";
import { AUTOTUNE_KEYS, AUTOTUNE_SCALES, type AutotuneScale } from "./autotune";
import { CAB_TYPES, REVERB_TYPES, type CabType, type DriveType, type ReverbType } from "./fxDsp";
import { formatLoopAge, formatLoopBytes, type LoopSessionSummary } from "./library";
import { defaultPartName, formatChainLabel, MAX_SONG_PARTS, totalChainBars, type PartPlayMode, type SongPartSummary } from "./parts";
import {
  countActivePedals,
  PEDAL_DESCRIPTIONS,
  PEDALBOARD_PRESETS,
  type DelayMode,
  type MonitorMeters,
  type MonitorMode,
  type MonitorRuntimeState,
  type MonitorSettings,
  type MonitorSettingsPatch,
  type PedalboardPatch,
  type PedalboardState,
  type RigTarget,
} from "./pedalboard";
import {
  BAR_CHOICES,
  clampLoopBars,
  DELAY_DIVISIONS,
  FX_PRESETS,
  GROOVE_STYLES,
  MAX_LOOP_BARS,
  MIN_LOOP_BARS,
  TONE_ORDER,
  TONE_PRESETS,
  VOCAL_FX_PRESETS,
  type BarChoice,
  type DelayDivision,
  type InputChannelMode,
  type LayerFx,
} from "./presets";
import type { SwitchSensitivity } from "./switchDetector";
import { useLooper, type LooperLayer, type LooperLayerPatch, type SessionSaveState } from "./useLooper";
import {
  countActiveVocalModules,
  VOCAL_BOARD_PRESETS,
  VOCAL_DELAY_DIVISIONS,
  VOCAL_MODULE_DESCRIPTIONS,
  type VocalBoardPatch,
  type VocalBoardState,
  type VocalDelayDivision,
} from "./vocalboard";
import "../song/song.css";
import "../tools/tools.css";
import "./looper.css";

const METERS = [2, 3, 4, 5, 6, 7] as const;
const SWITCH_SENS_OPTIONS: readonly { id: SwitchSensitivity; label: string }[] = [
  { id: "sensitive", label: "Sens" },
  { id: "balanced", label: "Bal" },
  { id: "strict", label: "Strict" },
];
const INPUT_CHANNEL_OPTIONS: readonly { id: InputChannelMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Follow active channel" },
  { id: "ch1", label: "Ch 1", hint: "Input 1 (Guitar)" },
  { id: "ch2", label: "Ch 2", hint: "Input 2 (Mic)" },
];
const DRIVE_TYPES: readonly { id: DriveType; label: string }[] = [
  { id: "warm", label: "Warm" },
  { id: "od", label: "OD" },
  { id: "crunch", label: "Crunch" },
  { id: "fuzz", label: "Fuzz" },
];
const DELAY_MODES: readonly { id: DelayMode; label: string }[] = [
  { id: "tape", label: "Tape" },
  { id: "pingpong", label: "PP" },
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
const RING_R = 108;
const RING_C = 2 * Math.PI * RING_R;

interface LooperRoomProps {
  input: InputApi;
  onClose(): void;
  initialBpm?: number;
}

/** Standalone Looper wrapped in Piekey's exclusive practice window & pool boundary. */
export function LooperView(props: LooperRoomProps) {
  return (
    <PracticeWindowBoundary onExit={props.onClose}>
      <PoolRoom input={props.input}>
        <LooperRoom {...props} />
      </PoolRoom>
    </PracticeWindowBoundary>
  );
}

function polar(cx: number, cy: number, r: number, frac: number): [number, number] {
  const angle = frac * Math.PI * 2 - Math.PI / 2;
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}

function formatPan(pan: number): string {
  if (Math.abs(pan) < 0.04) return "C";
  const pct = Math.round(Math.abs(pan) * 100);
  return pan < 0 ? `${pct}L` : `${pct}R`;
}

function formatDb(db: number): string {
  const rounded = Math.round(db * 2) / 2;
  return `${rounded > 0 ? "+" : ""}${rounded} dB`;
}

function activeFxCount(fx: LayerFx, autotuneAmount: number): number {
  let n = 0;
  if (autotuneAmount > 0) n++;
  if (fx.drive > 2) n++;
  if (fx.chorus > 2) n++;
  if ((fx.doubler ?? 0) > 2) n++;
  if (fx.delay > 2) n++;
  if (fx.reverb > 2) n++;
  if (fx.comp > 2) n++;
  if ((fx.air ?? 0) > 2) n++;
  if ((fx.deEss ?? 0) > 2) n++;
  if (fx.lofi > 2) n++;
  return n;
}

/** Hardware console fader with live illuminated track fill and optional click-to-reset readout. */
function Fader({
  label,
  ariaLabel,
  value,
  min,
  max,
  step = 1,
  readout,
  title,
  className = "",
  onChange,
  onReset,
}: {
  label: string;
  ariaLabel: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  readout: string;
  title?: string;
  className?: string;
  onChange(val: number): void;
  onReset?(): void;
}) {
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  const style = { "--pct": `${pct.toFixed(1)}%` } as CSSProperties;
  return (
    <label className={`lp-slider ${className}`} title={title}>
      <span className="lp-fader-lbl">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={style}
        aria-label={ariaLabel}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
      {onReset ? (
        <button
          type="button"
          className="lp-val-reset"
          title={`Reset ${label}`}
          onClick={(e) => {
            e.preventDefault();
            onReset();
          }}
        >
          {readout}
        </button>
      ) : (
        <em className="lp-fader-val">{readout}</em>
      )}
    </label>
  );
}

const LayerLane = memo(function LayerLane({
  layer,
  index,
  bars,
  beatsPerBar,
  soloed,
  registerCursor,
  onUpdate,
  onAutoAlign,
  onSolo,
  onRemove,
}: {
  layer: LooperLayer;
  index: number;
  bars: number;
  beatsPerBar: number;
  soloed: boolean;
  registerCursor(id: string, el: HTMLDivElement | null): void;
  onUpdate(id: string, patch: LooperLayerPatch): void;
  onAutoAlign(id: string): void;
  onSolo(id: string): void;
  onRemove(id: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [fxOpen, setFxOpen] = useState(false);
  const totalBeats = bars * beatsPerBar;
  const fxBadge = activeFxCount(layer.fx, layer.autotune.amount);
  const isVoice = layer.tone === "voice";
  const activeRevType: ReverbType = layer.fx.reverbType ?? (isVoice ? "plate" : "room");
  const activeDriveType: DriveType = layer.fx.driveType ?? "od";

  const wavePath = useMemo(() => {
    const peaks = layer.peaks;
    if (peaks.length === 0) return "";
    const w = 1000;
    const mid = 34;
    const amp = 30;
    const step = w / peaks.length;
    const upper: string[] = [];
    const lower: string[] = [];
    for (let i = 0; i < peaks.length; i++) {
      const x = (i + 0.5) * step;
      const hi = Math.max(0.03, Math.min(1, peaks[i].max));
      const lo = Math.max(0.03, Math.min(1, Math.abs(peaks[i].min)));
      upper.push(`${i === 0 ? "M" : "L"}${x.toFixed(1)},${(mid - hi * amp).toFixed(1)}`);
      lower.unshift(`L${x.toFixed(1)},${(mid + lo * amp).toFixed(1)}`);
    }
    return `${upper.join(" ")} ${lower.join(" ")} Z`;
  }, [layer.peaks]);

  const alignSummary = useMemo(() => {
    const parts: string[] = [];
    if (layer.pocketShiftMs !== 0) {
      parts.push(`${layer.pocketShiftMs > 0 ? "+" : ""}${layer.pocketShiftMs}ms`);
    }
    if (layer.tighten > 0 && layer.alignedCount > 0 && layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null) {
      parts.push(`±${layer.medianErrorBeforeMs}→${layer.medianErrorAfterMs}ms`);
    }
    return parts.join(" · ");
  }, [layer.pocketShiftMs, layer.tighten, layer.alignedCount, layer.medianErrorBeforeMs, layer.medianErrorAfterMs]);

  return (
    <article
      className={`lp-layer ${layer.muted ? "is-muted" : ""} ${soloed ? "is-solo" : ""} ${isVoice ? "is-voice" : ""}`}
      data-pool="calm"
    >
      <div className="lp-layer-head">
        <div className="lp-layer-title">
          <span className="lp-layer-num">{index + 1}</span>
          <div className="lp-layer-id">
            <input
              type="text"
              className="lp-layer-name-input"
              aria-label={`Track ${index + 1} name`}
              value={layer.name}
              maxLength={24}
              onChange={(e) => onUpdate(layer.id, { name: e.currentTarget.value })}
            />
            {bars > layer.nativeBars ? (
              <span
                className="lp-mon-status-chip"
                title={`Original ${layer.nativeBars}-bar base block repeated ×${Math.round(bars / Math.max(1, layer.nativeBars))} (retained losslessly)`}
              >
                {layer.nativeBars}b ×{Math.round(bars / Math.max(1, layer.nativeBars))}
              </span>
            ) : null}
            {alignSummary ? <span className="lp-layer-meta">{alignSummary}</span> : null}
          </div>
        </div>

        <div className="lp-wave-wrap">
          <svg className="lp-wave-svg" viewBox="0 0 1000 68" preserveAspectRatio="none" aria-hidden="true">
            <line className="lp-wave-axis" x1="0" y1="34" x2="1000" y2="34" />
            {Array.from({ length: totalBeats }, (_, b) => {
              if (b === 0) return null;
              const x = (b / totalBeats) * 1000;
              const isBar = b % beatsPerBar === 0;
              return <line key={b} className={`lp-wave-grid ${isBar ? "is-bar" : ""}`} x1={x} y1="2" x2={x} y2="66" />;
            })}
            {wavePath ? <path className="lp-wave-fill" d={wavePath} /> : null}
          </svg>
          <div className="lp-wave-cursor" ref={(el) => registerCursor(layer.id, el)} aria-hidden="true" />
        </div>

        <Fader
          label="Vol"
          ariaLabel={`${layer.name} volume`}
          min={0}
          max={120}
          value={Math.round(layer.volume * 100)}
          readout={`${Math.round(layer.volume * 100)}%`}
          onChange={(v) => onUpdate(layer.id, { volume: v / 100 })}
        />
        <div className="lp-layer-actions">
          <button
            type="button"
            className={`lp-mini-btn ${layer.muted ? "is-mute-on" : ""}`}
            aria-pressed={layer.muted}
            title={`Mute (${index + 1})`}
            onClick={() => onUpdate(layer.id, { muted: !layer.muted })}
          >
            M
          </button>
          <button
            type="button"
            className={`lp-mini-btn ${soloed ? "is-solo-on" : ""}`}
            aria-pressed={soloed}
            title="Solo"
            onClick={() => onSolo(layer.id)}
          >
            S
          </button>
          <button
            type="button"
            className={`lp-tone-btn lp-sound-btn ${open ? "is-on" : fxBadge > 0 ? "is-fx-on" : ""}`}
            aria-expanded={open}
            aria-label={`${layer.name} sound: ${TONE_PRESETS[layer.tone].shortLabel}${fxBadge > 0 ? `, ${fxBadge} FX` : ""}`}
            title="Tone, pan, timing and effects"
            onClick={() => setOpen((v) => !v)}
          >
            <span>{TONE_PRESETS[layer.tone].shortLabel}{fxBadge > 0 ? ` · FX ${fxBadge}` : ""}</span>
            <span className="lp-sound-caret" aria-hidden="true">▾</span>
          </button>
          <button
            type="button"
            className="lp-mini-btn lp-mini-del"
            aria-label={`Delete ${layer.name}`}
            title="Delete track"
            onClick={() => onRemove(layer.id)}
          >
            <Glyph name="close" size={12} />
          </button>
        </div>
      </div>

      {open ? (
        <div className="lp-layer-controls">
          <div className="lp-layer-tones" role="group" aria-label={`Tone for ${layer.name}`}>
            {TONE_ORDER.map((toneId) => (
              <button
                key={toneId}
                type="button"
                className={`lp-tone-btn ${layer.tone === toneId ? "is-on" : ""}`}
                aria-pressed={layer.tone === toneId}
                title={TONE_PRESETS[toneId].hint}
                onClick={() => onUpdate(layer.id, { tone: toneId })}
              >
                {TONE_PRESETS[toneId].shortLabel}
              </button>
            ))}
            <button
              type="button"
              className={`lp-tone-btn lp-fx-toggle ${fxOpen || fxBadge > 0 ? "is-fx-on" : ""}`}
              aria-expanded={fxOpen}
              title="Track Guitar & Vocal FX"
              onClick={() => setFxOpen((v) => !v)}
            >
              {fxBadge > 0 ? `FX ${fxBadge}` : "FX"}
            </button>
          </div>
          <Fader
            label="Pan"
            ariaLabel={`${layer.name} stereo pan`}
            min={-80}
            max={80}
            value={Math.round(layer.pan * 100)}
            readout={formatPan(layer.pan)}
            onChange={(v) => onUpdate(layer.id, { pan: v / 100 })}
            onReset={() => onUpdate(layer.id, { pan: 0 })}
          />
          <Fader
            label="Tighten"
            ariaLabel={`${layer.name} groove tighten`}
            className="lp-slider-tighten"
            min={0}
            max={100}
            step={5}
            value={layer.tighten}
            readout={layer.tighten === 0 ? "Off" : `${layer.tighten}%`}
            title="Pulls timing softly toward the beat"
            onChange={(v) => onUpdate(layer.id, { tighten: v })}
          />

          <div className="lp-pocket-nudge" role="group" aria-label={`${layer.name} pocket nudge`}>
            <span className="lp-fader-lbl">Pocket</span>
            <button type="button" title="-5 ms" onClick={() => onUpdate(layer.id, { pocketShiftMs: layer.pocketShiftMs - 5 })}>−5</button>
            <em className={layer.pocketShiftMs !== 0 ? "is-shifted" : ""}>
              {layer.pocketShiftMs > 0 ? `+${layer.pocketShiftMs}` : layer.pocketShiftMs}ms
            </em>
            <button type="button" title="+5 ms" onClick={() => onUpdate(layer.id, { pocketShiftMs: layer.pocketShiftMs + 5 })}>+5</button>
            <button type="button" className="lp-auto-btn" title="Auto-align pocket" onClick={() => onAutoAlign(layer.id)}>Auto</button>
          </div>
        </div>
      ) : null}

      {open && fxOpen ? (
        <div className="lp-fx-rack" aria-label={`${layer.name} effects rack`}>
          <div className="lp-fx-split">
            <div className="lp-fx-sub lp-fx-sub-guitar" aria-label={`${layer.name} guitar effects`}>
              <div className="lp-fx-sub-head">
                <strong>Guitar FX</strong>
                <div className="lp-fx-presets">
                  {FX_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="lp-tone-btn lp-guitar-preset-btn"
                      onClick={() => onUpdate(layer.id, { fx: { ...preset.fx } })}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lp-fx-knobs">
                <div className="lp-fx-delay-group">
                  <Fader
                    label="Drive"
                    ariaLabel={`${layer.name} drive`}
                    className="lp-slider-fx"
                    min={0}
                    max={100}
                    value={layer.fx.drive}
                    readout={`${layer.fx.drive}%`}
                    onChange={(v) => onUpdate(layer.id, { fx: { drive: v } })}
                  />
                  <div className="lp-div-pills" role="group" aria-label={`${layer.name} drive type`}>
                    {DRIVE_TYPES.map((dt) => (
                      <button
                        key={dt.id}
                        type="button"
                        className={`lp-div-btn ${activeDriveType === dt.id ? "is-on" : ""}`}
                        aria-pressed={activeDriveType === dt.id}
                        onClick={() => onUpdate(layer.id, { fx: { driveType: dt.id } })}
                      >
                        {dt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <Fader
                  label="Chorus"
                  ariaLabel={`${layer.name} chorus`}
                  className="lp-slider-fx"
                  min={0}
                  max={100}
                  value={layer.fx.chorus}
                  readout={`${layer.fx.chorus}%`}
                  onChange={(v) => onUpdate(layer.id, { fx: { chorus: v } })}
                />
                <Fader
                  label="Comp"
                  ariaLabel={`${layer.name} compression`}
                  className="lp-slider-fx"
                  min={0}
                  max={100}
                  value={layer.fx.comp}
                  readout={`${layer.fx.comp}%`}
                  onChange={(v) => onUpdate(layer.id, { fx: { comp: v } })}
                />
              </div>
            </div>

            <div className="lp-fx-sub lp-fx-sub-vocal" aria-label={`${layer.name} vocal effects`}>
              <div className="lp-fx-sub-head">
                <strong>Vocal FX</strong>
                <div className="lp-fx-presets">
                  {VOCAL_FX_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className="lp-tone-btn lp-vocal-preset-btn"
                      onClick={() =>
                        onUpdate(layer.id, {
                          tone: "voice",
                          fx: { ...preset.fx },
                          ...(preset.autotuneAmount !== undefined ? { autotune: { amount: preset.autotuneAmount } } : {}),
                        })
                      }
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="lp-fx-autotune" aria-label={`${layer.name} vocal autotune`}>
                <Fader
                  label="Pitch"
                  ariaLabel={`${layer.name} autotune strength`}
                  className="lp-slider-tune"
                  min={0}
                  max={100}
                  step={5}
                  value={layer.autotune.amount}
                  readout={layer.autotune.amount === 0 ? "Off" : `${layer.autotune.amount}%`}
                  onChange={(v) => onUpdate(layer.id, { autotune: { amount: v } })}
                />
                <select
                  className="lp-select"
                  aria-label={`${layer.name} autotune scale`}
                  value={layer.autotune.scale}
                  onChange={(e) => onUpdate(layer.id, { autotune: { scale: e.currentTarget.value as AutotuneScale } })}
                >
                  {AUTOTUNE_SCALES.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
                {layer.autotune.scale !== "chromatic" ? (
                  <select
                    className="lp-select"
                    aria-label={`${layer.name} autotune key`}
                    value={layer.autotune.key}
                    onChange={(e) => onUpdate(layer.id, { autotune: { key: Number(e.currentTarget.value) } })}
                  >
                    {AUTOTUNE_KEYS.map((k, idx) => (
                      <option key={k} value={idx}>{k}</option>
                    ))}
                  </select>
                ) : null}
              </div>

              <div className="lp-fx-knobs">
                <Fader
                  label="Doubler"
                  ariaLabel={`${layer.name} vocal doubler`}
                  className="lp-slider-tune"
                  min={0}
                  max={100}
                  value={layer.fx.doubler ?? 0}
                  readout={`${layer.fx.doubler ?? 0}%`}
                  onChange={(v) => onUpdate(layer.id, { fx: { doubler: v } })}
                />
                <Fader
                  label="Air"
                  ariaLabel={`${layer.name} vocal air`}
                  className="lp-slider-tune"
                  min={0}
                  max={100}
                  value={layer.fx.air ?? 0}
                  readout={`${layer.fx.air ?? 0}%`}
                  onChange={(v) => onUpdate(layer.id, { fx: { air: v } })}
                />
                <Fader
                  label="De-Ess"
                  ariaLabel={`${layer.name} de-esser`}
                  className="lp-slider-tune"
                  min={0}
                  max={100}
                  value={layer.fx.deEss ?? 0}
                  readout={`${layer.fx.deEss ?? 0}%`}
                  onChange={(v) => onUpdate(layer.id, { fx: { deEss: v } })}
                />
                <Fader
                  label="Radio"
                  ariaLabel={`${layer.name} radio filter`}
                  className="lp-slider-tune"
                  min={0}
                  max={100}
                  value={layer.fx.lofi}
                  readout={`${layer.fx.lofi}%`}
                  onChange={(v) => onUpdate(layer.id, { fx: { lofi: v } })}
                />
              </div>
            </div>
          </div>

          <div className="lp-fx-space-row">
            <div className="lp-fx-delay-group">
              <Fader
                label="Delay"
                ariaLabel={`${layer.name} delay`}
                className="lp-slider-fx"
                min={0}
                max={100}
                value={layer.fx.delay}
                readout={`${layer.fx.delay}%`}
                onChange={(v) => onUpdate(layer.id, { fx: { delay: v } })}
              />
              <div className="lp-div-pills" role="group" aria-label={`${layer.name} delay division`}>
                {DELAY_DIVISIONS.map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className={`lp-div-btn ${layer.fx.delayDiv === d.id ? "is-on" : ""}`}
                    aria-pressed={layer.fx.delayDiv === d.id}
                    onClick={() => onUpdate(layer.id, { fx: { delayDiv: d.id as DelayDivision } })}
                  >
                    {d.label}
                  </button>
                ))}
                <button
                  type="button"
                  className={`lp-div-btn ${layer.fx.pingPong ? "is-on" : ""}`}
                  aria-pressed={Boolean(layer.fx.pingPong)}
                  title="Stereo Ping-Pong"
                  onClick={() => onUpdate(layer.id, { fx: { pingPong: !layer.fx.pingPong } })}
                >
                  PP
                </button>
              </div>
            </div>

            <div className="lp-fx-delay-group">
              <Fader
                label="Reverb"
                ariaLabel={`${layer.name} reverb`}
                className="lp-slider-fx"
                min={0}
                max={100}
                value={layer.fx.reverb}
                readout={`${layer.fx.reverb}%`}
                onChange={(v) => onUpdate(layer.id, { fx: { reverb: v } })}
              />
              <div className="lp-div-pills" role="group" aria-label={`${layer.name} reverb type`}>
                {REVERB_TYPES.map((rt) => (
                  <button
                    key={rt.id}
                    type="button"
                    className={`lp-div-btn ${activeRevType === rt.id ? "is-on" : ""}`}
                    aria-pressed={activeRevType === rt.id}
                    title={rt.hint}
                    onClick={() => onUpdate(layer.id, { fx: { reverbType: rt.id } })}
                  >
                    {rt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
});

/** Song Parts bay — multi-section live looper (Verse / Chorus / Bridge + Chain A->B). */
const SongPartsBay = memo(function SongPartsBay({
  parts,
  activePartId,
  queuedPartId,
  queuedRecordNew,
  partPlayMode,
  chainRepeatIndex,
  phase,
  onSelectPart,
  onStartNewPart,
  onUpdatePart,
  onRemovePart,
  onSetPlayMode,
}: {
  parts: SongPartSummary[];
  activePartId: string;
  queuedPartId: string | null;
  queuedRecordNew: boolean;
  partPlayMode: PartPlayMode;
  chainRepeatIndex: number;
  phase: string;
  onSelectPart(partId: string): void;
  onStartNewPart(): void;
  onUpdatePart(partId: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  onRemovePart(partId: string): void;
  onSetPlayMode(mode: PartPlayMode): void;
}) {
  const recordedCount = parts.filter((p) => p.hasAudio).length;
  const chainBars = totalChainBars(parts);
  const chainLabel = formatChainLabel(parts);
  const busyRecording =
    phase === "recording" || phase === "overdubbing" || phase === "count-in" || phase === "armed-overdub" || phase === "calibrating";
  const isPlaying = phase === "playing";

  return (
    <section className="lp-bay-card lp-parts-bay" data-pool="calm" aria-label="Song parts">
      <div className="lp-bay-head">
        <div className="lp-bay-head-left">
          <span className={`lp-bay-led ${recordedCount > 1 ? "is-lit" : ""}`} aria-hidden="true" />
          <span className="lp-bay-title">PARTS</span>
          {recordedCount >= 2 && partPlayMode === "chain" ? (
            <span className="lp-mon-status-chip is-chain-chip">{chainBars}b</span>
          ) : null}
        </div>
        <div className="lp-seg-group" role="group" aria-label="Song parts playback mode">
          <button
            type="button"
            className={`lp-seg-btn ${partPlayMode === "loop-part" ? "is-on" : ""}`}
            aria-pressed={partPlayMode === "loop-part"}
            title="Repeat the selected part until you switch"
            onClick={() => onSetPlayMode("loop-part")}
          >
            Loop
          </button>
          <button
            type="button"
            className={`lp-seg-btn ${partPlayMode === "chain" ? "is-guitar-on" : ""}`}
            aria-pressed={partPlayMode === "chain"}
            disabled={recordedCount < 2}
            title="Play recorded parts in sequence (A → B → A) seamlessly on Beat 1"
            onClick={() => onSetPlayMode("chain")}
          >
            {chainLabel}
          </button>
        </div>
      </div>

      <div className="lp-parts-list" role="list" aria-label="Recorded song sections">
        {parts.map((part) => {
          const isActive = part.id === activePartId;
          const isQueued = part.id === queuedPartId;
          const isQueuedRec = isQueued && (queuedRecordNew || !part.hasAudio);
          const isLiveNow = isActive && isPlaying;

          return (
            <div
              key={part.id}
              role="listitem"
              className={`lp-part-pad ${isActive ? "is-active" : ""} ${isLiveNow ? "is-live" : ""} ${isQueued ? (isQueuedRec ? "is-queued-rec" : "is-queued") : ""} ${part.hasAudio ? "has-audio" : "is-empty"}`}
            >
              <div className="lp-part-top">
                <button
                  type="button"
                  className="lp-part-select-btn"
                  disabled={busyRecording}
                  aria-pressed={isActive}
                  aria-label={`Part ${part.label} ${part.name}`}
                  onClick={() => onSelectPart(part.id)}
                >
                  <span className="lp-part-letter">{part.label}</span>
                  <span className="lp-part-info">
                    <span className="lp-part-name-row">
                      <span className="lp-part-name-text">{part.name}</span>
                      {isQueued ? (
                        <span className={`lp-part-badge ${isQueuedRec ? "is-rec" : "is-next"}`}>
                          {isQueuedRec ? "NEXT · REC" : "NEXT"}
                        </span>
                      ) : isLiveNow ? (
                        <span className="lp-part-badge is-live">
                          {partPlayMode === "chain" && part.repeats > 1 ? `LIVE ${chainRepeatIndex + 1}/${part.repeats}` : "LIVE"}
                        </span>
                      ) : isActive && (phase === "recording" || phase === "overdubbing") ? (
                        <span className="lp-part-badge is-rec">REC</span>
                      ) : null}
                    </span>
                    <span className="lp-part-meta">
                      {part.hasAudio
                        ? `${part.bars}b · ${part.layerCount} ${part.layerCount === 1 ? "trk" : "trks"}`
                        : "Empty"}
                    </span>
                  </span>
                </button>

                {/* Repeats, chain drums and delete only mean something once there is a second part. */}
                {parts.length > 1 ? (
                  <div className="lp-part-tools">
                    <div className="lp-part-rep-stepper" role="group" aria-label={`Part ${part.label} chain repeats`}>
                      <button
                        type="button"
                        className="lp-mini-btn"
                        aria-label={`Fewer repeats for Part ${part.label}`}
                        disabled={part.repeats <= 1}
                        onClick={() => onUpdatePart(part.id, { repeats: part.repeats - 1 })}
                      >
                        −
                      </button>
                      <span className="lp-part-rep-val" title="Repeats in Chain mode">×{part.repeats}</span>
                      <button
                        type="button"
                        className="lp-mini-btn"
                        aria-label={`More repeats for Part ${part.label}`}
                        disabled={part.repeats >= 8}
                        onClick={() => onUpdatePart(part.id, { repeats: part.repeats + 1 })}
                      >
                        +
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`lp-mini-btn lp-part-drum-btn ${part.groove ? "is-on" : ""}`}
                      aria-pressed={part.groove}
                      title="Drums on/off for this part in Chain mode"
                      onClick={() => onUpdatePart(part.id, { groove: !part.groove })}
                    >
                      ♪
                    </button>
                    <button
                      type="button"
                      className="lp-mini-btn lp-mini-del"
                      aria-label={`Delete Part ${part.label}`}
                      title={`Delete Part ${part.label}`}
                      onClick={() => onRemovePart(part.id)}
                    >
                      <Glyph name="close" size={11} />
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        className={`lp-new-part-btn ${isPlaying ? "is-live-rec" : ""}`}
        disabled={busyRecording || parts.length >= MAX_SONG_PARTS}
        title={isPlaying ? "Add next section & record on Beat 1 (N)" : "Add section (N)"}
        onClick={onStartNewPart}
      >
        <span className="lp-new-part-plus" aria-hidden="true">+</span>
        <span>{isPlaying ? "Part · Rec" : "Part"}</span>
        <kbd>N</kbd>
      </button>
    </section>
  );
});

type FxRigTab = "guitar" | "vocal";

/** Compact Guitar-first FX Rack (shows Guitar pedals by default; switch to Vocal tab anytime). */
const EffectsStudioPanel = memo(function EffectsStudioPanel({
  rigTab,
  onSelectRigTab,
  guitarState,
  vocalState,
  monitorSettings,
  monitorRuntimeState,
  monitorPausedForMic,
  activeLiveRig,
  printPedals,
  getMonitorMeters,
  onUpdateMonitor,
  onWakeMonitor,
  onUpdateGuitar,
  onApplyGuitarPreset,
  onResetGuitar,
  onUpdateVocal,
  onApplyVocalPreset,
  onResetVocal,
  onTogglePrint,
}: {
  rigTab: FxRigTab;
  onSelectRigTab(tab: FxRigTab): void;
  guitarState: PedalboardState;
  vocalState: VocalBoardState;
  monitorSettings: MonitorSettings;
  monitorRuntimeState: MonitorRuntimeState;
  monitorPausedForMic: boolean;
  activeLiveRig: "guitar" | "vocal";
  printPedals: boolean;
  getMonitorMeters(): MonitorMeters;
  onUpdateMonitor(patch: MonitorSettingsPatch): void;
  onWakeMonitor(): void;
  onUpdateGuitar(patch: PedalboardPatch): void;
  onApplyGuitarPreset(presetId: string): void;
  onResetGuitar(): void;
  onUpdateVocal(patch: VocalBoardPatch): void;
  onApplyVocalPreset(presetId: string): void;
  onResetVocal(): void;
  onTogglePrint(): void;
}) {
  const inMeterRef = useRef<HTMLDivElement>(null);
  const outMeterRef = useRef<HTMLDivElement>(null);
  const clipDotRef = useRef<HTMLSpanElement>(null);
  const latBadgeRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const m = getMonitorMeters();
      if (inMeterRef.current) inMeterRef.current.style.transform = `scaleX(${Math.max(0.01, m.input).toFixed(3)})`;
      if (outMeterRef.current) outMeterRef.current.style.transform = `scaleX(${Math.max(0.01, m.output).toFixed(3)})`;
      if (clipDotRef.current) clipDotRef.current.classList.toggle("is-clip", m.clipping);
      if (latBadgeRef.current) latBadgeRef.current.textContent = m.state === "active" && m.latencyMs > 0 ? `${m.latencyMs}ms` : "";
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [getMonitorMeters]);

  const guitarActiveCount = countActivePedals(guitarState);
  const vocalActiveCount = countActiveVocalModules(vocalState);
  const isGuitar = rigTab === "guitar";
  const currentEnabled = isGuitar ? guitarState.enabled : vocalState.enabled;

  const switchTab = (next: FxRigTab) => {
    onSelectRigTab(next);
  };

  return (
    <section
      className={`lp-studio-fx ${isGuitar ? "is-guitar-tab" : "is-vocal-tab"}`}
      data-pool="calm"
      aria-label="Monitor and Guitar & Vocal Effects Studio"
    >
      {/* Compact Single-Row FX Header: Guitar/Vocal switch · Presets · Hear FX / VU · Print / Bypass / Reset */}
      <div className="lp-fx-dock-head">
        <div className="lp-fx-dock-left">
          <div className="lp-seg-group lp-fx-rig-tabs" role="group" aria-label="Effects sections view">
            <button
              type="button"
              className={`lp-seg-btn ${isGuitar ? "is-guitar-on" : ""}`}
              aria-pressed={isGuitar}
              onClick={() => switchTab("guitar")}
            >
              Guitar{guitarActiveCount > 0 ? ` · ${guitarActiveCount}` : ""}
            </button>
            <button
              type="button"
              className={`lp-seg-btn ${!isGuitar ? "is-vocal-on" : ""}`}
              aria-pressed={!isGuitar}
              onClick={() => switchTab("vocal")}
            >
              Vocal{vocalActiveCount > 0 ? ` · ${vocalActiveCount}` : ""}
            </button>
          </div>

          {monitorRuntimeState === "suspended" ? (
            <button type="button" className="lp-pill is-warn-on" onClick={onWakeMonitor}>
              Wake Audio
            </button>
          ) : monitorSettings.mode === "off" || monitorPausedForMic ? (
            <button
              type="button"
              className={`lp-pill ${monitorPausedForMic ? "is-warn-on" : "lp-hear-fx-btn"}`}
              title="Enable live headphone monitoring to hear FX as you play"
              onClick={() => onUpdateMonitor({ mode: "live", rigTarget: rigTab })}
            >
              <span className="lp-mon-dot is-off" aria-hidden="true" />
              <span>Hear FX</span>
            </button>
          ) : (
            <div className="lp-fx-live-strip" aria-label="Live monitor meters">
              <span className={`lp-mon-dot is-${monitorRuntimeState}`} aria-hidden="true" />
              <div className="lp-vu-pair" aria-hidden="true">
                <div className="lp-vu-row">
                  <span>IN</span>
                  <div className="lp-vu-track"><div ref={inMeterRef} className="lp-vu-fill is-in" /></div>
                </div>
                <div className="lp-vu-row">
                  <span>OUT</span>
                  <div className="lp-vu-track"><div ref={outMeterRef} className="lp-vu-fill is-out" /></div>
                  <span ref={clipDotRef} className="lp-vu-clip" title="Limiter" />
                </div>
              </div>
              <span ref={latBadgeRef} className="lp-mon-latency" />
            </div>
          )}
        </div>

        <div className="lp-fx-dock-right">
          <button
            type="button"
            className={`lp-pill ${printPedals ? "is-on" : ""}`}
            aria-pressed={printPedals}
            title="Bake FX into recorded loop tracks"
            onClick={onTogglePrint}
          >
            {printPedals ? "Print FX" : "Dry Rec"}
          </button>
          <button
            type="button"
            className={`lp-pill ${currentEnabled ? (isGuitar ? "is-guitar-on" : "is-vocal-on") : ""}`}
            aria-pressed={currentEnabled}
            onClick={() => (isGuitar ? onUpdateGuitar({ enabled: !guitarState.enabled }) : onUpdateVocal({ enabled: !vocalState.enabled }))}
          >
            {currentEnabled ? "ON" : "BYP"}
          </button>
          <button
            type="button"
            className="lp-pill"
            onClick={isGuitar ? onResetGuitar : onResetVocal}
          >
            Reset
          </button>
        </div>
      </div>

      {/* Active Rig: Guitar Effects (default) OR Vocal Effects */}
      {isGuitar ? (
        <section
          className={`lp-fx-rack-section is-guitar ${activeLiveRig === "guitar" && monitorSettings.mode !== "off" ? "is-live-rig" : ""}`}
          aria-label="Guitar Effects"
        >
          <div className="lp-pb-presets-inline" role="group" aria-label="Guitar effects presets">
            {PEDALBOARD_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="lp-tone-btn lp-guitar-preset-btn"
                title={preset.description}
                onClick={() => onApplyGuitarPreset(preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {/* Compact 4×2 Hardware Stompbox Grid */}
          <div className={`lp-stomp-grid ${!guitarState.enabled ? "is-bypassed" : ""}`}>
            <div className={`lp-stomp lp-stomp-comp ${guitarState.comp.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.comp}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.comp.on}
                onClick={() => onUpdateGuitar({ comp: { on: !guitarState.comp.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Comp</strong>
              </button>
              <Fader
                label="Amt"
                ariaLabel="Guitar compressor amount"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.comp.amount}
                readout={`${guitarState.comp.amount}%`}
                onChange={(v) => onUpdateGuitar({ comp: { on: true, amount: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-drive ${guitarState.drive.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.drive}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.drive.on}
                onClick={() => onUpdateGuitar({ drive: { on: !guitarState.drive.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Drive</strong>
                <span className="lp-stomp-tag">{guitarState.drive.type}</span>
              </button>
              <div className="lp-stomp-pill-rows">
                <div className="lp-div-pills" role="group" aria-label="Overdrive mode">
                  {DRIVE_TYPES.map((dt) => (
                    <button
                      key={dt.id}
                      type="button"
                      className={`lp-div-btn ${guitarState.drive.type === dt.id ? "is-on" : ""}`}
                      aria-pressed={guitarState.drive.type === dt.id}
                      onClick={() => onUpdateGuitar({ drive: { on: true, type: dt.id } })}
                    >
                      {dt.label}
                    </button>
                  ))}
                </div>
                <div className="lp-div-pills" role="group" aria-label="Speaker cabinet IR">
                  {CAB_TYPES.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      className={`lp-div-btn ${guitarState.drive.cab === c.id ? "is-on" : ""}`}
                      aria-pressed={guitarState.drive.cab === c.id}
                      title={c.hint}
                      onClick={() => onUpdateGuitar({ drive: { on: true, cab: c.id as CabType } })}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
              <Fader
                label="Gain"
                ariaLabel="Guitar drive gain"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.drive.gain}
                readout={`${guitarState.drive.gain}%`}
                onChange={(v) => onUpdateGuitar({ drive: { on: true, gain: v } })}
              />
              <Fader
                label="Tone"
                ariaLabel="Guitar drive tone"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.drive.tone}
                readout={`${guitarState.drive.tone}%`}
                onChange={(v) => onUpdateGuitar({ drive: { on: true, tone: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-wah ${guitarState.wah.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.wah}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.wah.on}
                onClick={() => onUpdateGuitar({ wah: { on: !guitarState.wah.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Auto-Wah</strong>
              </button>
              <Fader
                label="Depth"
                ariaLabel="Guitar auto-wah depth"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.wah.depth}
                readout={`${guitarState.wah.depth}%`}
                onChange={(v) => onUpdateGuitar({ wah: { on: true, depth: v } })}
              />
              <Fader
                label="Sens"
                ariaLabel="Guitar auto-wah sensitivity"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.wah.sensitivity}
                readout={`${guitarState.wah.sensitivity}%`}
                onChange={(v) => onUpdateGuitar({ wah: { on: true, sensitivity: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-phaser ${guitarState.phaser.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.phaser}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.phaser.on}
                onClick={() => onUpdateGuitar({ phaser: { on: !guitarState.phaser.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Phaser</strong>
              </button>
              <Fader
                label="Rate"
                ariaLabel="Guitar phaser rate"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.phaser.rate}
                readout={`${guitarState.phaser.rate}%`}
                onChange={(v) => onUpdateGuitar({ phaser: { on: true, rate: v } })}
              />
              <Fader
                label="Depth"
                ariaLabel="Guitar phaser depth"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.phaser.depth}
                readout={`${guitarState.phaser.depth}%`}
                onChange={(v) => onUpdateGuitar({ phaser: { on: true, depth: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-chorus ${guitarState.chorus.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.chorus}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.chorus.on}
                onClick={() => onUpdateGuitar({ chorus: { on: !guitarState.chorus.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Chorus</strong>
              </button>
              <Fader
                label="Depth"
                ariaLabel="Guitar chorus depth"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.chorus.depth}
                readout={`${guitarState.chorus.depth}%`}
                onChange={(v) => onUpdateGuitar({ chorus: { on: true, depth: v } })}
              />
              <Fader
                label="Rate"
                ariaLabel="Guitar chorus rate"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.chorus.rate}
                readout={`${guitarState.chorus.rate}%`}
                onChange={(v) => onUpdateGuitar({ chorus: { on: true, rate: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-tremolo ${guitarState.tremolo.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.tremolo}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.tremolo.on}
                onClick={() => onUpdateGuitar({ tremolo: { on: !guitarState.tremolo.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Tremolo</strong>
              </button>
              <Fader
                label="Depth"
                ariaLabel="Guitar tremolo depth"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.tremolo.depth}
                readout={`${guitarState.tremolo.depth}%`}
                onChange={(v) => onUpdateGuitar({ tremolo: { on: true, depth: v } })}
              />
              <Fader
                label="Rate"
                ariaLabel="Guitar tremolo rate"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.tremolo.rate}
                readout={`${guitarState.tremolo.rate}%`}
                onChange={(v) => onUpdateGuitar({ tremolo: { on: true, rate: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-delay ${guitarState.delay.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.delay}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.delay.on}
                onClick={() => onUpdateGuitar({ delay: { on: !guitarState.delay.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Delay</strong>
                <span className="lp-stomp-tag">{guitarState.delay.mode === "pingpong" ? "PP" : "TAPE"}</span>
              </button>
              <div className="lp-stomp-pill-rows">
                <div className="lp-div-pills" role="group" aria-label="Guitar delay mode">
                  {DELAY_MODES.map((dm) => (
                    <button
                      key={dm.id}
                      type="button"
                      className={`lp-div-btn ${guitarState.delay.mode === dm.id ? "is-on" : ""}`}
                      aria-pressed={guitarState.delay.mode === dm.id}
                      onClick={() => onUpdateGuitar({ delay: { on: true, mode: dm.id } })}
                    >
                      {dm.label}
                    </button>
                  ))}
                  {DELAY_DIVISIONS.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={`lp-div-btn ${guitarState.delay.div === d.id ? "is-on" : ""}`}
                      aria-pressed={guitarState.delay.div === d.id}
                      onClick={() => onUpdateGuitar({ delay: { on: true, div: d.id as DelayDivision } })}
                    >
                      {d.label}
                    </button>
                  ))}
                </div>
              </div>
              <Fader
                label="Mix"
                ariaLabel="Guitar delay mix"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.delay.mix}
                readout={`${guitarState.delay.mix}%`}
                onChange={(v) => onUpdateGuitar({ delay: { on: true, mix: v } })}
              />
              <Fader
                label="Fdbk"
                ariaLabel="Guitar delay feedback"
                className="lp-slider-fx"
                min={0}
                max={88}
                value={guitarState.delay.feedback}
                readout={`${guitarState.delay.feedback}%`}
                onChange={(v) => onUpdateGuitar({ delay: { on: true, feedback: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-reverb ${guitarState.reverb.on ? "is-on" : ""}`} title={PEDAL_DESCRIPTIONS.reverb}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={guitarState.reverb.on}
                onClick={() => onUpdateGuitar({ reverb: { on: !guitarState.reverb.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Reverb</strong>
                <span className="lp-stomp-tag">{guitarState.reverb.type}</span>
              </button>
              <div className="lp-div-pills" role="group" aria-label="Guitar reverb space">
                {REVERB_TYPES.map((rt) => (
                  <button
                    key={rt.id}
                    type="button"
                    className={`lp-div-btn ${guitarState.reverb.type === rt.id ? "is-on" : ""}`}
                    aria-pressed={guitarState.reverb.type === rt.id}
                    title={rt.hint}
                    onClick={() => onUpdateGuitar({ reverb: { on: true, type: rt.id } })}
                  >
                    {rt.label}
                  </button>
                ))}
              </div>
              <Fader
                label="Mix"
                ariaLabel="Guitar reverb mix"
                className="lp-slider-fx"
                min={0}
                max={100}
                value={guitarState.reverb.mix}
                readout={`${guitarState.reverb.mix}%`}
                onChange={(v) => onUpdateGuitar({ reverb: { on: true, mix: v } })}
              />
            </div>
          </div>

          <div className="lp-pb-eq" aria-label="Live amp tone EQ">
            <span className="lp-bay-title">EQ</span>
            <Fader
              label="Bass"
              ariaLabel="Live amp bass"
              className="lp-slider-fx"
              min={-10}
              max={10}
              step={0.5}
              value={guitarState.eq.bass}
              readout={formatDb(guitarState.eq.bass)}
              onChange={(v) => onUpdateGuitar({ eq: { bass: v } })}
              onReset={() => onUpdateGuitar({ eq: { bass: 0 } })}
            />
            <Fader
              label="Mid"
              ariaLabel="Live amp mid"
              className="lp-slider-fx"
              min={-10}
              max={10}
              step={0.5}
              value={guitarState.eq.mid}
              readout={formatDb(guitarState.eq.mid)}
              onChange={(v) => onUpdateGuitar({ eq: { mid: v } })}
              onReset={() => onUpdateGuitar({ eq: { mid: 0 } })}
            />
            <Fader
              label="Treble"
              ariaLabel="Live amp treble"
              className="lp-slider-fx"
              min={-10}
              max={10}
              step={0.5}
              value={guitarState.eq.treble}
              readout={formatDb(guitarState.eq.treble)}
              onChange={(v) => onUpdateGuitar({ eq: { treble: v } })}
              onReset={() => onUpdateGuitar({ eq: { treble: 0 } })}
            />
          </div>
        </section>
      ) : (
        <section
          className={`lp-fx-rack-section is-vocal ${activeLiveRig === "vocal" && monitorSettings.mode !== "off" ? "is-live-rig" : ""}`}
          aria-label="Vocal Effects"
        >
          <div className="lp-pb-presets-inline" role="group" aria-label="Vocal effects presets">
            {VOCAL_BOARD_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="lp-tone-btn lp-vocal-preset-btn"
                title={preset.description}
                onClick={() => onApplyVocalPreset(preset.id)}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {/* 3×2 Studio Vocal Modules */}
          <div className={`lp-vocal-grid ${!vocalState.enabled ? "is-bypassed" : ""}`}>
            <div className={`lp-stomp lp-stomp-vocal-sculpt ${vocalState.gate.on ? "is-on" : "is-always"}`} title={VOCAL_MODULE_DESCRIPTIONS.gate}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={vocalState.gate.on}
                onClick={() => onUpdateVocal({ gate: { on: !vocalState.gate.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Gate &amp; EQ</strong>
              </button>
              <Fader
                label="Gate"
                ariaLabel="Vocal noise gate threshold"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.gate.threshold}
                readout={vocalState.gate.on ? `${vocalState.gate.threshold}%` : "Off"}
                onChange={(v) => onUpdateVocal({ gate: { on: true, threshold: v } })}
              />
              <Fader
                label="Warm"
                ariaLabel="Vocal warmth"
                className="lp-slider-tune"
                min={-6}
                max={6}
                step={0.5}
                value={vocalState.tone.warmth}
                readout={formatDb(vocalState.tone.warmth)}
                onChange={(v) => onUpdateVocal({ tone: { warmth: v } })}
              />
              <Fader
                label="Pres"
                ariaLabel="Vocal presence"
                className="lp-slider-tune"
                min={-6}
                max={6}
                step={0.5}
                value={vocalState.tone.presence}
                readout={formatDb(vocalState.tone.presence)}
                onChange={(v) => onUpdateVocal({ tone: { presence: v } })}
              />
              <Fader
                label="Air"
                ariaLabel="Vocal air shelf"
                className="lp-slider-tune"
                min={0}
                max={10}
                step={0.5}
                value={vocalState.tone.air}
                readout={`+${vocalState.tone.air} dB`}
                onChange={(v) => onUpdateVocal({ tone: { air: v } })}
              />
              <Fader
                label="De-Ess"
                ariaLabel="Vocal de-esser"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.tone.deEss}
                readout={`${vocalState.tone.deEss}%`}
                onChange={(v) => onUpdateVocal({ tone: { deEss: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-vocal-comp ${vocalState.comp.on ? "is-on" : ""}`} title={VOCAL_MODULE_DESCRIPTIONS.comp}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={vocalState.comp.on}
                onClick={() => onUpdateVocal({ comp: { on: !vocalState.comp.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Comp</strong>
              </button>
              <Fader
                label="Level"
                ariaLabel="Vocal compressor amount"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.comp.amount}
                readout={`${vocalState.comp.amount}%`}
                onChange={(v) => onUpdateVocal({ comp: { on: true, amount: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-vocal-pitch ${vocalState.pitch.amount > 0 ? "is-on" : ""}`} title={VOCAL_MODULE_DESCRIPTIONS.pitch}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={vocalState.pitch.amount > 0}
                onClick={() => onUpdateVocal({ pitch: { amount: vocalState.pitch.amount > 0 ? 0 : 60 } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Pitch</strong>
                <span className="lp-stomp-tag">{vocalState.pitch.amount > 0 ? `${vocalState.pitch.amount}%` : "OFF"}</span>
              </button>
              <Fader
                label="Snap"
                ariaLabel="Vocal pitch correction amount"
                className="lp-slider-tune"
                min={0}
                max={100}
                step={5}
                value={vocalState.pitch.amount}
                readout={vocalState.pitch.amount === 0 ? "Off" : `${vocalState.pitch.amount}%`}
                onChange={(v) => onUpdateVocal({ pitch: { amount: v } })}
              />
              <div className="lp-vocal-pitch-selects">
                <select
                  className="lp-select"
                  aria-label="Vocal pitch scale"
                  value={vocalState.pitch.scale}
                  onChange={(e) => onUpdateVocal({ pitch: { scale: e.currentTarget.value as AutotuneScale } })}
                >
                  {AUTOTUNE_SCALES.map((s) => (
                    <option key={s.id} value={s.id}>{s.label}</option>
                  ))}
                </select>
                {vocalState.pitch.scale !== "chromatic" ? (
                  <select
                    className="lp-select"
                    aria-label="Vocal pitch key"
                    value={vocalState.pitch.key}
                    onChange={(e) => onUpdateVocal({ pitch: { key: Number(e.currentTarget.value) } })}
                  >
                    {AUTOTUNE_KEYS.map((k, idx) => (
                      <option key={k} value={idx}>{k}</option>
                    ))}
                  </select>
                ) : null}
              </div>
            </div>

            <div className={`lp-stomp lp-stomp-vocal-double ${vocalState.doubler.on ? "is-on" : ""}`} title={VOCAL_MODULE_DESCRIPTIONS.doubler}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={vocalState.doubler.on}
                onClick={() => onUpdateVocal({ doubler: { on: !vocalState.doubler.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Doubler</strong>
              </button>
              <Fader
                label="Mix"
                ariaLabel="Vocal doubler mix"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.doubler.mix}
                readout={`${vocalState.doubler.mix}%`}
                onChange={(v) => onUpdateVocal({ doubler: { on: true, mix: v } })}
              />
              <Fader
                label="Width"
                ariaLabel="Vocal doubler stereo width"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.doubler.width}
                readout={`${vocalState.doubler.width}%`}
                onChange={(v) => onUpdateVocal({ doubler: { on: true, width: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-vocal-warmth ${vocalState.warmthFx.on ? "is-on" : ""}`} title={VOCAL_MODULE_DESCRIPTIONS.warmth}>
              <button
                type="button"
                className="lp-stomp-head"
                aria-pressed={vocalState.warmthFx.on}
                onClick={() => onUpdateVocal({ warmthFx: { on: !vocalState.warmthFx.on } })}
              >
                <span className="lp-stomp-led" aria-hidden="true" />
                <strong>Preamp</strong>
                <span className="lp-stomp-tag">{vocalState.warmthFx.radio > 20 ? "LO-FI" : "TUBE"}</span>
              </button>
              <Fader
                label="Tube"
                ariaLabel="Vocal tube saturation"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.warmthFx.drive}
                readout={`${vocalState.warmthFx.drive}%`}
                onChange={(v) => onUpdateVocal({ warmthFx: { on: true, drive: v } })}
              />
              <Fader
                label="Radio"
                ariaLabel="Vocal radio filter"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.warmthFx.radio}
                readout={`${vocalState.warmthFx.radio}%`}
                onChange={(v) => onUpdateVocal({ warmthFx: { on: true, radio: v } })}
              />
            </div>

            <div className={`lp-stomp lp-stomp-vocal-space ${vocalState.delay.on || vocalState.reverb.on ? "is-on" : ""}`} title={VOCAL_MODULE_DESCRIPTIONS.space}>
              <div className="lp-stomp-dual-heads">
                <button
                  type="button"
                  className={`lp-stomp-head ${vocalState.delay.on ? "is-sub-on" : ""}`}
                  aria-pressed={vocalState.delay.on}
                  onClick={() => onUpdateVocal({ delay: { on: !vocalState.delay.on } })}
                >
                  <span className={`lp-stomp-led ${vocalState.delay.on ? "is-lit" : ""}`} aria-hidden="true" />
                  <strong>Echo</strong>
                </button>
                <button
                  type="button"
                  className={`lp-stomp-head ${vocalState.reverb.on ? "is-sub-on" : ""}`}
                  aria-pressed={vocalState.reverb.on}
                  onClick={() => onUpdateVocal({ reverb: { on: !vocalState.reverb.on } })}
                >
                  <span className={`lp-stomp-led ${vocalState.reverb.on ? "is-lit" : ""}`} aria-hidden="true" />
                  <strong>Reverb</strong>
                  <span className="lp-stomp-tag">{vocalState.reverb.type}</span>
                </button>
              </div>
              <div className="lp-stomp-pill-rows">
                <div className="lp-div-pills" role="group" aria-label="Vocal echo division">
                  {VOCAL_DELAY_DIVISIONS.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={`lp-div-btn ${vocalState.delay.div === d.id ? "is-on" : ""}`}
                      aria-pressed={vocalState.delay.div === d.id}
                      title={d.hint}
                      onClick={() => onUpdateVocal({ delay: { on: true, div: d.id as VocalDelayDivision } })}
                    >
                      {d.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className={`lp-div-btn ${vocalState.delay.pingPong ? "is-on" : ""}`}
                    aria-pressed={vocalState.delay.pingPong}
                    title="Stereo Ping-Pong"
                    onClick={() => onUpdateVocal({ delay: { on: true, pingPong: !vocalState.delay.pingPong } })}
                  >
                    PP
                  </button>
                </div>
                <div className="lp-div-pills" role="group" aria-label="Vocal reverb space">
                  {REVERB_TYPES.map((rt) => (
                    <button
                      key={rt.id}
                      type="button"
                      className={`lp-div-btn ${vocalState.reverb.type === rt.id ? "is-on" : ""}`}
                      aria-pressed={vocalState.reverb.type === rt.id}
                      title={rt.hint}
                      onClick={() => onUpdateVocal({ reverb: { on: true, type: rt.id } })}
                    >
                      {rt.label}
                    </button>
                  ))}
                </div>
              </div>
              <Fader
                label="Echo"
                ariaLabel="Vocal echo mix"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.delay.mix}
                readout={`${vocalState.delay.mix}%`}
                onChange={(v) => onUpdateVocal({ delay: { on: true, mix: v } })}
              />
              <Fader
                label="Reverb"
                ariaLabel="Vocal reverb mix"
                className="lp-slider-tune"
                min={0}
                max={100}
                value={vocalState.reverb.mix}
                readout={`${vocalState.reverb.mix}%`}
                onChange={(v) => onUpdateVocal({ reverb: { on: true, mix: v } })}
              />
              <Fader
                label="Pre"
                ariaLabel="Vocal reverb pre-delay"
                className="lp-slider-tune"
                min={0}
                max={80}
                step={2}
                value={vocalState.reverb.preDelayMs}
                readout={`${vocalState.reverb.preDelayMs}ms`}
                title="Reverb pre-delay"
                onChange={(v) => onUpdateVocal({ reverb: { on: true, preDelayMs: v } })}
              />
            </div>
          </div>
        </section>
      )}
    </section>
  );
});

/** Hardware Loop Library Drawer — browse, auto-resume, rename, star, duplicate, and manage saved loops. */
const LoopLibraryPanel = memo(function LoopLibraryPanel({
  sessions,
  activeSessionId,
  sessionName,
  sessionStarred,
  sessionSaveState,
  hasAnyLayers,
  busyRecording,
  bpm,
  beatsPerBar,
  partCount,
  layerCount,
  onRenameCurrent,
  onSaveNow,
  onSaveCopy,
  onNewSession,
  onLoadSession,
  onRenameSession,
  onToggleStar,
  onDuplicateSession,
  onDeleteSession,
  onClose,
}: {
  sessions: LoopSessionSummary[];
  activeSessionId: string | null;
  sessionName: string;
  sessionStarred: boolean;
  sessionSaveState: SessionSaveState;
  hasAnyLayers: boolean;
  busyRecording: boolean;
  bpm: number;
  beatsPerBar: number;
  partCount: number;
  layerCount: number;
  onRenameCurrent(name: string): void;
  onSaveNow(): void;
  onSaveCopy(): void;
  onNewSession(): void;
  onLoadSession(sessionId: string): void;
  onRenameSession(sessionId: string, name: string): void;
  onToggleStar(sessionId: string): void;
  onDuplicateSession(sessionId: string): void;
  onDeleteSession(sessionId: string): void;
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const [starredOnly, setStarredOnly] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const totalBytes = useMemo(() => sessions.reduce((sum, s) => sum + s.byteSize, 0), [sessions]);
  const starredCount = useMemo(() => sessions.filter((s) => s.starred).length, [sessions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return sessions.filter((s) => {
      if (starredOnly && !s.starred) return false;
      if (!q) return true;
      if (s.name.toLowerCase().includes(q)) return true;
      if (`${s.bpm}`.includes(q)) return true;
      if (s.partNames.some((pn) => pn.toLowerCase().includes(q))) return true;
      return false;
    });
  }, [sessions, query, starredOnly]);

  const beginEdit = (item: LoopSessionSummary) => {
    setConfirmDeleteId(null);
    setEditingId(item.id);
    setEditDraft(item.name);
  };

  const commitEdit = () => {
    if (!editingId) return;
    onRenameSession(editingId, editDraft);
    setEditingId(null);
  };

  const saveBadgeLabel =
    sessionSaveState === "saving"
      ? "Saving…"
      : sessionSaveState === "saved"
        ? "Saved"
        : sessionSaveState === "error"
          ? "Storage full"
          : "Unsaved";

  return (
    <section className="lp-library-panel" data-pool="calm" aria-label="Loop library">
      <div className="lp-lib-head">
        <div className="lp-lib-head-left">
          <span className={`lp-bay-led ${sessions.length > 0 ? "is-lit" : ""}`} aria-hidden="true" />
          <span className="lp-bay-title">LOOP LIBRARY</span>
          <span className="lp-mon-status-chip">
            {sessions.length} {sessions.length === 1 ? "loop" : "loops"}
            {totalBytes > 0 ? ` · ${formatLoopBytes(totalBytes)}` : ""}
          </span>
        </div>

        <div className="lp-lib-head-tools">
          <div className="lp-lib-search-wrap">
            <Glyph name="search" size={12} />
            <input
              type="search"
              className="lp-lib-search"
              aria-label="Search saved loops"
              placeholder="Search…"
              value={query}
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </div>

          <div className="lp-seg-group" role="group" aria-label="Filter saved loops">
            <button
              type="button"
              className={`lp-seg-btn ${!starredOnly ? "is-on" : ""}`}
              aria-pressed={!starredOnly}
              onClick={() => setStarredOnly(false)}
            >
              All
            </button>
            <button
              type="button"
              className={`lp-seg-btn ${starredOnly ? "is-guitar-on" : ""}`}
              aria-pressed={starredOnly}
              title="Show starred loops only"
              onClick={() => setStarredOnly(true)}
            >
              ★{starredCount > 0 ? ` ${starredCount}` : ""}
            </button>
          </div>

          <button
            type="button"
            className="lp-pill lp-lib-new-btn"
            disabled={busyRecording}
            title="Start a blank loop workspace (current loop stays saved)"
            onClick={onNewSession}
          >
            <Glyph name="plus" size={11} />
            <span>New Loop</span>
          </button>

          {hasAnyLayers ? (
            <button
              type="button"
              className="lp-pill"
              disabled={busyRecording}
              title="Save a separate copy of the active loop"
              onClick={onSaveCopy}
            >
              <Glyph name="copy" size={11} />
              <span>Save Copy</span>
            </button>
          ) : null}

          <button
            type="button"
            className="lp-mini-btn"
            aria-label="Close loop library"
            title="Close Library (Esc)"
            onClick={onClose}
          >
            <Glyph name="close" size={11} />
          </button>
        </div>
      </div>

      {hasAnyLayers || activeSessionId ? (
        <div className="lp-lib-active-bar" aria-label="Active loop session">
          {activeSessionId ? (
            <button
              type="button"
              className={`lp-lib-star-btn ${sessionStarred ? "is-starred" : ""}`}
              aria-pressed={sessionStarred}
              aria-label={sessionStarred ? "Unstar active loop" : "Star active loop"}
              title={sessionStarred ? "Unstar" : "Pin to top"}
              onClick={() => onToggleStar(activeSessionId)}
            >
              {sessionStarred ? "★" : "☆"}
            </button>
          ) : (
            <span className="lp-bay-title">NOW</span>
          )}
          <input
            type="text"
            className="lp-lib-title-input"
            aria-label="Current loop session name"
            placeholder="Name this loop…"
            maxLength={48}
            value={sessionName}
            onChange={(e) => onRenameCurrent(e.currentTarget.value)}
            onBlur={onSaveNow}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.currentTarget.blur();
              }
            }}
          />
          <span className="lp-lib-active-meta">
            {bpm} BPM · {beatsPerBar}/4 · {partCount}p · {layerCount}t
          </span>
          <span className={`lp-mon-status-chip lp-save-chip is-${sessionSaveState}`}>
            {saveBadgeLabel}
          </span>
          {hasAnyLayers && sessionSaveState !== "saved" ? (
            <button type="button" className="lp-mini-btn lp-lib-save-now" title="Save now" onClick={onSaveNow}>
              <Glyph name="check" size={11} />
            </button>
          ) : null}
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <div className="lp-lib-empty" role="status">
          {sessions.length === 0
            ? "No saved loops yet — recorded loops auto-save here."
            : "No matching loops."}
        </div>
      ) : (
        <div className="lp-lib-grid" role="list" aria-label="Saved loop sessions">
          {filtered.map((item) => {
            const isLoaded = item.id === activeSessionId;
            const isEditing = editingId === item.id;
            const isConfirmingDel = confirmDeleteId === item.id;

            return (
              <article
                key={item.id}
                role="listitem"
                className={`lp-lib-card ${isLoaded ? "is-loaded" : ""} ${item.starred ? "is-starred" : ""}`}
              >
                <div className="lp-lib-card-top">
                  <button
                    type="button"
                    className={`lp-lib-star-btn ${item.starred ? "is-starred" : ""}`}
                    aria-pressed={item.starred}
                    aria-label={item.starred ? `Unstar ${item.name}` : `Star ${item.name}`}
                    title={item.starred ? "Unstar" : "Pin to top"}
                    onClick={() => onToggleStar(item.id)}
                  >
                    {item.starred ? "★" : "☆"}
                  </button>

                  {isEditing ? (
                    <input
                      type="text"
                      className="lp-lib-card-rename"
                      aria-label={`Rename ${item.name}`}
                      maxLength={48}
                      autoFocus
                      value={editDraft}
                      onChange={(e) => setEditDraft(e.currentTarget.value)}
                      onBlur={commitEdit}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") commitEdit();
                        else if (e.key === "Escape") {
                          e.stopPropagation();
                          setEditingId(null);
                        }
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="lp-lib-card-title-btn"
                      disabled={busyRecording}
                      aria-label={`Load ${item.name}`}
                      title={isLoaded ? "Currently loaded" : `Load "${item.name}"`}
                      onClick={() => onLoadSession(item.id)}
                    >
                      <span className="lp-lib-card-name">{item.name}</span>
                      {isLoaded ? <span className="lp-part-badge is-live">LOADED</span> : null}
                    </button>
                  )}
                </div>

                <div className="lp-lib-card-specs">
                  <span>{item.bpm} BPM</span>
                  <span>{item.beatsPerBar}/4</span>
                  <span>{item.partCount}p · {item.layerCount}t</span>
                  <span>{formatLoopBytes(item.byteSize)}</span>
                  <span className="lp-lib-card-age">{formatLoopAge(item.updatedAt)}</span>
                </div>

                {item.partNames.length > 0 ? (
                  <div className="lp-lib-part-chips">
                    {item.partNames.slice(0, 4).map((pn, idx) => (
                      <span key={`${item.id}-p-${idx}`} className="lp-lib-part-chip">{pn}</span>
                    ))}
                    {item.partPlayMode === "chain" ? (
                      <span className="lp-lib-part-chip is-chain">CHAIN</span>
                    ) : null}
                  </div>
                ) : null}

                <div className="lp-lib-card-actions">
                  {isConfirmingDel ? (
                    <div className="lp-lib-del-confirm" role="group" aria-label={`Confirm delete ${item.name}`}>
                      <span className="lp-lib-del-prompt">Delete?</span>
                      <button
                        type="button"
                        className="lp-lib-act-btn is-danger"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          onDeleteSession(item.id);
                        }}
                      >
                        Yes
                      </button>
                      <button
                        type="button"
                        className="lp-lib-act-btn"
                        onClick={() => setConfirmDeleteId(null)}
                      >
                        No
                      </button>
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`lp-lib-act-btn ${isLoaded ? "is-loaded-btn" : "is-primary"}`}
                        disabled={busyRecording || isLoaded}
                        onClick={() => onLoadSession(item.id)}
                      >
                        {isLoaded ? "Active" : "Load"}
                      </button>
                      <button
                        type="button"
                        className="lp-lib-act-btn"
                        aria-label={`Rename ${item.name}`}
                        title="Rename loop"
                        onClick={() => beginEdit(item)}
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        className="lp-lib-act-btn"
                        aria-label={`Duplicate ${item.name}`}
                        title="Duplicate loop"
                        onClick={() => onDuplicateSession(item.id)}
                      >
                        Copy
                      </button>
                      <button
                        type="button"
                        className="lp-mini-btn lp-mini-del"
                        aria-label={`Delete ${item.name}`}
                        title="Delete loop"
                        onClick={() => {
                          setEditingId(null);
                          setConfirmDeleteId(item.id);
                        }}
                      >
                        <Glyph name="close" size={11} />
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
});

/** Looper instrument room — can mount standalone (`LooperView`) or inside `SongCoach`. */
export function LooperRoom({ input, onClose, initialBpm = 92 }: LooperRoomProps) {
  const looper = useLooper(input, initialBpm, true);
  const outputs = useOutputs();
  const render = useRoomRender();
  const [pad, setPad] = useState<0 | null>(null);
  const [syncOpen, setSyncOpen] = useState(false);
  // Show Guitar FX rack immediately on entry so players can dial tone + drums before looping!
  const [pedalsOpen, setPedalsOpen] = useState(true);
  const [rigTab, setRigTab] = useState<FxRigTab>("guitar");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [micTipDismissed, setMicTipDismissed] = useState(false);
  const [tempoDraft, setTempoDraft] = useState<string | null>(null);
  const [barsDraft, setBarsDraft] = useState<string | null>(null);
  const [switchLedLit, setSwitchLedLit] = useState(false);
  const taps = useRef<number[]>([]);
  const roomRef = useRef<HTMLElement>(null);

  const selectRigTab = useCallback(
    (tab: FxRigTab) => {
      setRigTab(tab);
      setPedalsOpen(true);
      if (looper.monitorSettings.rigTarget !== tab) {
        looper.updateMonitor({ rigTarget: tab });
      }
    },
    [looper],
  );

  const arcRef = useRef<SVGCircleElement>(null);
  const needleRef = useRef<SVGGElement>(null);
  const dialReadoutRef = useRef<HTMLDivElement>(null);
  const strumRingRef = useRef<SVGCircleElement>(null);
  const quickMeterRef = useRef<HTMLSpanElement>(null);
  const cursorsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    looper.setMonitorOutputId(outputs.id);
  }, [outputs.id, looper.setMonitorOutputId]); // eslint-disable-line react-hooks/exhaustive-deps -- sync output id only

  const registerCursor = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) cursorsRef.current.set(id, el);
    else cursorsRef.current.delete(id);
  }, []);

  useEffect(() => {
    if (looper.switchFlashSerial === 0) return;
    setSwitchLedLit(true);
    const id = window.setTimeout(() => setSwitchLedLit(false), 420);
    return () => window.clearTimeout(id);
  }, [looper.switchFlashSerial]);

  const ring = useSummon(input, pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing", () => setPad(0));

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const p = looper.getPhase();
      const frac = p.playing && !p.countingIn ? p.phase : 0;
      if (arcRef.current) arcRef.current.style.strokeDashoffset = `${(RING_C * (1 - frac)).toFixed(2)}`;
      if (needleRef.current) needleRef.current.style.transform = `rotate(${(frac * 360).toFixed(2)}deg)`;
      if (quickMeterRef.current) {
        const m = looper.getMonitorMeters();
        const lvl = m.state === "active" ? m.output : m.input;
        quickMeterRef.current.style.transform = `scaleX(${Math.max(0.04, lvl).toFixed(3)})`;
      }
      if (dialReadoutRef.current) {
        const take = looper.getTakeProgress();
        if (looper.phase === "count-in" || p.countingIn) {
          dialReadoutRef.current.textContent = `${p.countInBeat + 1}`;
        } else if (looper.pendingCut) {
          dialReadoutRef.current.textContent = `Bar ${looper.pendingCut.targetBars}…`;
        } else if (take && looper.phase === "recording") {
          dialReadoutRef.current.textContent = `${take.bar}.${take.beat}`;
        } else if (take && looper.phase === "overdubbing") {
          dialReadoutRef.current.textContent =
            take.cycle > 1 ? `×${take.cycle} · ${take.bar}.${take.beat}` : `${take.bar}.${take.beat}`;
        } else if (looper.phase === "armed-overdub" && p.playing) {
          const rem = Math.max(1, looper.totalBeats - p.beatInLoop);
          dialReadoutRef.current.textContent = `−${rem}`;
        } else if (looper.drumsPlaying && looper.phase === "empty") {
          dialReadoutRef.current.textContent = `Beat ${p.beatInBar + 1}`;
        } else if (p.playing) {
          dialReadoutRef.current.textContent = `${p.barIndex + 1}.${p.beatInBar + 1}`;
        } else if (looper.phase === "armed-strum") {
          dialReadoutRef.current.textContent = "Play…";
        } else if (looper.phase === "calibrating" && looper.calibration) {
          dialReadoutRef.current.textContent = `${looper.calibration.beatsPlayed}/${looper.calibration.totalBeats}`;
        } else if (looper.layers.length > 0) {
          dialReadoutRef.current.textContent = `${looper.activeBars}b`;
        } else {
          dialReadoutRef.current.textContent =
            looper.barChoice === "free" ? "Dynamic" : `${looper.barChoice} ${looper.barChoice === 1 ? "bar" : "bars"}`;
        }
      }
      if (strumRingRef.current) {
        const lvl = looper.phase === "armed-strum" ? looper.getInputLevel() : 0;
        strumRingRef.current.style.opacity = looper.phase === "armed-strum" ? `${0.2 + lvl * 0.7}` : "0";
        strumRingRef.current.setAttribute("r", `${(RING_R - 14 + lvl * 12).toFixed(1)}`);
      }
      for (const el of cursorsRef.current.values()) {
        el.style.left = `${(frac * 100).toFixed(2)}%`;
        el.style.opacity = p.playing && !p.countingIn ? "1" : "0";
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [looper]);

  const chooseOutput = useCallback(
    (id: string) => {
      looper.setMonitorOutputId(id);
      void outputs.choose(id);
    },
    [looper, outputs],
  );

  const keyState = useRef({ pad, syncOpen, pedalsOpen, libraryOpen, onClose, looper });
  keyState.current = { pad, syncOpen, pedalsOpen, libraryOpen, onClose, looper };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // A slider keeps focus after a drag; it must not swallow the shortcuts the way a text field does.
      const inField = target?.tagName === "SELECT" || isTextEntryTarget(target);
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        if (keyState.current.pad !== null) setPad(null);
        else if (keyState.current.libraryOpen) setLibraryOpen(false);
        else if (keyState.current.syncOpen) setSyncOpen(false);
        else if (keyState.current.looper.phase === "calibrating") keyState.current.looper.cancelCalibration();
        else keyState.current.onClose();
        return;
      }
      if (keyState.current.pad !== null) return;
      if (isSpaceKey(event)) {
        if (claimSpace(event)) keyState.current.looper.pedalPress();
        return;
      }
      if (inField || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "s" || event.key === "S") {
        event.preventDefault();
        keyState.current.looper.togglePlayStop();
      } else if (event.key === "d" || event.key === "D") {
        event.preventDefault();
        keyState.current.looper.toggleDrums();
      } else if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        keyState.current.looper.startNewPart();
      } else if (event.key === "x" || event.key === "X") {
        const recorded = keyState.current.looper.parts.filter((pt) => pt.hasAudio).length;
        if (recorded >= 2) {
          event.preventDefault();
          keyState.current.looper.setPartPlayMode(keyState.current.looper.partPlayMode === "chain" ? "loop-part" : "chain");
        }
      } else if (event.key === "o" || event.key === "O") {
        event.preventDefault();
        keyState.current.looper.endTakeAtBar();
      } else if (event.key === "u" || event.key === "U") {
        event.preventDefault();
        keyState.current.looper.undoLayer();
      } else if (event.key === "r" || event.key === "R") {
        event.preventDefault();
        keyState.current.looper.restoreRemoved();
      } else if (event.key === "l" || event.key === "L") {
        event.preventDefault();
        setLibraryOpen((v) => !v);
      } else if (event.key === "a" || event.key === "A" || event.key === "b" || event.key === "B" || event.key === "c" || event.key === "C") {
        const letter = event.key.toUpperCase();
        const match = keyState.current.looper.parts.find((pt) => pt.label === letter);
        if (match) {
          event.preventDefault();
          keyState.current.looper.selectPart(match.id);
        }
      } else if (event.key >= "1" && event.key <= "6") {
        const idx = Number(event.key) - 1;
        const layer = keyState.current.looper.layers[idx];
        if (layer) {
          event.preventDefault();
          keyState.current.looper.updateLayer(layer.id, { muted: !layer.muted });
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const tempoLocked = looper.hasAnyLayers || looper.phase === "recording" || looper.phase === "count-in";
  const barsLocked = looper.layers.length > 0 || looper.phase === "recording" || looper.phase === "count-in";
  const activePart = looper.parts.find((p) => p.id === looper.activePartId) ?? looper.parts[0];
  const drumsActiveNow =
    looper.drumsPlaying || (looper.phase === "playing" && looper.groove !== "off" && !looper.grooveMuted);
  const drumsButtonLabel =
    looper.phase === "empty"
      ? looper.drumsPlaying ? "Stop Drums" : "Start Drums"
      : looper.grooveMuted || looper.groove === "off" ? "Drums Off" : "Drums On";

  const editTempo = (text: string) => {
    if (tempoLocked) return;
    setTempoDraft(text);
    const val = Number(text);
    if (text.trim() && Number.isInteger(val) && val >= MIN_TOOL_BPM && val <= MAX_TOOL_BPM) {
      looper.setBpm(val);
      taps.current = [];
    }
  };
  const commitTempo = () => {
    if (tempoDraft === null) return;
    if (tempoDraft.trim() && Number.isFinite(Number(tempoDraft))) looper.setBpm(clampToolBpm(Number(tempoDraft)));
    setTempoDraft(null);
  };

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

  const tap = () => {
    if (tempoLocked) return;
    const res = tapTempo(taps.current, performance.now());
    taps.current = res.taps;
    if (res.bpm !== null) looper.setBpm(res.bpm);
  };

  // An open take is closed by Space; a fixed-length first take closes itself, so there Space cancels it.
  const openTake = looper.phase === "recording" && Boolean(looper.getTakeProgress()?.dynamic);
  const primaryLabel = (() => {
    if (looper.pendingCut) return `Bar ${looper.pendingCut.targetBars}…`;
    switch (looper.phase) {
      case "empty":
        return looper.startMode === "on-strum" ? "Arm" : "Rec";
      case "armed-strum":
        return "Armed…";
      case "count-in":
        return "Count…";
      case "recording":
        return openTake ? "Loop" : "Cancel";
      case "playing":
        return "Overdub";
      case "armed-overdub":
        return "Cancel";
      case "overdubbing":
        return "Lock";
      case "stopped":
        return "Play";
      case "calibrating":
        return "Sync…";
    }
  })();

  const dialSubLabel = (() => {
    if (looper.pendingCut) return "Beat 1";
    switch (looper.phase) {
      case "empty":
        return looper.drumsPlaying ? "Beat 1 punch" : `${looper.bpm} · ${looper.beatsPerBar}/4`;
      case "armed-strum":
        return "Strum";
      case "count-in":
        return "Beat 1";
      case "recording":
        return openTake ? "Space to loop" : `Loops after ${looper.activeBars}b`;
      case "playing":
        return `${looper.layers.length} trk`;
      case "armed-overdub":
        return "Beat 1";
      case "overdubbing":
        return "Space to lock";
      case "stopped":
        return "Paused";
      case "calibrating":
        return "Pluck clicks";
    }
  })();

  const listening = input.status === "listening" && !input.paused;
  const activeTrackSettings = listening
    ? (input.stream?.()?.getAudioTracks?.()?.[0]?.getSettings?.() as (MediaTrackSettings & { voiceIsolation?: boolean }) | undefined)
    : undefined;
  const browserDspActive = Boolean(
    activeTrackSettings?.voiceIsolation ||
    activeTrackSettings?.noiseSuppression ||
    activeTrackSettings?.echoCancellation ||
    activeTrackSettings?.autoGainControl,
  );
  const showMicAudioTip = !micTipDismissed && listening && (looper.switchInputKind === "mic" || browserDspActive);
  const inputText = input.status === "starting"
    ? "Opening…"
    : input.paused
      ? "Paused"
      : listening
        ? looper.activeLiveRig === "vocal" ? "Mic live" : "Guitar live"
        : input.status === "error"
          ? "Reconnect"
          : "Input off";

  const guitarFxCount = countActivePedals(looper.pedalboard);
  const vocalFxCount = countActiveVocalModules(looper.vocalboard);
  const activeFxBadgeCount = rigTab === "guitar" ? guitarFxCount : vocalFxCount;

  const padRows: PadRow[] = [
    { label: "Back to looper" },
    { label: primaryLabel, value: "Space" },
    { label: looper.phase === "playing" ? "Pause loop" : "Play loop", value: "S" },
    { label: "Undo last layer", value: looper.canUndo ? `${looper.layers.length}` : "none" },
    { label: "Drums", value: drumsActiveNow ? looper.groove : "off" },
    { label: "New Song Part", value: "N" },
    { label: "Return to practice" },
  ];
  const padFire = [
    () => setPad(null),
    () => { looper.pedalPress(); setPad(null); },
    () => { looper.togglePlayStop(); setPad(null); },
    () => { looper.undoLayer(); setPad(null); },
    () => { looper.toggleDrums(); setPad(null); },
    () => { looper.startNewPart(); setPad(null); },
    onClose,
  ];

  const totalTicks = Math.max(4, Math.min(32, looper.totalBeats));
  const beatTicks = useMemo(() => {
    return Array.from({ length: totalTicks }, (_, i) => {
      const frac = i / totalTicks;
      const isBar = i % looper.beatsPerBar === 0;
      const isFirst = i === 0;
      const [x1, y1] = polar(134, 134, isFirst ? RING_R - 14 : isBar ? RING_R - 10 : RING_R - 6, frac);
      const [x2, y2] = polar(134, 134, isFirst ? RING_R + 12 : isBar ? RING_R + 9 : RING_R + 6, frac);
      return { i, x1, y1, x2, y2, isBar, isFirst };
    });
  }, [totalTicks, looper.beatsPerBar]);

  return (
    <main
      ref={roomRef}
      tabIndex={-1}
      className={`ss guitar-tools instrument-room looper-room is-looper phase-${looper.phase} ${looper.pendingCut ? "is-count-out" : ""}`}
      role="dialog"
      aria-modal="true"
      aria-label="Guitar looper"
    >
      <PracticeAtmosphere
        input={input}
        warmth={looper.phase === "playing" ? 0.9 : looper.phase === "recording" || looper.phase === "overdubbing" ? 0.72 : 0.35}
        flow={looper.phase === "playing" ? 0.85 : undefined}
        playing={listening && pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing"}
        beat={looper.beat}
        bpm={looper.bpm}
      />

      <div className="guitar-tools-flow looper-flow" aria-hidden={pad !== null || undefined} style={{ visibility: pad !== null ? "hidden" : undefined }}>
        {/* 1. Single-Row Hardware Clock, Drums & Bars Strip */}
        <section className="lp-setup-rail lp-top-bar" data-pool="calm" aria-label="Loop settings">
          <div className="lp-bay lp-top-left">
            <button
              type="button"
              className={`lp-icon-btn lp-sync-pill ${syncOpen ? "is-panel-open" : ""}`}
              aria-expanded={syncOpen}
              aria-label="Setup, I/O and sync calibration"
              title={`Setup, I/O & Sync (${looper.roundTripMs}ms)`}
              onClick={() => setSyncOpen((v) => !v)}
            >
              <Glyph name="gear" size={14} />
            </button>

            <div className={`lp-top-drums ${drumsActiveNow ? "is-active" : ""}`} role="group" aria-label="Drums and groove">
              <button
                type="button"
                className={`lp-drums-btn ${drumsActiveNow ? "is-on" : ""}`}
                aria-pressed={drumsActiveNow}
                aria-label={drumsButtonLabel}
                disabled={looper.phase === "calibrating"}
                title={`${drumsButtonLabel} (D)`}
                onClick={looper.toggleDrums}
              >
                <span className="lp-drums-pad-icon" aria-hidden="true">{drumsActiveNow ? "■" : "▶"}</span>
                <span>Drums</span>
                <kbd>D</kbd>
              </button>
              <div className="lp-seg-group lp-drum-style-seg" role="group" aria-label="Groove style">
                {GROOVE_STYLES.map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className={`lp-seg-btn ${looper.groove === g.id && !looper.grooveMuted ? "is-on" : ""}`}
                    aria-pressed={looper.groove === g.id && !looper.grooveMuted}
                    onClick={() => looper.setGroove(g.id)}
                  >
                    {g.label}
                  </button>
                ))}
              </div>
              <input
                type="range"
                className="lp-inline-mon-vol lp-inline-drum-vol"
                aria-label="Drum groove volume"
                title={`Drums ${Math.round(looper.grooveGain * 100)}%`}
                min={0}
                max={100}
                value={Math.round(looper.grooveGain * 100)}
                style={{ "--pct": `${Math.round(looper.grooveGain * 100)}%` } as CSSProperties}
                onChange={(e) => looper.setGrooveGain(Number(e.currentTarget.value) / 100)}
              />
            </div>
          </div>

          <div className="lp-bay lp-tempo-group">
            <button type="button" className="lp-step-btn" disabled={tempoLocked} aria-label="Slower" onClick={() => looper.setBpm(looper.bpm - 4)}>−</button>
            <input
              className="lp-bpm-input"
              type="number"
              aria-label="Tempo in BPM"
              min={MIN_TOOL_BPM}
              max={MAX_TOOL_BPM}
              disabled={tempoLocked}
              value={tempoDraft ?? looper.bpm}
              onChange={(e) => editTempo(e.currentTarget.value)}
              onBlur={commitTempo}
              onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
            />
            <button type="button" className="lp-step-btn" disabled={tempoLocked} aria-label="Faster" onClick={() => looper.setBpm(looper.bpm + 4)}>+</button>
            <button type="button" className="lp-pill" disabled={tempoLocked} onClick={tap}>Tap</button>
            <select
              className="lp-select"
              aria-label="Beats per bar"
              title="Time signature"
              disabled={tempoLocked}
              value={looper.beatsPerBar}
              onChange={(e) => looper.setBeatsPerBar(Number(e.currentTarget.value))}
            >
              {METERS.map((m) => <option key={m} value={m}>{m}/4</option>)}
            </select>
          </div>

          <div className="lp-bay lp-bars-rail" role="group" aria-label="Loop length in bars">
            <div className="lp-seg-group">
              {BAR_CHOICES.map((choice: BarChoice) => (
                <button
                  key={String(choice)}
                  type="button"
                  className={`lp-seg-btn ${looper.barChoice === choice ? "is-on" : ""}`}
                  disabled={barsLocked}
                  aria-pressed={looper.barChoice === choice}
                  onClick={() => looper.setBarChoice(choice)}
                >
                  {choice === "free" ? "Dyn" : choice}
                </button>
              ))}
            </div>
          </div>

          <div className="lp-bay lp-tools-group">
            <button
              type="button"
              className={`lp-pill lp-library-pill ${libraryOpen ? "is-panel-open" : looper.activeSessionId ? "is-on" : ""}`}
              aria-expanded={libraryOpen}
              title="Saved Loop Library (L)"
              onClick={() => setLibraryOpen((v) => !v)}
            >
              <Glyph name="library" size={12} />
              <span>{looper.librarySessions.length > 0 ? `Library · ${looper.librarySessions.length}` : "Library"}</span>
              {looper.hasAnyLayers ? (
                <span className={`lp-lib-save-dot is-${looper.sessionSaveState}`} aria-hidden="true" />
              ) : null}
            </button>

            <button
              type="button"
              className="lp-pill"
              disabled={!looper.hasAnyLayers}
              onClick={looper.exportWav}
              title={looper.partPlayMode === "chain" ? "Export chained song WAV" : "Export loop WAV"}
            >
              <Glyph name="download" size={12} />
              <span>WAV</span>
            </button>
          </div>
        </section>

        {/* 2. Main Hardware Deck: [Left I/O Rail] | [Center Workbench: Tracks + Guitar FX] | [Right Looper Turret] */}
        <section className="lp-deck-grid" aria-label="Looper control console">
          {/* LEFT VERTICAL I/O & RIG RAIL */}
          <aside className="lp-io-rail" data-pool="calm" aria-label="Quick headphone monitor">
            <button
              type="button"
              className={`lp-rail-btn lp-rail-mon ${
                looper.monitorMode !== "off"
                  ? looper.switchInputKind === "mic"
                    ? "is-warn-on"
                    : "is-on"
                  : ""
              }`}
              aria-pressed={looper.monitorMode !== "off"}
              aria-label={looper.monitorMode === "off" ? "Enable Live Monitor" : "Turn Off Monitor"}
              title={looper.monitorMode === "off" ? "Monitor Off — click for Live headphones" : `Monitor ${looper.monitorMode.toUpperCase()} — click to mute`}
              onClick={() => looper.setMonitorMode(looper.monitorMode === "off" ? "live" : "off")}
            >
              <span className={`lp-mon-dot is-${looper.monitorRuntimeState}`} aria-hidden="true" />
              <Glyph name={looper.monitorMode === "off" ? "volumeMute" : "volume"} size={15} />
              <span>{looper.monitorMode === "off" ? "MON" : looper.monitorMode === "rec" ? "REC" : "LIVE"}</span>
            </button>

            {looper.monitorMode !== "off" ? (
              <div className="lp-rail-vol-box">
                <span className="lp-quick-vu" aria-hidden="true">
                  <span ref={quickMeterRef} className="lp-quick-vu-fill" />
                </span>
                <input
                  type="range"
                  className="lp-inline-mon-vol lp-rail-slider"
                  aria-label="Quick monitor volume"
                  title={`Monitor ${Math.round(looper.monitorSettings.level * 100)}%`}
                  min={0}
                  max={150}
                  value={Math.round(looper.monitorSettings.level * 100)}
                  style={{ "--pct": `${Math.round((looper.monitorSettings.level / 1.5) * 100)}%` } as CSSProperties}
                  onChange={(e) => looper.updateMonitor({ level: Number(e.currentTarget.value) / 100 })}
                />
              </div>
            ) : null}

            <div className="lp-rail-divider" aria-hidden="true" />

            <button
              type="button"
              className={`lp-rail-btn ${pedalsOpen && rigTab === "guitar" ? "is-guitar-on" : ""}`}
              aria-pressed={pedalsOpen && rigTab === "guitar"}
              title="Guitar FX"
              onClick={() => selectRigTab("guitar")}
            >
              <Glyph name="tools" size={14} />
              <span>GTR</span>
              {guitarFxCount > 0 ? <em className="lp-rail-badge">{guitarFxCount}</em> : null}
            </button>

            <button
              type="button"
              className={`lp-rail-btn ${pedalsOpen && rigTab === "vocal" ? "is-vocal-on" : ""}`}
              aria-pressed={pedalsOpen && rigTab === "vocal"}
              title="Vocal FX"
              onClick={() => selectRigTab("vocal")}
            >
              <Glyph name="mic" size={14} />
              <span>VOC</span>
              {vocalFxCount > 0 ? <em className="lp-rail-badge">{vocalFxCount}</em> : null}
            </button>

            <button
              type="button"
              className={`lp-rail-btn lp-pedals-pill ${pedalsOpen ? "is-on" : ""}`}
              aria-expanded={pedalsOpen}
              title={pedalsOpen ? "Hide FX rack" : "Show FX rack"}
              onClick={() => setPedalsOpen((v) => !v)}
            >
              <span>FX</span>
              {activeFxBadgeCount > 0 ? <em className="lp-rail-badge">{activeFxBadgeCount}</em> : null}
            </button>
          </aside>

          {/* CENTER MAIN WORKBENCH: Drawers + Tracks + Default-Open Guitar FX */}
          <div className="lp-workbench">
            {/* Compact Setup & I/O Drawer (only when gear icon is open) */}
            {syncOpen ? (
              <section className="lp-sync-panel" data-pool="calm" aria-label="Sync calibration and looper feel">
                <div className="lp-sync-row">
                  <div className="lp-sync-title">
                    <span className="lp-bay-title">SETUP &amp; I/O</span>
                    <span className="lp-mon-status-chip">
                      {looper.roundTripMs}ms · {looper.latencyCalibrated ? "Calibrated" : "Est"}
                    </span>
                  </div>
                  <div className="lp-sync-row-actions">
                    {looper.phase === "calibrating" ? (
                      <button type="button" className="lp-pill is-danger" onClick={looper.cancelCalibration}>
                        Cancel
                      </button>
                    ) : (
                      <button type="button" className="lp-pill is-on" onClick={looper.startCalibration}>
                        10-Click Calibrate
                      </button>
                    )}
                    <button type="button" className="lp-mini-btn" aria-label="Close setup" onClick={() => setSyncOpen(false)}>
                      <Glyph name="close" size={11} />
                    </button>
                  </div>
                </div>
                {looper.calibration ? (
                  <p className="lp-calib-live" role="status">
                    {looper.calibration.beatsPlayed}/{looper.calibration.totalBeats} clicks · {looper.calibration.heardCount} hits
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
                  <Fader
                    label="VOL"
                    ariaLabel="Live monitor volume"
                    className="lp-mon-slider"
                    min={0}
                    max={150}
                    value={Math.round(looper.monitorSettings.level * 100)}
                    readout={`${Math.round(looper.monitorSettings.level * 100)}%`}
                    onChange={(v) => looper.updateMonitor({ level: v / 100 })}
                    onReset={() => looper.updateMonitor({ level: 0.92 })}
                  />
                  <Fader
                    label="GAIN"
                    ariaLabel="Monitor input gain"
                    className="lp-mon-slider"
                    min={-12}
                    max={18}
                    step={0.5}
                    value={looper.monitorSettings.inputGainDb}
                    readout={formatDb(looper.monitorSettings.inputGainDb)}
                    onChange={(v) => looper.updateMonitor({ inputGainDb: v })}
                    onReset={() => looper.updateMonitor({ inputGainDb: 0 })}
                  />
                  <Fader
                    label="MIX"
                    ariaLabel="Monitor FX dry wet mix"
                    className="lp-mon-slider"
                    min={0}
                    max={100}
                    value={looper.monitorSettings.fxMix}
                    readout={looper.monitorSettings.fxMix === 0 ? "Dry" : `${looper.monitorSettings.fxMix}%`}
                    onChange={(v) => looper.updateMonitor({ fxMix: v })}
                    onReset={() => looper.updateMonitor({ fxMix: 100 })}
                  />
                  <Fader
                    label="PAN"
                    ariaLabel="Monitor stereo pan"
                    className="lp-mon-slider"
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
                  <Fader
                    label="Trim"
                    ariaLabel="Sync offset trim"
                    min={-120}
                    max={180}
                    step={2}
                    value={looper.offsetTrimMs}
                    readout={`${looper.offsetTrimMs > 0 ? "+" : ""}${looper.offsetTrimMs}ms`}
                    onChange={looper.setOffsetTrimMs}
                    onReset={() => looper.setOffsetTrimMs(0)}
                  />
                  <Fader
                    label="Tighten"
                    ariaLabel="Default groove tighten"
                    className="lp-slider-tighten"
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
            ) : null}

            {/* Local Loop Library Drawer */}
            {libraryOpen ? (
              <LoopLibraryPanel
                sessions={looper.librarySessions}
                activeSessionId={looper.activeSessionId}
                sessionName={looper.sessionName}
                sessionStarred={looper.sessionStarred}
                sessionSaveState={looper.sessionSaveState}
                hasAnyLayers={looper.hasAnyLayers}
                busyRecording={
                  looper.phase === "recording" ||
                  looper.phase === "overdubbing" ||
                  looper.phase === "count-in" ||
                  looper.phase === "armed-overdub" ||
                  looper.phase === "calibrating"
                }
                bpm={looper.bpm}
                beatsPerBar={looper.beatsPerBar}
                partCount={looper.parts.filter((p) => p.hasAudio).length || looper.parts.length}
                layerCount={looper.parts.reduce((sum, p) => sum + p.layerCount, 0)}
                onRenameCurrent={looper.renameCurrentSession}
                onSaveNow={looper.saveCurrentSessionNow}
                onSaveCopy={looper.saveSessionCopy}
                onNewSession={looper.newSession}
                onLoadSession={looper.loadSavedSession}
                onRenameSession={looper.renameSavedSession}
                onToggleStar={looper.toggleStarSavedSession}
                onDuplicateSession={looper.duplicateSavedSession}
                onDeleteSession={looper.deleteSavedSession}
                onClose={() => setLibraryOpen(false)}
              />
            ) : null}

            {/* Recorded Tracks Mixer Strip (sits right at top of workbench once you record!) */}
            {looper.layers.length > 0 ? (
              <section className="lp-layers" aria-label="Loop layers">
                <div className="lp-layers-bar">
                  <div className="lp-layers-bar-left">
                    {looper.sessionName ? (
                      <button
                        type="button"
                        className="lp-pill lp-session-chip"
                        title="Open Loop Library"
                        onClick={() => setLibraryOpen(true)}
                      >
                        <span className={`lp-lib-save-dot is-${looper.sessionSaveState}`} aria-hidden="true" />
                        <span>{looper.sessionName}</span>
                      </button>
                    ) : null}
                    <span className="lp-layer-meta">
                      {looper.activeBars}b · {looper.layers.length} {looper.layers.length === 1 ? "trk" : "trks"}
                    </span>
                  </div>
                  <div className="lp-layers-bar-right">
                    {looper.canShrinkBars ? (
                      <button
                        type="button"
                        className="lp-pill is-warn-on"
                        title={`Restore retained ${looper.baseLoopBars}-bar base block`}
                        onClick={looper.shrinkLoopLength}
                      >
                        Restore {looper.baseLoopBars}b
                      </button>
                    ) : null}
                    {looper.activeBars * 2 <= MAX_LOOP_BARS ? (
                      <button type="button" className="lp-pill lp-align-pill" title="Double loop bars (retains base block)" onClick={looper.doubleLoopLength}>
                        ×2 Bars
                      </button>
                    ) : null}
                  </div>
                </div>
                {looper.layers.map((layer, idx) => (
                  <LayerLane
                    key={layer.id}
                    layer={layer}
                    index={idx}
                    bars={looper.activeBars}
                    beatsPerBar={looper.beatsPerBar}
                    soloed={looper.soloId === layer.id}
                    registerCursor={registerCursor}
                    onUpdate={looper.updateLayer}
                    onAutoAlign={looper.autoAlignLayer}
                    onSolo={looper.toggleSolo}
                    onRemove={looper.removeLayer}
                  />
                ))}
              </section>
            ) : null}

            {/* Always-Ready Guitar-First FX Pedalboard (Guitar only by default; Vocal 1 click away) */}
            {pedalsOpen ? (
              <EffectsStudioPanel
                rigTab={rigTab}
                onSelectRigTab={selectRigTab}
                guitarState={looper.pedalboard}
                vocalState={looper.vocalboard}
                monitorSettings={looper.monitorSettings}
                monitorRuntimeState={looper.monitorRuntimeState}
                monitorPausedForMic={looper.monitorPausedForMic}
                activeLiveRig={looper.activeLiveRig}
                printPedals={looper.printPedals}
                getMonitorMeters={looper.getMonitorMeters}
                onUpdateMonitor={looper.updateMonitor}
                onWakeMonitor={looper.wakeMonitor}
                onUpdateGuitar={looper.updatePedalboard}
                onApplyGuitarPreset={looper.applyPedalPreset}
                onResetGuitar={looper.resetPedalboard}
                onUpdateVocal={looper.updateVocalboard}
                onApplyVocalPreset={looper.applyVocalPreset}
                onResetVocal={looper.resetVocalboard}
                onTogglePrint={looper.togglePrintPedals}
              />
            ) : null}
          </div>

          {/* RIGHT HARDWARE TURRET: Circular Phase Dial + Transport Footswitches + Song Parts */}
          <aside className="lp-turret">
            <section className="lp-bay-card lp-transport-bay lp-dial-card" data-pool="calm" aria-label="Loop transport">
              <div className="lp-bay-head">
                <div className="lp-bay-head-left">
                  <span className="lp-active-part-chip">
                    <strong>{activePart?.label ?? "A"}</strong>
                    <input
                      type="text"
                      className="lp-part-rename"
                      aria-label={`Name of part ${activePart?.label ?? "A"}`}
                      title="Rename this part"
                      maxLength={18}
                      value={activePart?.name ?? "Verse"}
                      onChange={(e) => looper.updatePart(looper.activePartId, { name: e.currentTarget.value })}
                      onBlur={(e) => {
                        if (!e.currentTarget.value.trim()) {
                          looper.updatePart(looper.activePartId, { name: defaultPartName(Math.max(0, looper.parts.findIndex((pt) => pt.id === looper.activePartId))) });
                        }
                      }}
                      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                    />
                  </span>
                  {looper.partPlayMode === "chain" ? (
                    <span className="lp-mon-status-chip is-chain-chip">CHAIN</span>
                  ) : null}
                </div>
                <span className="lp-bay-title">{looper.bpm} BPM</span>
              </div>

              <button
                type="button"
                className="lp-dial-button"
                onClick={looper.pedalPress}
                aria-label={primaryLabel}
              >
                <svg viewBox="0 0 268 268" className="lp-dial-svg" aria-hidden="true">
                  <circle className="lp-ring-bg" cx="134" cy="134" r={RING_R} />
                  <circle className="lp-ring-inner" cx="134" cy="134" r={RING_R - 18} />
                  <circle ref={strumRingRef} className="lp-ring-strum" cx="134" cy="134" r={RING_R - 14} />

                  {beatTicks.map((t) => (
                    <line
                      key={t.i}
                      className={`lp-ring-tick ${t.isFirst ? "is-first" : t.isBar ? "is-bar" : ""}`}
                      x1={t.x1}
                      y1={t.y1}
                      x2={t.x2}
                      y2={t.y2}
                    />
                  ))}

                  <circle
                    ref={arcRef}
                    className="lp-ring-progress"
                    cx="134"
                    cy="134"
                    r={RING_R}
                    strokeDasharray={RING_C}
                    strokeDashoffset={RING_C}
                    transform="rotate(-90 134 134)"
                  />

                  <g ref={needleRef} className="lp-ring-needle" style={{ transformOrigin: "134px 134px" }}>
                    <circle cx="134" cy={134 - RING_R} r="5.5" />
                  </g>
                </svg>
                <div className="lp-dial-center">
                  <span className="lp-dial-kicker">{looper.phase === "recording" && !looper.pendingCut ? "Rec" : primaryLabel}</span>
                  <div ref={dialReadoutRef} className="lp-dial-readout">
                    {looper.barChoice === "free" ? "Dynamic" : `${looper.barChoice}b`}
                  </div>
                  <span className="lp-dial-sub">{dialSubLabel}</span>
                </div>
              </button>

              <div className="lp-beat-leds" aria-hidden="true">
                {Array.from({ length: looper.beatsPerBar }, (_, i) => {
                  const isLit = looper.beat.active && looper.beat.index === i;
                  return (
                    <span key={i} className={`lp-beat-led ${i === 0 ? "is-downbeat" : ""} ${isLit ? "is-lit" : ""}`}>
                      {i + 1}
                    </span>
                  );
                })}
              </div>

              <div className="lp-turret-controls">
                <button
                  type="button"
                  className="lp-action-btn lp-turret-icon-btn"
                  disabled={(looper.phase === "empty" && !looper.drumsPlaying) || looper.phase === "calibrating"}
                  aria-label={looper.phase === "stopped" ? "Play" : "Stop"}
                  title={`${looper.phase === "stopped" ? "Play" : "Stop"} (S)`}
                  onClick={looper.togglePlayStop}
                >
                  <span>{looper.phase === "stopped" ? "▶" : "■"}</span>
                </button>

                <button
                  type="button"
                  className="lp-action-btn is-primary lp-turret-primary"
                  onClick={looper.pedalPress}
                >
                  <Glyph name={looper.phase === "playing" || looper.phase === "empty" ? "record" : "play"} size={13} />
                  <span>{primaryLabel}</span>
                  <kbd>Space</kbd>
                </button>

                {looper.phase === "recording" || looper.phase === "overdubbing" ? (
                  <button
                    type="button"
                    className={`lp-action-btn lp-turret-icon-btn ${looper.pendingCut ? "is-warn" : ""}`}
                    title="Cut at bar (O)"
                    onClick={looper.endTakeAtBar}
                  >
                    <span>Cut</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="lp-action-btn lp-turret-icon-btn"
                    disabled={!looper.canUndo}
                    aria-label="Undo"
                    title="Undo (U)"
                    onClick={looper.undoLayer}
                  >
                    <span>↶</span>
                  </button>
                )}

                <button
                  type="button"
                  className="lp-action-btn lp-turret-icon-btn"
                  disabled={!looper.hasAnyLayers}
                  aria-label="Clear workspace"
                  title="Clear workspace (this loop stays in the Library)"
                  onClick={looper.clearAll}
                >
                  <Glyph name="close" size={12} />
                </button>
              </div>

              {looper.restorableName !== null ? (
                <button
                  type="button"
                  className="lp-pill lp-restore-btn"
                  disabled={looper.phase !== "empty" && looper.phase !== "stopped" && looper.phase !== "playing"}
                  title="Bring back what you removed last (R)"
                  onClick={looper.restoreRemoved}
                >
                  <span aria-hidden="true">↷</span>
                  <span className="lp-restore-name">Restore {looper.restorableName}</span>
                  <kbd>R</kbd>
                </button>
              ) : null}

              {looper.error ? (
                <p className="lp-status-line is-error" role="status">{looper.error}</p>
              ) : null}

              {showMicAudioTip ? (
                <div className="lp-mic-tip" role="note">
                  <span>{browserDspActive ? "Mac mic: use Standard + headphones" : "Use headphones"}</span>
                  <button type="button" className="lp-mini-btn" aria-label="Dismiss microphone tip" onClick={() => setMicTipDismissed(true)}>
                    <Glyph name="close" size={10} />
                  </button>
                </div>
              ) : null}
            </section>

            {/* Song Parts Scene Launcher */}
            <SongPartsBay
              parts={looper.parts}
              activePartId={looper.activePartId}
              queuedPartId={looper.queuedPartId}
              queuedRecordNew={looper.queuedRecordNew}
              partPlayMode={looper.partPlayMode}
              chainRepeatIndex={looper.chainRepeatIndex}
              phase={looper.phase}
              onSelectPart={looper.selectPart}
              onStartNewPart={looper.startNewPart}
              onUpdatePart={looper.updatePart}
              onRemovePart={looper.removePart}
              onSetPlayMode={looper.setPartPlayMode}
            />
          </aside>
        </section>

        {/* Compact Shared Footer */}
        <footer className="guitar-tools-foot" data-pool="calm">
          <button type="button" className="guitar-tools-guitar" onClick={() => setPad(0)} aria-label="Open guitar looper controls">
            <svg viewBox="0 0 42 42" aria-hidden="true">
              <circle cx="21" cy="21" r="17" />
              <circle ref={ring} className="guitar-tools-summon" cx="21" cy="21" r="17" pathLength="1" />
              <path d="M14 16h14M14 21h14M14 26h14" />
            </svg>
            <span>Guitar controls<SummonVisual /></span>
          </button>
          <div className="guitar-tools-room-options">
            <span className={`guitar-tools-input-state ${listening ? "is-listening" : ""}`}><i />{inputText}</span>
            <button type="button" className="guitar-tools-render" aria-pressed={render.mode !== "still"} onClick={render.cycle}>
              Room<span>{render.value}</span>
            </button>
          </div>
          <div className="guitar-tools-input">
            {input.paused ? (
              <button type="button" className="guitar-tools-resume" onClick={() => void input.start()}>Resume</button>
            ) : (
              <InputBar input={input} prominent={!listening} />
            )}
          </div>
        </footer>
      </div>

      {pad !== null ? (
        <GuitarPad
          input={input}
          title={`Looper · ${looper.bpm} bpm`}
          rows={padRows}
          onFire={(i) => padFire[i]()}
        />
      ) : null}
    </main>
  );
}
