import { memo, useMemo, useState } from "react";
import { AUTOTUNE_SCALES } from "./autotune";
import { DRIVE_TYPES, KEY_OPTIONS } from "./EffectsPanel";
import { REVERB_TYPES } from "./fxDsp";
import { Knob, Lcd, PanelIcon, Pips } from "./panel";
import { DELAY_DIVISIONS, FX_PRESETS, TONE_ORDER, TONE_PRESETS, VOCAL_FX_PRESETS, type LayerFx } from "./presets";
import { type LooperLayer, type LooperLayerPatch } from "./looperApi";

const TONE_OPTIONS = TONE_ORDER.map((id) => ({ id, label: TONE_PRESETS[id].shortLabel }));

const AMOUNTS = ["drive", "chorus", "doubler", "delay", "reverb", "comp", "air", "deEss", "lofi"] as const;

function activeFxCount(fx: LayerFx, autotune: number): number {
  return AMOUNTS.filter((k) => (fx[k] ?? 0) > 2).length + (autotune > 0 ? 1 : 0);
}

/** The effects preset a track is at: every amount equal, and the modes of the effects that sound. */
function trackPreset(presets: typeof FX_PRESETS, fx: LayerFx): string | null {
  const hit = presets.find(
    (p) =>
      AMOUNTS.every((k) => (p.fx[k] ?? 0) === (fx[k] ?? 0)) &&
      (fx.drive === 0 || p.fx.driveType === fx.driveType) &&
      (fx.reverb === 0 || p.fx.reverbType === fx.reverbType) &&
      (fx.delay === 0 || (p.fx.delayDiv === fx.delayDiv && Boolean(p.fx.pingPong) === Boolean(fx.pingPong))),
  );
  return hit?.id ?? null;
}

export function formatPan(pan: number): string {
  if (Math.abs(pan) < 0.04) return "C";
  const pct = Math.round(Math.abs(pan) * 100);
  return pan < 0 ? `${pct}L` : `${pct}R`;
}

