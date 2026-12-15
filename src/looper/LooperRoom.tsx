import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useOutputs } from "../audio/output";
import { Glyph } from "../components/Glyph";
import { GuitarPad, SummonVisual, useSummon, type PadRow } from "../components/GuitarPad";
import { InputBar } from "../components/InputBar";
import { claimSpace, isSpaceKey } from "../components/keyboard";
import { PracticeAtmosphere } from "../components/PracticeAtmosphere";
import type { InputApi } from "../listen/useInput";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";
import { PoolRoom } from "../pool/PoolRoom";
import { useRoomRender } from "../pool/mode";
import { clampToolBpm, MAX_TOOL_BPM, MIN_TOOL_BPM, tapTempo } from "../tools/timing";
import { totalArrangementBars, totalArrangementCycles, type ArrangementBlock } from "./arrangement";
import { AUTOTUNE_KEYS, AUTOTUNE_SCALES, type AutotuneScale } from "./autotune";
import {
  countActivePedals,
  PEDAL_DESCRIPTIONS,
  PEDALBOARD_PRESETS,
  type DriveType,
  type MonitorMode,
  type PedalboardPatch,
  type PedalboardState,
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
import { useLooper, type LooperLayer, type LooperLayerPatch } from "./useLooper";
import "../song/song.css";
import "../tools/tools.css";
import "./looper.css";

const METERS = [2, 3, 4, 5, 6, 7] as const;
const SWITCH_SENS_OPTIONS: readonly { id: SwitchSensitivity; label: string }[] = [
  { id: "sensitive", label: "Sensitive" },
  { id: "balanced", label: "Balanced" },
  { id: "strict", label: "Strict" },
];
const INPUT_CHANNEL_OPTIONS: readonly { id: InputChannelMode; label: string; hint: string }[] = [
  { id: "auto", label: "Auto", hint: "Automatically records whichever stereo input channel is louder" },
  { id: "ch1", label: "Ch 1", hint: "Lock recording to Interface Input 1 (Guitar)" },
  { id: "ch2", label: "Ch 2 · Mic", hint: "Lock recording to Interface Input 2 (Voice mic — Ch 1 guitar switch still triggers hands-free!)" },
];
const DRIVE_TYPES: readonly { id: DriveType; label: string }[] = [
  { id: "od", label: "OD" },
  { id: "crunch", label: "Crunch" },
  { id: "fuzz", label: "Fuzz" },
];
const MONITOR_MODES: readonly { id: MonitorMode; label: string; hint: string }[] = [
  { id: "off", label: "Off", hint: "No browser monitor — use speakers or your Scarlett 2i2 front-panel Direct Monitor button" },
  { id: "live", label: "Live", hint: "Always hear live guitar + pedals centered in your headphones (while recording and jamming over the loop)" },
  { id: "rec", label: "Rec only", hint: "Hear live guitar + pedals in headphones only while counting in or recording" },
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

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function activeFxCount(fx: LayerFx, autotuneAmount: number): number {
  let n = 0;
  if (autotuneAmount > 0) n++;
  if (fx.drive > 2) n++;
  if (fx.chorus > 2) n++;
  if (fx.delay > 2) n++;
  if (fx.reverb > 2) n++;
  if (fx.comp > 2) n++;
  if (fx.lofi > 2) n++;
  return n;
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
  const [fxOpen, setFxOpen] = useState(false);
  const totalBeats = bars * beatsPerBar;
  const fxBadge = activeFxCount(layer.fx, layer.autotune.amount);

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
      parts.push(`pocket ${layer.pocketShiftMs > 0 ? "+" : ""}${layer.pocketShiftMs} ms`);
    }
    if (layer.tighten > 0 && layer.alignedCount > 0 && layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null) {
      parts.push(`±${layer.medianErrorBeforeMs}→±${layer.medianErrorAfterMs} ms`);
    } else if (layer.tighten === 0) {
      parts.push("raw timing");
    }
    if (layer.tailWrapped) parts.push("tail wrap");
    return parts.join(" · ") || "aligned";
  }, [layer.pocketShiftMs, layer.tighten, layer.alignedCount, layer.medianErrorBeforeMs, layer.medianErrorAfterMs, layer.tailWrapped]);

  return (
    <article className={`lp-layer ${layer.muted ? "is-muted" : ""} ${soloed ? "is-solo" : ""}`} data-pool="calm">
      <div className="lp-layer-head">
        <div className="lp-layer-title">
          <span className="lp-layer-num">{index + 1}</span>
          <input
            type="text"
            className="lp-layer-name-input"
            aria-label={`Track ${index + 1} name`}
            value={layer.name}
            maxLength={24}
            onChange={(e) => onUpdate(layer.id, { name: e.currentTarget.value })}
          />
          <span className="lp-layer-meta">{alignSummary}</span>
        </div>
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
            title="Per-track guitar effects rack (Drive, Chorus, Synced Delay, Reverb, Comp)"
            onClick={() => setFxOpen((v) => !v)}
          >
            {fxBadge > 0 ? `FX · ${fxBadge}` : "FX"}
          </button>
        </div>
        <div className="lp-layer-actions">
          <button
            type="button"
            className={`lp-mini-btn ${layer.muted ? "is-mute-on" : ""}`}
            aria-pressed={layer.muted}
            title={`Mute track ${index + 1} (key ${index + 1})`}
            onClick={() => onUpdate(layer.id, { muted: !layer.muted })}
          >
            M
          </button>
          <button
            type="button"
            className={`lp-mini-btn ${soloed ? "is-solo-on" : ""}`}
            aria-pressed={soloed}
            title={`Solo track ${index + 1}`}
            onClick={() => onSolo(layer.id)}
          >
            S
          </button>
          <button
            type="button"
            className="lp-mini-btn lp-mini-del"
            aria-label={`Delete ${layer.name}`}
            title={`Remove ${layer.name}`}
            onClick={() => onRemove(layer.id)}
          >
            <Glyph name="close" size={12} />
          </button>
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
        <div
          className="lp-wave-cursor"
          ref={(el) => registerCursor(layer.id, el)}
          aria-hidden="true"
        />
      </div>

      <div className="lp-layer-controls">
        <label className="lp-slider">
          <span>Vol</span>
          <input
            type="range"
            min={0}
            max={120}
            value={Math.round(layer.volume * 100)}
            aria-label={`${layer.name} volume`}
            onChange={(e) => onUpdate(layer.id, { volume: Number(e.currentTarget.value) / 100 })}
          />
          <em>{Math.round(layer.volume * 100)}%</em>
        </label>

        <label className="lp-slider">
          <span>Pan</span>
          <input
            type="range"
            min={-80}
            max={80}
            value={Math.round(layer.pan * 100)}
            aria-label={`${layer.name} stereo pan`}
            onChange={(e) => onUpdate(layer.id, { pan: Number(e.currentTarget.value) / 100 })}
          />
          <em>{formatPan(layer.pan)}</em>
        </label>

        <label className="lp-slider lp-slider-tighten" title="Pulls slightly rushed or dragged strums gently into the groove while keeping pick attacks intact">
          <span>Tighten</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={layer.tighten}
            aria-label={`${layer.name} groove tighten`}
            onChange={(e) => onUpdate(layer.id, { tighten: Number(e.currentTarget.value) })}
          />
          <em>{layer.tighten === 0 ? "Raw" : `${layer.tighten}%`}</em>
        </label>

        <div className="lp-pocket-nudge" role="group" aria-label={`${layer.name} pocket nudge`}>
          <span>Pocket</span>
          <button
            type="button"
            title="Shift 5 ms earlier"
            onClick={() => onUpdate(layer.id, { pocketShiftMs: layer.pocketShiftMs - 5 })}
          >
            −5
          </button>
          <em className={layer.pocketShiftMs !== 0 ? "is-shifted" : ""}>
            {layer.pocketShiftMs > 0 ? `+${layer.pocketShiftMs}` : layer.pocketShiftMs} ms
          </em>
          <button
            type="button"
            title="Shift 5 ms later"
            onClick={() => onUpdate(layer.id, { pocketShiftMs: layer.pocketShiftMs + 5 })}
          >
            +5
          </button>
          <button
            type="button"
            className="lp-auto-btn"
            title="Re-run Auto-Pocket alignment for this track"
            onClick={() => onAutoAlign(layer.id)}
          >
            Auto
          </button>
        </div>
      </div>

      {fxOpen ? (
        <div className="lp-fx-rack" aria-label={`${layer.name} effects rack`}>
          <div className="lp-fx-autotune" aria-label={`${layer.name} vocal autotune`}>
            <label className="lp-slider lp-slider-tune" title="Non-destructive pitch correction for voice tracks (preserves formants and leaves consonants untouched)">
              <span>Autotune</span>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={layer.autotune.amount}
                aria-label={`${layer.name} autotune strength`}
                onChange={(e) => onUpdate(layer.id, { autotune: { amount: Number(e.currentTarget.value) } })}
              />
              <em>{layer.autotune.amount === 0 ? "Off" : `${layer.autotune.amount}%`}</em>
            </label>
            <label className="lp-tune-select">
              <span>Scale</span>
              <select
                aria-label={`${layer.name} autotune scale`}
                value={layer.autotune.scale}
                onChange={(e) => onUpdate(layer.id, { autotune: { scale: e.currentTarget.value as AutotuneScale } })}
              >
                {AUTOTUNE_SCALES.map((s) => (
                  <option key={s.id} value={s.id}>{s.label}</option>
                ))}
              </select>
            </label>
            {layer.autotune.scale !== "chromatic" ? (
              <label className="lp-tune-select">
                <span>Key</span>
                <select
                  aria-label={`${layer.name} autotune key`}
                  value={layer.autotune.key}
                  onChange={(e) => onUpdate(layer.id, { autotune: { key: Number(e.currentTarget.value) } })}
                >
                  {AUTOTUNE_KEYS.map((k, idx) => (
                    <option key={k} value={idx}>{k}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          <div className="lp-fx-presets">
            <span className="lp-group-label">Guitar</span>
            {FX_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className="lp-tone-btn"
                onClick={() => onUpdate(layer.id, { fx: { ...preset.fx } })}
              >
                {preset.label}
              </button>
            ))}
            <span className="lp-group-label" style={{ marginLeft: 6 }}>Voice</span>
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

          <div className="lp-fx-knobs">
            <label className="lp-slider lp-slider-fx">
              <span>Drive</span>
              <input
                type="range"
                min={0}
                max={100}
                value={layer.fx.drive}
                aria-label={`${layer.name} drive`}
                onChange={(e) => onUpdate(layer.id, { fx: { drive: Number(e.currentTarget.value) } })}
              />
              <em>{layer.fx.drive}%</em>
            </label>

            <label className="lp-slider lp-slider-fx">
              <span>Chorus</span>
              <input
                type="range"
                min={0}
                max={100}
                value={layer.fx.chorus}
                aria-label={`${layer.name} chorus`}
                onChange={(e) => onUpdate(layer.id, { fx: { chorus: Number(e.currentTarget.value) } })}
              />
              <em>{layer.fx.chorus}%</em>
            </label>

            <div className="lp-fx-delay-group">
              <label className="lp-slider lp-slider-fx">
                <span>Delay</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={layer.fx.delay}
                  aria-label={`${layer.name} delay`}
                  onChange={(e) => onUpdate(layer.id, { fx: { delay: Number(e.currentTarget.value) } })}
                />
                <em>{layer.fx.delay}%</em>
              </label>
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
              </div>
            </div>

            <label className="lp-slider lp-slider-fx">
              <span>Reverb</span>
              <input
                type="range"
                min={0}
                max={100}
                value={layer.fx.reverb}
                aria-label={`${layer.name} reverb`}
                onChange={(e) => onUpdate(layer.id, { fx: { reverb: Number(e.currentTarget.value) } })}
              />
              <em>{layer.fx.reverb}%</em>
            </label>

            <label className="lp-slider lp-slider-fx">
              <span>Comp</span>
              <input
                type="range"
                min={0}
                max={100}
                value={layer.fx.comp}
                aria-label={`${layer.name} compression`}
                onChange={(e) => onUpdate(layer.id, { fx: { comp: Number(e.currentTarget.value) } })}
              />
              <em>{layer.fx.comp}%</em>
            </label>

            <label className="lp-slider lp-slider-fx" title="Telephone / Lo-Fi radio vocal filter">
              <span>Radio</span>
              <input
                type="range"
                min={0}
                max={100}
                value={layer.fx.lofi}
                aria-label={`${layer.name} radio filter`}
                onChange={(e) => onUpdate(layer.id, { fx: { lofi: Number(e.currentTarget.value) } })}
              />
              <em>{layer.fx.lofi}%</em>
            </label>
          </div>
        </div>
      ) : null}
    </article>
  );
});

const ArrangementPanel = memo(function ArrangementPanel({
  layers,
  blocks,
  arrangementMode,
  soloBlockId,
  activeBars,
  beatsPerBar,
  bpm,
  activeBlockIndex,
  activeRepeatIndex,
  onSetMode,
  onAutoBuild,
  onAddBlock,
  onUpdateBlock,
  onToggleBlockLayer,
  onDuplicateBlock,
  onMoveBlock,
  onRemoveBlock,
  onToggleSoloBlock,
}: {
  layers: LooperLayer[];
  blocks: ArrangementBlock[];
  arrangementMode: boolean;
  soloBlockId: string | null;
  activeBars: number;
  beatsPerBar: number;
  bpm: number;
  activeBlockIndex: number;
  activeRepeatIndex: number;
  onSetMode(enabled: boolean): void;
  onAutoBuild(): void;
  onAddBlock(name?: string): void;
  onUpdateBlock(id: string, patch: { name?: string; repeats?: number; groove?: boolean }): void;
  onToggleBlockLayer(blockId: string, layerId: string): void;
  onDuplicateBlock(blockId: string): void;
  onMoveBlock(blockId: string, delta: -1 | 1): void;
  onRemoveBlock(blockId: string): void;
  onToggleSoloBlock(blockId: string): void;
}) {
  const totalCycles = totalArrangementCycles(blocks);
  const totalBars = totalArrangementBars(blocks, activeBars);
  const totalSec = (totalBars * beatsPerBar * 60) / Math.max(30, bpm);

  return (
    <section className="lp-arrange" data-pool="calm" aria-label="Song block arranger">
      <div className="lp-arrange-head">
        <div className="lp-arrange-title">
          <strong>Mix &amp; Arrange</strong>
          <div className="lp-setup-group" role="group" aria-label="Playback mode">
            <button
              type="button"
              className={`lp-pill ${!arrangementMode ? "is-on" : ""}`}
              aria-pressed={!arrangementMode}
              onClick={() => onSetMode(false)}
            >
              Loop
            </button>
            <button
              type="button"
              className={`lp-pill ${arrangementMode ? "is-on" : ""}`}
              aria-pressed={arrangementMode}
              onClick={() => onSetMode(true)}
            >
              Song Blocks
            </button>
          </div>
          {blocks.length > 0 ? (
            <span className="lp-layer-meta">
              {blocks.length} {blocks.length === 1 ? "block" : "blocks"} · {totalCycles} cycles · {totalBars} bars ({formatDuration(totalSec)})
            </span>
          ) : null}
        </div>
        <div className="lp-arrange-actions">
          <button
            type="button"
            className="lp-pill lp-align-pill"
            title="Generate Intro → Verse → Chorus → Outro from your recorded tracks"
            onClick={onAutoBuild}
          >
            <Glyph name="spark" size={12} />
            <span>Auto-Build Song</span>
          </button>
          <button
            type="button"
            className="lp-pill"
            onClick={() => onAddBlock()}
          >
            + Block
          </button>
        </div>
      </div>

      {blocks.length > 0 ? (
        <div className="lp-blocks-scroller">
          <div className="lp-blocks-grid">
            {blocks.map((block, bIdx) => {
              const isLive = arrangementMode && activeBlockIndex === bIdx;
              const isSolo = soloBlockId === block.id;
              return (
                <div
                  key={block.id}
                  className={`lp-block-card ${isLive ? "is-live" : ""} ${isSolo ? "is-solo-block" : ""}`}
                >
                  <div className="lp-block-top">
                    <input
                      type="text"
                      className="lp-block-name"
                      aria-label={`Block ${bIdx + 1} name`}
                      value={block.name}
                      maxLength={18}
                      onChange={(e) => onUpdateBlock(block.id, { name: e.currentTarget.value })}
                    />
                    <span className="lp-block-bars">
                      {isLive ? `rep ${activeRepeatIndex + 1}/${block.repeats}` : `${block.repeats * activeBars}b`}
                    </span>
                  </div>

                  <div className="lp-block-repeats" role="group" aria-label={`${block.name} repeat count`}>
                    <button
                      type="button"
                      className="lp-mini-btn"
                      aria-label={`Fewer repeats for ${block.name}`}
                      disabled={block.repeats <= 1}
                      onClick={() => onUpdateBlock(block.id, { repeats: block.repeats - 1 })}
                    >
                      −
                    </button>
                    <span className="lp-block-rep-val">×{block.repeats}</span>
                    <button
                      type="button"
                      className="lp-mini-btn"
                      aria-label={`More repeats for ${block.name}`}
                      disabled={block.repeats >= 16}
                      onClick={() => onUpdateBlock(block.id, { repeats: block.repeats + 1 })}
                    >
                      +
                    </button>
                  </div>

                  <div className="lp-block-matrix">
                    {layers.map((layer, lIdx) => {
                      const active = block.activeLayerIds.includes(layer.id);
                      return (
                        <button
                          key={layer.id}
                          type="button"
                          className={`lp-block-cell ${active ? "is-active" : ""}`}
                          aria-pressed={active}
                          onClick={() => onToggleBlockLayer(block.id, layer.id)}
                        >
                          <span className="lp-cell-num">{lIdx + 1}</span>
                          <span className="lp-cell-name">{layer.name}</span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      className={`lp-block-cell lp-block-groove ${block.groove ? "is-active" : ""}`}
                      aria-pressed={block.groove}
                      title="Toggle drums/click in this block"
                      onClick={() => onUpdateBlock(block.id, { groove: !block.groove })}
                    >
                      <span className="lp-cell-num">♪</span>
                      <span className="lp-cell-name">Groove</span>
                    </button>
                  </div>

                  <div className="lp-block-foot">
                    <button
                      type="button"
                      className={`lp-mini-btn ${isSolo ? "is-solo-on" : ""}`}
                      aria-pressed={isSolo}
                      title="Loop only this block"
                      onClick={() => onToggleSoloBlock(block.id)}
                    >
                      ↻
                    </button>
                    <button
                      type="button"
                      className="lp-mini-btn"
                      disabled={bIdx === 0}
                      title="Move block left"
                      onClick={() => onMoveBlock(block.id, -1)}
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      className="lp-mini-btn"
                      disabled={bIdx === blocks.length - 1}
                      title="Move block right"
                      onClick={() => onMoveBlock(block.id, 1)}
                    >
                      →
                    </button>
                    <button
                      type="button"
                      className="lp-mini-btn"
                      title="Duplicate block"
                      onClick={() => onDuplicateBlock(block.id)}
                    >
                      ⧉
                    </button>
                    <button
                      type="button"
                      className="lp-mini-btn lp-mini-del"
                      disabled={blocks.length <= 1}
                      title="Delete block"
                      onClick={() => onRemoveBlock(block.id)}
                    >
                      <Glyph name="close" size={11} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <p className="lp-arrange-empty">
          Click <strong>Auto-Build Song</strong> or <strong>+ Block</strong> to stack your tracks into repeatable sections (Intro, Verse, Chorus, Breakdown, Outro).
        </p>
      )}
    </section>
  );
});

/** Interactive Live Guitar Stompbox Pedalboard + Headphone Monitor Panel. */
const PedalboardPanel = memo(function PedalboardPanel({
  state,
  monitorMode,
  printPedals,
  isMicInput,
  outputs,
  onSetMonitorMode,
  onChooseOutput,
  onUpdate,
  onApplyPreset,
  onReset,
  onTogglePrint,
}: {
  state: PedalboardState;
  monitorMode: MonitorMode;
  printPedals: boolean;
  isMicInput: boolean;
  outputs: ReturnType<typeof useOutputs>;
  onSetMonitorMode(mode: MonitorMode): void;
  onChooseOutput(id: string): void;
  onUpdate(patch: PedalboardPatch): void;
  onApplyPreset(presetId: string): void;
  onReset(): void;
  onTogglePrint(): void;
}) {
  return (
    <section className="lp-pedalboard" data-pool="calm" aria-label="Live guitar pedalboard and headphone monitor">
      <div className="lp-pb-head">
        <div className="lp-pb-title">
          <strong>Live Guitar Rig &amp; Pedals</strong>
          <span className="lp-pb-sub">
            {monitorMode === "off"
              ? "Turn Monitor to Live or Rec to hear your guitar & pedals centered in your headphones (~8 ms)."
              : monitorMode === "live"
                ? "Headphone monitor active — hear your guitar through these pedals live while recording and soloing."
                : "Auto-monitoring during count-in & recording only."}
          </span>
        </div>

        <div className="lp-pb-head-controls">
          <div className="lp-setup-group" role="group" aria-label="Headphone monitor mode">
            <span className="lp-group-label">Monitor</span>
            {MONITOR_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                className={`lp-pill ${
                  monitorMode === m.id
                    ? m.id === "off"
                      ? "is-on"
                      : isMicInput
                        ? "is-warn-on"
                        : "is-on"
                    : ""
                }`}
                aria-pressed={monitorMode === m.id}
                title={m.hint}
                onClick={() => onSetMonitorMode(m.id)}
              >
                {m.label}
              </button>
            ))}
          </div>

          {outputs.supported && outputs.devices.length > 1 ? (
            <label className="lp-meter-select lp-pb-out" title="Choose headphone / audio interface output for playback and live guitar">
              <span className="lp-group-label">Out</span>
              <select
                aria-label="Audio output device"
                value={outputs.id}
                onChange={(e) => onChooseOutput(e.currentTarget.value)}
              >
                {outputs.devices.map((d) => (
                  <option key={d.id || "sys"} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <button
            type="button"
            className={`lp-pill ${state.enabled ? "is-on" : ""}`}
            aria-pressed={state.enabled}
            title="Master pedalboard bypass (dry guitar passes straight through to headphones)"
            onClick={() => onUpdate({ enabled: !state.enabled })}
          >
            {state.enabled ? "FX On" : "FX Bypass"}
          </button>

          <button
            type="button"
            className={`lp-pill ${printPedals ? "is-on" : ""}`}
            aria-pressed={printPedals}
            title="When ON, newly recorded guitar tracks bake in your live pedal tone. Turn OFF to hear pedals live while recording dry guitar."
            onClick={onTogglePrint}
          >
            {printPedals ? "Record FX" : "Live FX only"}
          </button>

          <label className="lp-slider lp-pb-level">
            <span>Level</span>
            <input
              type="range"
              min={0}
              max={150}
              value={Math.round(state.level * 100)}
              aria-label="Live guitar monitor level"
              onChange={(e) => onUpdate({ level: Number(e.currentTarget.value) / 100 })}
            />
            <em>{Math.round(state.level * 100)}%</em>
          </label>
        </div>
      </div>

      {/* Iconic 1-Click Guitar Rig Presets */}
      <div className="lp-pb-presets" role="group" aria-label="Guitar pedalboard presets">
        <span className="lp-group-label">Rigs</span>
        {PEDALBOARD_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="lp-tone-btn"
            title={preset.description}
            onClick={() => onApplyPreset(preset.id)}
          >
            {preset.label}
          </button>
        ))}
        <button type="button" className="lp-tone-btn lp-pb-reset" title="Reset pedals to clean studio defaults" onClick={onReset}>
          Reset
        </button>
      </div>

      {/* 8 Classic Guitar Stompboxes in Studio Signal-Chain Order */}
      <div className={`lp-stomp-grid ${!state.enabled ? "is-bypassed" : ""}`}>
        {/* 1. Compressor */}
        <div className={`lp-stomp lp-stomp-comp ${state.comp.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.comp.on}
            onClick={() => onUpdate({ comp: { on: !state.comp.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Comp</strong>
            <span className="lp-stomp-tag">Sustain</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.comp}</p>
          <label className="lp-slider lp-slider-fx">
            <span>Amount</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.comp.amount}
              aria-label="Pedalboard compressor amount"
              onChange={(e) => onUpdate({ comp: { on: true, amount: Number(e.currentTarget.value) } })}
            />
            <em>{state.comp.amount}%</em>
          </label>
        </div>

        {/* 2. Overdrive / Crunch / Fuzz */}
        <div className={`lp-stomp lp-stomp-drive ${state.drive.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.drive.on}
            onClick={() => onUpdate({ drive: { on: !state.drive.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Drive</strong>
            <span className="lp-stomp-tag">{state.drive.type.toUpperCase()}</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.drive}</p>
          <div className="lp-div-pills" role="group" aria-label="Overdrive mode">
            {DRIVE_TYPES.map((dt) => (
              <button
                key={dt.id}
                type="button"
                className={`lp-div-btn ${state.drive.type === dt.id ? "is-on" : ""}`}
                aria-pressed={state.drive.type === dt.id}
                onClick={() => onUpdate({ drive: { on: true, type: dt.id } })}
              >
                {dt.label}
              </button>
            ))}
          </div>
          <label className="lp-slider lp-slider-fx">
            <span>Gain</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.drive.gain}
              aria-label="Pedalboard drive gain"
              onChange={(e) => onUpdate({ drive: { on: true, gain: Number(e.currentTarget.value) } })}
            />
            <em>{state.drive.gain}%</em>
          </label>
          <label className="lp-slider lp-slider-fx">
            <span>Tone</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.drive.tone}
              aria-label="Pedalboard drive tone"
              onChange={(e) => onUpdate({ drive: { on: true, tone: Number(e.currentTarget.value) } })}
            />
            <em>{state.drive.tone}%</em>
          </label>
        </div>

        {/* 3. Auto-Wah */}
        <div className={`lp-stomp lp-stomp-wah ${state.wah.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.wah.on}
            onClick={() => onUpdate({ wah: { on: !state.wah.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Auto-Wah</strong>
            <span className="lp-stomp-tag">Funk</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.wah}</p>
          <label className="lp-slider lp-slider-fx">
            <span>Depth</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.wah.depth}
              aria-label="Pedalboard auto-wah depth"
              onChange={(e) => onUpdate({ wah: { on: true, depth: Number(e.currentTarget.value) } })}
            />
            <em>{state.wah.depth}%</em>
          </label>
          <label className="lp-slider lp-slider-fx">
            <span>Sens</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.wah.sensitivity}
              aria-label="Pedalboard auto-wah sensitivity"
              onChange={(e) => onUpdate({ wah: { on: true, sensitivity: Number(e.currentTarget.value) } })}
            />
            <em>{state.wah.sensitivity}%</em>
          </label>
        </div>

        {/* 4. Phaser */}
        <div className={`lp-stomp lp-stomp-phaser ${state.phaser.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.phaser.on}
            onClick={() => onUpdate({ phaser: { on: !state.phaser.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Phaser</strong>
            <span className="lp-stomp-tag">Swirl</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.phaser}</p>
          <label className="lp-slider lp-slider-fx">
            <span>Rate</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.phaser.rate}
              aria-label="Pedalboard phaser rate"
              onChange={(e) => onUpdate({ phaser: { on: true, rate: Number(e.currentTarget.value) } })}
            />
            <em>{state.phaser.rate}%</em>
          </label>
          <label className="lp-slider lp-slider-fx">
            <span>Depth</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.phaser.depth}
              aria-label="Pedalboard phaser depth"
              onChange={(e) => onUpdate({ phaser: { on: true, depth: Number(e.currentTarget.value) } })}
            />
            <em>{state.phaser.depth}%</em>
          </label>
        </div>

        {/* 5. Chorus */}
        <div className={`lp-stomp lp-stomp-chorus ${state.chorus.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.chorus.on}
            onClick={() => onUpdate({ chorus: { on: !state.chorus.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Chorus</strong>
            <span className="lp-stomp-tag">Shimmer</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.chorus}</p>
          <label className="lp-slider lp-slider-fx">
            <span>Depth</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.chorus.depth}
              aria-label="Pedalboard chorus depth"
              onChange={(e) => onUpdate({ chorus: { on: true, depth: Number(e.currentTarget.value) } })}
            />
            <em>{state.chorus.depth}%</em>
          </label>
          <label className="lp-slider lp-slider-fx">
            <span>Rate</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.chorus.rate}
              aria-label="Pedalboard chorus rate"
              onChange={(e) => onUpdate({ chorus: { on: true, rate: Number(e.currentTarget.value) } })}
            />
            <em>{state.chorus.rate}%</em>
          </label>
        </div>

        {/* 6. Tremolo */}
        <div className={`lp-stomp lp-stomp-tremolo ${state.tremolo.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.tremolo.on}
            onClick={() => onUpdate({ tremolo: { on: !state.tremolo.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Tremolo</strong>
            <span className="lp-stomp-tag">Pulse</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.tremolo}</p>
          <label className="lp-slider lp-slider-fx">
            <span>Depth</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.tremolo.depth}
              aria-label="Pedalboard tremolo depth"
              onChange={(e) => onUpdate({ tremolo: { on: true, depth: Number(e.currentTarget.value) } })}
            />
            <em>{state.tremolo.depth}%</em>
          </label>
          <label className="lp-slider lp-slider-fx">
            <span>Rate</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.tremolo.rate}
              aria-label="Pedalboard tremolo rate"
              onChange={(e) => onUpdate({ tremolo: { on: true, rate: Number(e.currentTarget.value) } })}
            />
            <em>{state.tremolo.rate}%</em>
          </label>
        </div>

        {/* 7. Tempo-Synced Tape Delay */}
        <div className={`lp-stomp lp-stomp-delay ${state.delay.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.delay.on}
            onClick={() => onUpdate({ delay: { on: !state.delay.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Delay</strong>
            <span className="lp-stomp-tag">Echo</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.delay}</p>
          <div className="lp-div-pills" role="group" aria-label="Pedalboard delay division">
            {DELAY_DIVISIONS.map((d) => (
              <button
                key={d.id}
                type="button"
                className={`lp-div-btn ${state.delay.div === d.id ? "is-on" : ""}`}
                aria-pressed={state.delay.div === d.id}
                onClick={() => onUpdate({ delay: { on: true, div: d.id as DelayDivision } })}
              >
                {d.label}
              </button>
            ))}
          </div>
          <label className="lp-slider lp-slider-fx">
            <span>Mix</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.delay.mix}
              aria-label="Pedalboard delay mix"
              onChange={(e) => onUpdate({ delay: { on: true, mix: Number(e.currentTarget.value) } })}
            />
            <em>{state.delay.mix}%</em>
          </label>
          <label className="lp-slider lp-slider-fx">
            <span>Echoes</span>
            <input
              type="range"
              min={0}
              max={88}
              value={state.delay.feedback}
              aria-label="Pedalboard delay feedback"
              onChange={(e) => onUpdate({ delay: { on: true, feedback: Number(e.currentTarget.value) } })}
            />
            <em>{state.delay.feedback}%</em>
          </label>
        </div>

        {/* 8. Reverb */}
        <div className={`lp-stomp lp-stomp-reverb ${state.reverb.on ? "is-on" : ""}`}>
          <button
            type="button"
            className="lp-stomp-head"
            aria-pressed={state.reverb.on}
            onClick={() => onUpdate({ reverb: { on: !state.reverb.on } })}
          >
            <span className="lp-stomp-led" aria-hidden="true" />
            <strong>Reverb</strong>
            <span className="lp-stomp-tag">Space</span>
          </button>
          <p className="lp-stomp-desc">{PEDAL_DESCRIPTIONS.reverb}</p>
          <label className="lp-slider lp-slider-fx">
            <span>Mix</span>
            <input
              type="range"
              min={0}
              max={100}
              value={state.reverb.mix}
              aria-label="Pedalboard reverb mix"
              onChange={(e) => onUpdate({ reverb: { on: true, mix: Number(e.currentTarget.value) } })}
            />
            <em>{state.reverb.mix}%</em>
          </label>
        </div>
      </div>

      {/* Compact 3-Band Amp Tone Stack */}
      <div className="lp-pb-eq" aria-label="Live amp tone EQ">
        <span className="lp-group-label">Amp EQ</span>
        <label className="lp-slider lp-slider-fx">
          <span>Bass</span>
          <input
            type="range"
            min={-10}
            max={10}
            step={0.5}
            value={state.eq.bass}
            aria-label="Live amp bass"
            onChange={(e) => onUpdate({ eq: { bass: Number(e.currentTarget.value) } })}
          />
          <em>{state.eq.bass > 0 ? `+${state.eq.bass}` : state.eq.bass} dB</em>
        </label>
        <label className="lp-slider lp-slider-fx">
          <span>Mid</span>
          <input
            type="range"
            min={-10}
            max={10}
            step={0.5}
            value={state.eq.mid}
            aria-label="Live amp mid"
            onChange={(e) => onUpdate({ eq: { mid: Number(e.currentTarget.value) } })}
          />
          <em>{state.eq.mid > 0 ? `+${state.eq.mid}` : state.eq.mid} dB</em>
        </label>
        <label className="lp-slider lp-slider-fx">
          <span>Treble</span>
          <input
            type="range"
            min={-10}
            max={10}
            step={0.5}
            value={state.eq.treble}
            aria-label="Live amp treble"
            onChange={(e) => onUpdate({ eq: { treble: Number(e.currentTarget.value) } })}
          />
          <em>{state.eq.treble > 0 ? `+${state.eq.treble}` : state.eq.treble} dB</em>
        </label>
      </div>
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
  const [pedalsOpen, setPedalsOpen] = useState(false);
  const [micTipDismissed, setMicTipDismissed] = useState(false);
  const [tempoDraft, setTempoDraft] = useState<string | null>(null);
  const [barsDraft, setBarsDraft] = useState<string | null>(null);
  const [switchLedLit, setSwitchLedLit] = useState(false);
  const [liveBlockPos, setLiveBlockPos] = useState<{ block: number; repeat: number }>({ block: -1, repeat: 0 });
  const taps = useRef<number[]>([]);
  const roomRef = useRef<HTMLElement>(null);

  // Direct DOM refs for 60 fps ring sweep & waveform playhead cursors (zero React re-renders per frame).
  const arcRef = useRef<SVGCircleElement>(null);
  const needleRef = useRef<SVGGElement>(null);
  const dialReadoutRef = useRef<HTMLDivElement>(null);
  const strumRingRef = useRef<SVGCircleElement>(null);
  const cursorsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const lastBlockPosRef = useRef({ block: -1, repeat: 0 });

  const registerCursor = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) cursorsRef.current.set(id, el);
    else cursorsRef.current.delete(id);
  }, []);

  // Flash emerald LED whenever a pickup-switch impulse is detected.
  useEffect(() => {
    if (looper.switchFlashSerial === 0) return;
    setSwitchLedLit(true);
    const id = window.setTimeout(() => setSwitchLedLit(false), 420);
    return () => window.clearTimeout(id);
  }, [looper.switchFlashSerial]);

  const ring = useSummon(input, pad === null && looper.phase !== "recording" && looper.phase !== "overdubbing", () => setPad(0));

  // Smooth 60 fps playhead animation loop.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const p = looper.getPhase();
      const frac = p.playing && !p.countingIn ? p.phase : 0;
      if (arcRef.current) {
        arcRef.current.style.strokeDashoffset = `${(RING_C * (1 - frac)).toFixed(2)}`;
      }
      if (needleRef.current) {
        needleRef.current.style.transform = `rotate(${(frac * 360).toFixed(2)}deg)`;
      }
      if (
        p.arrangementBlockIndex !== lastBlockPosRef.current.block ||
        p.arrangementRepeatIndex !== lastBlockPosRef.current.repeat
      ) {
        lastBlockPosRef.current = { block: p.arrangementBlockIndex, repeat: p.arrangementRepeatIndex };
        setLiveBlockPos({ block: p.arrangementBlockIndex, repeat: p.arrangementRepeatIndex });
      }
      if (dialReadoutRef.current) {
        const take = looper.getTakeProgress();
        if (looper.phase === "count-in" || p.countingIn) {
          dialReadoutRef.current.textContent = `${p.countInBeat + 1}`;
        } else if (looper.pendingCut) {
          dialReadoutRef.current.textContent = `Bar ${looper.pendingCut.targetBars}…`;
        } else if (take && looper.phase === "recording") {
          dialReadoutRef.current.textContent = `Bar ${take.bar} · ${take.beat}`;
        } else if (take && looper.phase === "overdubbing") {
          dialReadoutRef.current.textContent =
            take.cycle > 1 ? `×${take.cycle} · Bar ${take.bar} · ${take.beat}` : `Bar ${take.bar} · ${take.beat}`;
        } else if (looper.phase === "armed-overdub" && p.playing) {
          const rem = Math.max(1, looper.totalBeats - p.beatInLoop);
          dialReadoutRef.current.textContent = `in ${rem}`;
        } else if (p.playing) {
          const blk = looper.arrangementMode && p.arrangementBlockIndex >= 0
            ? looper.blocks[p.arrangementBlockIndex]
            : null;
          dialReadoutRef.current.textContent = blk
            ? `${blk.name} · ${p.barIndex + 1}.${p.beatInBar + 1}`
            : `Bar ${p.barIndex + 1} · ${p.beatInBar + 1}`;
        } else if (looper.phase === "armed-strum") {
          dialReadoutRef.current.textContent = "Play…";
        } else if (looper.phase === "calibrating" && looper.calibration) {
          dialReadoutRef.current.textContent = `${looper.calibration.beatsPlayed}/${looper.calibration.totalBeats}`;
        } else if (looper.layers.length > 0) {
          dialReadoutRef.current.textContent = `${looper.activeBars} ${looper.activeBars === 1 ? "bar" : "bars"}`;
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

  // Keyboard & Bluetooth foot-pedal shortcuts (Space, S, U, C, O, 1-6, Escape).
  const keyState = useRef({ pad, syncOpen, pedalsOpen, onClose, looper });
  keyState.current = { pad, syncOpen, pedalsOpen, onClose, looper };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const inField = target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName);
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        if (keyState.current.pad !== null) setPad(null);
        else if (keyState.current.pedalsOpen) setPedalsOpen(false);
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
      } else if (event.key === "o" || event.key === "O") {
        event.preventDefault();
        keyState.current.looper.endTakeAtBar();
      } else if (event.key === "u" || event.key === "U") {
        event.preventDefault();
        keyState.current.looper.undoLayer();
      } else if (event.key === "c" || event.key === "C") {
        event.preventDefault();
        keyState.current.looper.toggleGrooveMute();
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

  const tempoLocked = looper.layers.length > 0 || looper.phase === "recording" || looper.phase === "count-in";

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
    if (tempoLocked) return;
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
    if (tempoLocked) return;
    const base = looper.barChoice === "free" ? looper.activeBars : looper.barChoice;
    looper.setBarChoice(clampLoopBars(base + delta));
  };

  const tap = () => {
    if (tempoLocked) return;
    const res = tapTempo(taps.current, performance.now());
    taps.current = res.taps;
    if (res.bpm !== null) looper.setBpm(res.bpm);
  };

  const primaryLabel = (() => {
    if (looper.pendingCut) {
      return `Locking bar ${looper.pendingCut.targetBars}…`;
    }
    switch (looper.phase) {
      case "empty":
        return looper.startMode === "on-strum" ? "Arm on strum" : "Record loop";
      case "armed-strum":
        return "Waiting for strum…";
      case "count-in":
        return "Counting in…";
      case "recording":
        return looper.barChoice === "free" ? "Cut & loop" : "Recording…";
      case "playing":
        return "Add track next Beat 1";
      case "armed-overdub":
        return "Cancel new track";
      case "overdubbing":
        return "Lock track";
      case "stopped":
        return "Play loop";
      case "calibrating":
        return "Calibrating…";
    }
  })();

  const dialSubLabel = (() => {
    if (looper.pendingCut) {
      return `Looping seamlessly on Beat 1`;
    }
    switch (looper.phase) {
      case "empty":
        return looper.switchTrigger
          ? "Flip pickup switch or Space"
          : looper.barChoice === "free"
            ? `${looper.bpm} bpm · Dynamic`
            : `${looper.bpm} bpm · Space`;
      case "armed-strum":
        return "Play chord or flip switch";
      case "count-in":
        return "Come in on Beat 1";
      case "recording":
        return looper.switchTrigger
          ? "Flip after last bar to loop"
          : looper.barChoice === "free"
            ? "Space after last bar"
            : "Auto-closes on Beat 1";
      case "playing":
        return looper.switchTrigger ? "Flip = add track · 2× flip = stop" : "Space to add track";
      case "armed-overdub":
        return "Next Beat 1 · 2× flip = stop";
      case "overdubbing":
        return looper.switchTrigger ? "Flip after last cycle to lock" : "Space after last cycle";
      case "stopped":
        return `${looper.bpm} bpm · Paused`;
      case "calibrating":
        return "Pluck on clicks";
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
    ? "Opening input…"
    : input.paused
      ? "Input paused"
      : listening
        ? "Guitar listening"
        : input.status === "error"
          ? "Reconnect guitar"
          : "Input off";

  const padRows: PadRow[] = [
    { label: "Back to looper" },
    { label: primaryLabel, value: "Space" },
    { label: looper.phase === "playing" ? "Pause loop" : "Play loop", value: "S" },
    { label: "Undo last layer", value: looper.canUndo ? `${looper.layers.length}` : "none" },
    { label: "Groove", value: looper.grooveMuted ? "muted" : looper.groove },
    { label: "Return to practice" },
  ];
  const padFire = [
    () => setPad(null),
    () => { looper.pedalPress(); setPad(null); },
    () => { looper.togglePlayStop(); setPad(null); },
    () => { looper.undoLayer(); setPad(null); },
    () => { looper.toggleGrooveMute(); setPad(null); },
    onClose,
  ];

  // Build ring beat tick geometry.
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
        {/* Top Setup & Groove Rail */}
        <section className="lp-setup-rail" data-pool="calm" aria-label="Loop settings">
          <div className="lp-setup-group" role="group" aria-label="Loop length in bars">
            <span className="lp-group-label">Bars</span>
            {BAR_CHOICES.map((choice: BarChoice) => (
              <button
                key={String(choice)}
                type="button"
                className={`lp-pill ${looper.barChoice === choice ? "is-on" : ""}`}
                disabled={tempoLocked}
                aria-pressed={looper.barChoice === choice}
                onClick={() => looper.setBarChoice(choice)}
              >
                {choice === "free" ? "Dynamic" : choice}
              </button>
            ))}
            <span className="lp-bar-stepper" aria-label="Custom bar count">
              <button
                type="button"
                className="lp-step-btn"
                disabled={tempoLocked || looper.activeBars <= MIN_LOOP_BARS}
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
                disabled={tempoLocked}
                value={barsDraft ?? (looper.barChoice === "free" ? looper.activeBars : looper.barChoice)}
                onChange={(e) => editCustomBars(e.currentTarget.value)}
                onBlur={commitCustomBars}
                onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
              />
              <button
                type="button"
                className="lp-step-btn"
                disabled={tempoLocked || looper.activeBars >= MAX_LOOP_BARS}
                aria-label="More bars"
                onClick={() => stepBars(1)}
              >
                +
              </button>
            </span>
            {looper.layers.length > 0 && looper.activeBars * 2 <= MAX_LOOP_BARS ? (
              <button
                type="button"
                className="lp-pill lp-align-pill"
                title="Double loop length by repeating existing tracks ×2 so you can overdub longer melodies"
                onClick={looper.doubleLoopLength}
              >
                ×2 Bars
              </button>
            ) : null}
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group lp-tempo-group">
            <span className="lp-group-label">Tempo</span>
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
            <label className="lp-meter-select" title="Beats per bar">
              <select
                aria-label="Beats per bar"
                disabled={tempoLocked}
                value={looper.beatsPerBar}
                onChange={(e) => looper.setBeatsPerBar(Number(e.currentTarget.value))}
              >
                {METERS.map((m) => <option key={m} value={m}>{m}/4</option>)}
              </select>
            </label>
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group" role="group" aria-label="Pickup switch control">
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
              title={
                looper.switchTrigger
                  ? looper.switchInputKind !== "interface"
                    ? "Pickup switch forced ON on a microphone input (typing or room clicks may trigger). Click to pause."
                    : "Pickup switch active on audio interface: flip to count in, flip after last bar to loop, flip while playing to add a track, double-flip to stop."
                  : looper.switchTriggerMode === "auto"
                    ? "Auto-paused on built-in/room microphone so typing & room noise won't false-trigger. Auto-enables when your guitar interface is plugged in (click to force on)."
                    : "Pickup switch trigger off. Click to enable."
              }
              onClick={looper.toggleSwitchTrigger}
            >
              <span className={`lp-switch-led ${switchLedLit ? "is-lit" : ""}`} aria-hidden="true" />
              <span>
                {looper.switchTrigger
                  ? looper.switchInputKind !== "interface"
                    ? "Switch · mic on"
                    : "Switch"
                  : looper.switchTriggerMode === "auto" && looper.switchInputKind === "mic"
                    ? "Switch · mic off"
                    : "Switch"}
              </span>
            </button>
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group" role="group" aria-label="Recording input channel">
            <span className="lp-group-label">In</span>
            {INPUT_CHANNEL_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`lp-pill ${looper.inputChannel === opt.id ? "is-on" : ""}`}
                aria-pressed={looper.inputChannel === opt.id}
                title={opt.hint}
                onClick={() => looper.setInputChannel(opt.id)}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group" role="group" aria-label="Start mode">
            <span className="lp-group-label">Start</span>
            <button
              type="button"
              className={`lp-pill ${looper.startMode === "count-in" ? "is-on" : ""}`}
              aria-pressed={looper.startMode === "count-in"}
              onClick={() => looper.setStartMode("count-in")}
            >
              Count-in
            </button>
            <button
              type="button"
              className={`lp-pill ${looper.startMode === "on-strum" ? "is-on" : ""}`}
              aria-pressed={looper.startMode === "on-strum"}
              title="Arm and begin recording automatically on your first guitar strum"
              onClick={() => looper.setStartMode("on-strum")}
            >
              On strum
            </button>
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group" role="group" aria-label="Groove companion">
            <span className="lp-group-label">Groove</span>
            {GROOVE_STYLES.map((g) => (
              <button
                key={g.id}
                type="button"
                className={`lp-pill ${looper.groove === g.id && !looper.grooveMuted ? "is-on" : ""}`}
                aria-pressed={looper.groove === g.id && !looper.grooveMuted}
                onClick={() => {
                  if (looper.groove === g.id && g.id !== "off") looper.toggleGrooveMute();
                  else looper.setGroove(g.id);
                }}
              >
                {g.label}
              </button>
            ))}
          </div>

          <span className="gt-rail-sep" aria-hidden="true" />

          <div className="lp-setup-group">
            <button
              type="button"
              className={`lp-pill lp-mon-pill ${
                looper.monitorMode === "live"
                  ? looper.switchInputKind === "mic"
                    ? "is-warn-on"
                    : "is-on"
                  : looper.monitorMode === "rec"
                    ? "is-warn-on"
                    : ""
              }`}
              aria-pressed={looper.monitorMode !== "off"}
              title={
                looper.monitorMode === "live"
                  ? "Headphone monitor LIVE (hearing guitar + pedals centered in both ears). Click to switch to Rec-only or Off."
                  : looper.monitorMode === "rec"
                    ? "Headphone monitor REC ONLY (hear guitar while recording). Click to turn Off."
                    : "Turn ON live headphone monitoring so you hear your guitar & pedals in your headphones while recording and jamming (use headphones to prevent speaker feedback)."
              }
              onClick={looper.toggleMonitor}
            >
              <span>
                {looper.monitorMode === "live"
                  ? "Mon · Live"
                  : looper.monitorMode === "rec"
                    ? "Mon · Rec"
                    : "Mon · Off"}
              </span>
            </button>

            <button
              type="button"
              className={`lp-pill lp-pedals-pill ${pedalsOpen || countActivePedals(looper.pedalboard) > 0 ? "is-on" : ""}`}
              aria-expanded={pedalsOpen}
              title="Live guitar stompbox pedalboard (Comp, Drive/Fuzz, Auto-Wah, Phaser, Chorus, Tremolo, Synced Delay, Reverb) + headphone output"
              onClick={() => setPedalsOpen((v) => !v)}
            >
              <span>
                {countActivePedals(looper.pedalboard) > 0
                  ? `Pedals · ${countActivePedals(looper.pedalboard)}`
                  : "Pedals"}
              </span>
            </button>

            <button
              type="button"
              className={`lp-pill lp-align-pill ${looper.autoAlign ? "is-on" : ""}`}
              aria-pressed={looper.autoAlign}
              title="Automatically shift & gently tighten recorded tracks into the pocket"
              onClick={looper.toggleAutoAlign}
            >
              <Glyph name="spark" size={13} />
              <span>Auto-Align</span>
            </button>
            <button
              type="button"
              className={`lp-pill lp-sync-pill ${syncOpen ? "is-on" : ""}`}
              aria-expanded={syncOpen}
              title="Calibrate round-trip latency, switch sensitivity & monitoring"
              onClick={() => setSyncOpen((v) => !v)}
            >
              <span>Sync · {looper.roundTripMs} ms</span>
            </button>
          </div>
        </section>

        {/* Collapsible Live Guitar Pedalboard & Headphone Monitor */}
        {pedalsOpen ? (
          <PedalboardPanel
            state={looper.pedalboard}
            monitorMode={looper.monitorMode}
            printPedals={looper.printPedals}
            isMicInput={looper.switchInputKind === "mic"}
            outputs={outputs}
            onSetMonitorMode={looper.setMonitorMode}
            onChooseOutput={chooseOutput}
            onUpdate={looper.updatePedalboard}
            onApplyPreset={looper.applyPedalPreset}
            onReset={looper.resetPedalboard}
            onTogglePrint={looper.togglePrintPedals}
          />
        ) : null}

        {/* Expandable Sync Calibration & Defaults Drawer */}
        {syncOpen ? (
          <section className="lp-sync-panel" data-pool="calm" aria-label="Sync calibration and looper feel">
            <div className="lp-sync-row">
              <div>
                <strong>Round-trip sync ({looper.roundTripMs} ms)</strong>
                <p>
                  {looper.latencyCalibrated
                    ? "Calibrated for this audio setup. Overdubs are automatically shifted back so they sit dead on Beat 1."
                    : "Estimated from your audio device. Run a quick 10-click Sync Check for razor-tight overdubs."}
                </p>
              </div>
              {looper.phase === "calibrating" ? (
                <button type="button" className="lp-action-btn is-danger" onClick={looper.cancelCalibration}>
                  Cancel check
                </button>
              ) : (
                <button type="button" className="lp-action-btn is-primary" onClick={looper.startCalibration}>
                  Run 10-click Sync Check
                </button>
              )}
            </div>
            {looper.calibration ? (
              <p className="lp-calib-live" role="status">
                {looper.calibration.message} ({looper.calibration.beatsPlayed}/{looper.calibration.totalBeats} clicks · {looper.calibration.heardCount} hits heard)
              </p>
            ) : null}
            <div className="lp-sync-controls">
              <label className="lp-slider">
                <span>Sync trim</span>
                <input
                  type="range"
                  min={-120}
                  max={180}
                  step={2}
                  value={looper.offsetTrimMs}
                  onChange={(e) => looper.setOffsetTrimMs(Number(e.currentTarget.value))}
                />
                <em>{looper.offsetTrimMs > 0 ? `+${looper.offsetTrimMs}` : looper.offsetTrimMs} ms</em>
              </label>

              <label className="lp-slider">
                <span>Default tighten</span>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={looper.defaultTighten}
                  onChange={(e) => looper.setDefaultTighten(Number(e.currentTarget.value))}
                />
                <em>{looper.defaultTighten}%</em>
              </label>

              <div className="lp-setup-group" role="group" aria-label="Pickup switch sensitivity">
                <span className="lp-group-label">Switch sens</span>
                {SWITCH_SENS_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`lp-pill ${looper.switchSensitivity === opt.id ? "is-on" : ""}`}
                    aria-pressed={looper.switchSensitivity === opt.id}
                    onClick={() => looper.setSwitchSensitivity(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className={`lp-pill ${looper.autoFadeClick ? "is-on" : ""}`}
                aria-pressed={looper.autoFadeClick}
                title="Automatically mute plain click once Layer 1 is looping"
                onClick={looper.toggleAutoFadeClick}
              >
                Auto-fade click
              </button>

              <button
                type="button"
                className={`lp-pill ${looper.monitorMode !== "off" ? "is-warn-on" : ""}`}
                aria-pressed={looper.monitorMode !== "off"}
                title="Live headphone monitoring — cycles Off / Live / Rec only (use headphones to avoid speaker feedback)"
                onClick={looper.toggleMonitor}
              >
                Monitor {looper.monitorMode === "live" ? "Live (headphones)" : looper.monitorMode === "rec" ? "Rec only" : "off"}
              </button>
            </div>
          </section>
        ) : null}

        {/* Centerpiece: Engraved Circular Loop Dial + Pedal Actions */}
        <section className="lp-stage" aria-label="Loop transport">
          <div className="lp-dial-card" data-pool="calm">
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
                <span className="lp-dial-kicker">{primaryLabel}</span>
                <div ref={dialReadoutRef} className="lp-dial-readout">
                  {looper.barChoice === "free" ? "Dynamic" : `${looper.barChoice} ${looper.barChoice === 1 ? "bar" : "bars"}`}
                </div>
                <span className="lp-dial-sub">{dialSubLabel}</span>
              </div>
            </button>

            <div className="lp-pedal-bar">
              <button type="button" className="lp-action-btn is-primary" onClick={looper.pedalPress}>
                <Glyph name={looper.phase === "playing" || looper.phase === "empty" ? "record" : "play"} size={14} />
                <span>{primaryLabel}</span>
                <kbd>Space</kbd>
              </button>

              {looper.phase === "recording" || looper.phase === "overdubbing" ? (
                <button
                  type="button"
                  className={`lp-action-btn ${looper.pendingCut ? "is-warn" : ""}`}
                  title="Cut cleanly at the most recent full bar (or snap if within 1/2 beat of finishing) and loop immediately in-phase"
                  onClick={looper.endTakeAtBar}
                >
                  <span>Cut last bar</span>
                  <kbd>O</kbd>
                </button>
              ) : null}

              <button
                type="button"
                className="lp-action-btn"
                disabled={looper.phase === "empty" || looper.phase === "calibrating"}
                onClick={looper.togglePlayStop}
              >
                <span>{looper.phase === "stopped" ? "Play" : "Stop"}</span>
                <kbd>S</kbd>
              </button>

              <button
                type="button"
                className="lp-action-btn"
                disabled={!looper.canUndo}
                onClick={looper.undoLayer}
              >
                <span>Undo</span>
                <kbd>U</kbd>
              </button>

              <button
                type="button"
                className="lp-action-btn"
                disabled={looper.layers.length === 0}
                onClick={looper.clearAll}
              >
                <span>Clear</span>
              </button>

              <button
                type="button"
                className="lp-action-btn"
                disabled={looper.layers.length === 0}
                onClick={looper.exportWav}
                title={looper.arrangementMode ? "Render full arranged song with FX as stereo WAV" : "Render loop mix with FX as stereo WAV"}
              >
                <Glyph name="download" size={14} />
                <span>{looper.arrangementMode ? "Song WAV" : "WAV"}</span>
              </button>
            </div>

            <p className={`lp-status-line ${looper.error ? "is-error" : ""}`} role="status">
              {looper.error || looper.statusNote}
            </p>

            {showMicAudioTip ? (
              <div className="lp-mic-tip" role="note">
                <span>
                  <strong>Built-in mic:</strong>{" "}
                  {browserDspActive
                    ? "Your browser/OS has noise suppression or Voice Isolation active — switch the orange mic icon in the menu bar to Standard so guitar sustain isn't crushed, and wear headphones so playback doesn't bleed into new tracks."
                    : "Wear headphones so drums & Track 1 don't bleed from speakers into new tracks, and check the orange macOS menu-bar mic icon is set to Standard (Voice Isolation crushes guitar)."}
                </span>
                <button
                  type="button"
                  className="lp-mini-btn"
                  aria-label="Dismiss microphone tip"
                  onClick={() => setMicTipDismissed(true)}
                >
                  <Glyph name="close" size={11} />
                </button>
              </div>
            ) : null}
          </div>
        </section>

        {/* Multi-Track Layers + Song Block Arranger */}
        {looper.layers.length > 0 ? (
          <>
            <section className="lp-layers" aria-label="Loop layers">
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

            <ArrangementPanel
              layers={looper.layers}
              blocks={looper.blocks}
              arrangementMode={looper.arrangementMode}
              soloBlockId={looper.soloBlockId}
              activeBars={looper.activeBars}
              beatsPerBar={looper.beatsPerBar}
              bpm={looper.bpm}
              activeBlockIndex={liveBlockPos.block}
              activeRepeatIndex={liveBlockPos.repeat}
              onSetMode={looper.setArrangementMode}
              onAutoBuild={looper.autoBuildArrangement}
              onAddBlock={looper.addBlock}
              onUpdateBlock={looper.updateBlock}
              onToggleBlockLayer={looper.toggleBlockLayer}
              onDuplicateBlock={looper.duplicateBlock}
              onMoveBlock={looper.moveBlock}
              onRemoveBlock={looper.removeBlock}
              onToggleSoloBlock={looper.toggleSoloBlock}
            />
          </>
        ) : (
          <section className="lp-tips" data-pool="calm" aria-label="How this looper helps you lock in">
            <div>
              <strong>Pickup-switch hands-free</strong>
              <span>Flip Treble/Rhythm to count in &amp; record, flip after your last full bar to cut cleanly &amp; loop in-phase, or double-flip to stop.</span>
            </div>
            <div>
              <strong>Any bar length + FX rack</strong>
              <span>Pick any length from 1–64 bars (or Free), then sculpt every track with Drive, Chorus, synced Tape Delay, Reverb &amp; Comp.</span>
            </div>
            <div>
              <strong>Mix &amp; arrange in blocks</strong>
              <span>Stack your recorded tracks into repeatable song sections (Intro, Verse, Chorus, Outro) and export the full mix with FX.</span>
            </div>
          </section>
        )}

        {/* Shared Instrument Room Footer */}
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
              <button type="button" className="guitar-tools-resume" onClick={() => void input.start()}>Resume listening</button>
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