/** One recorded track in one row. Its sound opens underneath as a strip of knobs. */
export const TrackLane = memo(function TrackLane({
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
  const { fx, name } = layer;
  const totalBeats = bars * beatsPerBar;
  const repeats = Math.round(bars / Math.max(1, layer.nativeBars));
  const fxCount = activeFxCount(fx, layer.autotune.amount);
  const isVoice = layer.tone === "voice";
  // Each kind of track shows its own effects; anything already in use stays reachable
  const showGuitar = !isVoice || fx.drive > 0 || fx.chorus > 0;
  const showVoice = isVoice || layer.autotune.amount > 0 || (fx.doubler ?? 0) + (fx.air ?? 0) + (fx.deEss ?? 0) + fx.lofi > 0;

  const wavePath = useMemo(() => {
    const peaks = layer.peaks;
    if (peaks.length === 0) return "";
    const mid = 34;
    const amp = 30;
    const step = 1000 / peaks.length;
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

  const timing = [
    layer.pocketShiftMs !== 0 ? `shifted ${layer.pocketShiftMs}ms` : "",
    layer.tighten > 0 && layer.alignedCount > 0 && layer.medianErrorBeforeMs !== null && layer.medianErrorAfterMs !== null
      ? `timing ±${layer.medianErrorBeforeMs} → ±${layer.medianErrorAfterMs}ms`
      : "",
  ].filter(Boolean).join(", ");

  const setFx = (patch: Partial<LayerFx>) => onUpdate(layer.id, { fx: patch });
  const amount = (label: string, spoken: string, key: (typeof AMOUNTS)[number]) => (
    <Knob label={label} ariaLabel={`${name} ${spoken}`} min={0} max={100} value={fx[key] ?? 0} readout={`${fx[key] ?? 0}%`} onChange={(v) => setFx({ [key]: v })} onReset={() => setFx({ [key]: 0 })} />
  );

  return (
    <article className={`lp-layer ${layer.muted ? "is-muted" : ""} ${soloed ? "is-solo" : ""} ${isVoice ? "is-voice" : ""}`} data-pool="calm">
      <div className="lp-layer-head">
        <div className="lp-layer-title" title={timing || undefined}>
          <span className="lp-layer-num">{index + 1}</span>
          <input
            type="text"
            className="lp-layer-name-input"
            aria-label={`Track ${index + 1} name`}
            value={name}
            maxLength={24}
            onChange={(e) => onUpdate(layer.id, { name: e.currentTarget.value })}
          />
        </div>

        <div className="lp-wave-wrap" title={repeats > 1 ? `${layer.nativeBars} bars, repeated ${repeats} times` : undefined}>
          <svg className="lp-wave-svg" viewBox="0 0 1000 68" preserveAspectRatio="none" aria-hidden="true">
            <line className="lp-wave-axis" x1="0" y1="34" x2="1000" y2="34" />
            {Array.from({ length: totalBeats }, (_, b) => {
              if (b === 0) return null;
              const x = (b / totalBeats) * 1000;
              const isBar = b % beatsPerBar === 0;
              const isRepeat = isBar && repeats > 1 && (b / beatsPerBar) % layer.nativeBars === 0;
              return <line key={b} className={`lp-wave-grid ${isRepeat ? "is-repeat" : isBar ? "is-bar" : ""}`} x1={x} y1="2" x2={x} y2="66" />;
            })}
            {wavePath ? <path className="lp-wave-fill" d={wavePath} /> : null}
          </svg>
          <div className="lp-wave-cursor" ref={(el) => registerCursor(layer.id, el)} aria-hidden="true" />
        </div>

        <div className="lp-layer-actions">
          <Knob
            ariaLabel={`${name} volume`}
            min={0}
            max={120}
            value={Math.round(layer.volume * 100)}
            readout={`${Math.round(layer.volume * 100)}%`}
            title="Volume"
            onChange={(v) => onUpdate(layer.id, { volume: v / 100 })}
            onReset={() => onUpdate(layer.id, { volume: 1 })}
          />
          <button type="button" className={`lp-key ${layer.muted ? "is-rec" : ""}`} aria-pressed={layer.muted} aria-label={`Mute ${name}`} title={`Mute (${index + 1})`} onClick={() => onUpdate(layer.id, { muted: !layer.muted })}>
            M
          </button>
          <button type="button" className={`lp-key ${soloed ? "is-amber" : ""}`} aria-pressed={soloed} aria-label={`Solo ${name}`} title="Solo" onClick={() => onSolo(layer.id)}>
            S
          </button>
          <button
            type="button"
            className={`lp-key lp-sound-btn ${open ? "is-on" : ""}`}
            aria-expanded={open}
            aria-label={`${name} sound: ${TONE_PRESETS[layer.tone].shortLabel}, ${fxCount} effects`}
            title="Sound"
            onClick={() => setOpen((v) => !v)}
          >
            <span>{TONE_PRESETS[layer.tone].shortLabel}</span>
            <Pips count={fxCount} />
          </button>
          <button type="button" className="lp-key is-quiet" aria-label={`Delete ${name}`} title="Delete (R brings it back)" onClick={() => onRemove(layer.id)}>
            <PanelIcon name="close" size={12} />
          </button>
        </div>
      </div>

      {open ? (
        <div className="lp-strip" role="group" aria-label={`${name} sound`}>
          <div className="lp-strip-cell">
            <Lcd value={layer.tone} options={TONE_OPTIONS} ariaLabel={`${name} tone`} onChange={(tone) => onUpdate(layer.id, { tone })} />
            <div className="lp-knobs">
              <Knob label="Pan" ariaLabel={`${name} stereo pan`} min={-80} max={80} value={Math.round(layer.pan * 100)} readout={formatPan(layer.pan)} onChange={(v) => onUpdate(layer.id, { pan: v / 100 })} onReset={() => onUpdate(layer.id, { pan: 0 })} />
              <Knob label="Tight" ariaLabel={`${name} groove tighten`} title="Pulls timing toward the beat" min={0} max={100} step={5} value={layer.tighten} readout={`${layer.tighten}%`} onChange={(v) => onUpdate(layer.id, { tighten: v })} onReset={() => onUpdate(layer.id, { tighten: 0 })} />
              <Knob label="Shift" ariaLabel={`${name} timing shift`} title="Moves the track earlier or later" min={-120} max={120} step={5} value={Math.max(-120, Math.min(120, layer.pocketShiftMs))} readout={`${layer.pocketShiftMs}ms`} onChange={(v) => onUpdate(layer.id, { pocketShiftMs: v })} onReset={() => onUpdate(layer.id, { pocketShiftMs: 0 })} />
              <button type="button" className="lp-key" aria-label={`Snap ${name} to the beat`} title="Snap to the beat" onClick={() => onAutoAlign(layer.id)}>
                <PanelIcon name="snap" size={13} />
              </button>
            </div>
          </div>

          {showGuitar ? (
            <div className="lp-strip-cell is-guitar">
              <div className="lp-strip-lcds">
                <Lcd value={trackPreset(FX_PRESETS, fx)} options={FX_PRESETS} ariaLabel={`${name} effects preset`} placeholder="FX" onChange={(id) => setFx({ ...FX_PRESETS.find((p) => p.id === id)!.fx })} />
                <Lcd value={fx.driveType ?? "od"} options={DRIVE_TYPES} ariaLabel={`${name} drive type`} onChange={(driveType) => setFx({ driveType })} />
              </div>
              <div className="lp-knobs">
                {amount("Drive", "drive", "drive")}
                {isVoice ? null : amount("Comp", "compression", "comp")}
                {amount("Chorus", "chorus", "chorus")}
              </div>
            </div>
          ) : null}

          {showVoice ? (
            <div className="lp-strip-cell is-vocal">
              <div className="lp-strip-lcds">
                {isVoice ? (
                  <Lcd
                    value={trackPreset(VOCAL_FX_PRESETS, fx)}
                    options={VOCAL_FX_PRESETS}
                    ariaLabel={`${name} vocal preset`}
                    placeholder="FX"
                    onChange={(id) => {
                      const preset = VOCAL_FX_PRESETS.find((p) => p.id === id)!;
                      onUpdate(layer.id, {
                        fx: { ...preset.fx },
                        ...(preset.autotuneAmount !== undefined ? { autotune: { amount: preset.autotuneAmount } } : {}),
                      });
                    }}
                  />
                ) : null}
                <Lcd value={layer.autotune.scale} options={AUTOTUNE_SCALES} ariaLabel={`${name} autotune scale`} onChange={(scale) => onUpdate(layer.id, { autotune: { scale } })} />
                {layer.autotune.scale !== "chromatic" ? (
                  <Lcd value={layer.autotune.key} options={KEY_OPTIONS} ariaLabel={`${name} autotune key`} onChange={(key) => onUpdate(layer.id, { autotune: { key } })} />
                ) : null}
              </div>
              <div className="lp-knobs">
                <Knob label="Pitch" ariaLabel={`${name} autotune strength`} min={0} max={100} step={5} value={layer.autotune.amount} readout={`${layer.autotune.amount}%`} onChange={(v) => onUpdate(layer.id, { autotune: { amount: v } })} onReset={() => onUpdate(layer.id, { autotune: { amount: 0 } })} />
                {isVoice ? amount("Comp", "compression", "comp") : null}
                {amount("Double", "vocal doubler", "doubler")}
                {amount("Air", "vocal air", "air")}
                {amount("De-ess", "de-esser", "deEss")}
                {amount("Radio", "radio filter", "lofi")}
              </div>
            </div>
          ) : null}

          <div className="lp-strip-cell is-space">
            <div className="lp-strip-lcds">
              <button type="button" className={`lp-key ${fx.pingPong ? "is-on" : ""}`} aria-pressed={Boolean(fx.pingPong)} aria-label={`${name} ping-pong echo`} title="Ping-pong: repeats jump between left and right" onClick={() => setFx({ pingPong: !fx.pingPong })}>
                <PanelIcon name="bounce" size={13} />
              </button>
              <Lcd value={fx.delayDiv} options={DELAY_DIVISIONS} ariaLabel={`${name} echo time`} onChange={(delayDiv) => setFx({ delayDiv })} />
              <Lcd value={fx.reverbType ?? (isVoice ? "plate" : "room")} options={REVERB_TYPES} ariaLabel={`${name} reverb type`} onChange={(reverbType) => setFx({ reverbType })} />
            </div>
            <div className="lp-knobs">
              {amount("Echo", "delay", "delay")}
              {amount("Reverb", "reverb", "reverb")}
            </div>
          </div>
        </div>
      ) : null}
    </article>
  );
});
