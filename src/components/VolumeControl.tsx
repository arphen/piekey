import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useOutputs } from "../audio/output";
import { useToneBankStatus } from "../audio/sampleBank";
import { useGuitarTone, type GuitarTone } from "../audio/tone";
import {
  MASTER_PRESETS,
  MAX_CATEGORY,
  MAX_MASTER,
  MIN_CATEGORY,
  MIN_MASTER,
  useAudioVolume,
  type AudioCategory,
} from "../audio/volume";
import { previewSound } from "../song/cues";
import { Glyph, type UtilityGlyphName } from "./Glyph";
import "./volume-control.css";

const BALANCE_ROWS: { key: AudioCategory; label: string; hint: string }[] = [
  { key: "band", label: "Band", hint: "Chords, bass, drums and ear trainer" },
  { key: "melody", label: "Melody", hint: "Guide guitar, score melody and demos" },
  { key: "click", label: "Click & cues", hint: "Metronome, count-in, chimes and hints" },
];

function speakerGlyph(master: number, muted: boolean): UtilityGlyphName {
  if (muted || master <= 0) return "volumeMute";
  if (master <= 55) return "volumeLow";
  return "volume";
}

interface VolumePanelProps {
  compact?: boolean;
  outputs?: ReturnType<typeof useOutputs>;
  showDevice?: boolean;
}

/** Master output level (0–200% with peak-limited boost), mute, mix balance, guitar tone, test chime and device picker. */
export function VolumePanel({ compact = false, outputs, showDevice = false }: VolumePanelProps) {
  const vol = useAudioVolume();
  const { tone, setTone, options: toneOptions } = useGuitarTone();
  const bankStatus = useToneBankStatus(tone);
  const [testing, setTesting] = useState(false);
  const testTimer = useRef<number | null>(null);

  useEffect(() => () => {
    if (testTimer.current !== null) window.clearTimeout(testTimer.current);
  }, []);

  const effectiveMuted = vol.muted || vol.master <= 0;
  const shownMaster = effectiveMuted ? 0 : vol.master;
  const boosted = !effectiveMuted && vol.master > 100;
  const masterPct = (shownMaster / MAX_MASTER) * 100;
  const activeToneOption = toneOptions.find((o) => o.id === tone) ?? toneOptions[0];

  const runPreview = useCallback((overrideTone?: GuitarTone) => {
    if (testTimer.current !== null) window.clearTimeout(testTimer.current);
    setTesting(true);
    void previewSound(overrideTone);
    testTimer.current = window.setTimeout(() => {
      testTimer.current = null;
      setTesting(false);
    }, 750);
  }, []);

  const chooseTone = useCallback(
    (next: GuitarTone) => {
      setTone(next);
      if (!effectiveMuted) runPreview(next);
    },
    [setTone, effectiveMuted, runPreview],
  );

  return (
    <div className={`vol-panel ${compact ? "is-compact" : ""} ${boosted ? "is-boost" : ""} ${effectiveMuted ? "is-muted" : ""}`}>
      <div className="vol-head">
        <span className="vol-title">Output volume</span>
        <div className="vol-head-actions">
          <button
            type="button"
            className={`vol-chip ${testing ? "is-testing" : ""}`}
            onClick={() => runPreview()}
            disabled={effectiveMuted}
            title={effectiveMuted ? "Unmute to hear a test chord" : "Play a short guitar chord at the current volume"}
          >
            Test
          </button>
          {!vol.isDefault ? (
            <button type="button" className="vol-chip" onClick={vol.reset} title="Reset output volume and balance to 100%">
              Reset
            </button>
          ) : null}
        </div>
      </div>

      <div className="vol-master">
        <button
          type="button"
          className={`vol-mute ${effectiveMuted ? "is-on" : ""}`}
          aria-pressed={effectiveMuted}
          aria-label={effectiveMuted ? "Unmute sound" : "Mute sound"}
          title={effectiveMuted ? "Unmute sound" : "Mute sound"}
          onClick={vol.toggleMute}
        >
          <Glyph name={speakerGlyph(vol.master, vol.muted)} size={17} />
        </button>

        <div className="vol-track-wrap is-master" style={{ "--vol-fill": `${masterPct}%` } as CSSProperties}>
          <span className="vol-unity" aria-hidden="true" />
          <input
            type="range"
            className="vol-range"
            min={MIN_MASTER}
            max={MAX_MASTER}
            step={5}
            value={shownMaster}
            aria-label="Master output volume"
            aria-valuetext={effectiveMuted ? "Muted" : boosted ? `${vol.master}% boost` : `${vol.master}%`}
            onChange={(e) => vol.set({ master: Number(e.target.value) })}
          />
        </div>

        <span className={`vol-readout ${boosted ? "is-boost" : ""}`}>
          {effectiveMuted ? "Muted" : `${vol.master}%`}
        </span>
      </div>

      <div className="vol-presets" role="group" aria-label="Volume presets">
        {MASTER_PRESETS.map((preset) => {
          const active = !effectiveMuted && vol.master === preset;
          const isBoostPreset = preset > 100;
          return (
            <button
              key={preset}
              type="button"
              className={`vol-preset ${active ? "is-on" : ""} ${isBoostPreset ? "is-boost" : ""}`}
              aria-pressed={active}
              onClick={() => vol.set({ master: preset, muted: false })}
            >
              {preset}%
            </button>
          );
        })}
      </div>

      {boosted ? (
        <p className="vol-caption is-boost">Boost active · peak-limited to stay clean</p>
      ) : null}

      <div className="vol-section">
        <span className="vol-subhead">Balance</span>
        <div className="vol-balances">
          {BALANCE_ROWS.map((row) => {
            const val = vol[row.key];
            const pct = (val / MAX_CATEGORY) * 100;
            const rowBoost = val > 100;
            return (
              <label key={row.key} className="vol-bal-row" title={row.hint}>
                <span className="vol-bal-label">{row.label}</span>
                <span
                  className={`vol-track-wrap is-bal ${rowBoost ? "is-boost" : ""}`}
                  style={{ "--vol-fill": `${pct}%` } as CSSProperties}
                >
                  <span className="vol-unity is-bal" aria-hidden="true" />
                  <input
                    type="range"
                    className="vol-range"
                    min={MIN_CATEGORY}
                    max={MAX_CATEGORY}
                    step={5}
                    value={val}
                    aria-label={`${row.label} volume`}
                    aria-valuetext={`${val}%`}
                    onChange={(e) => vol.set({ [row.key]: Number(e.target.value) })}
                  />
                </span>
                <span className={`vol-bal-val ${val === 0 ? "is-zero" : rowBoost ? "is-boost" : ""}`}>
                  {val}%
                </span>
              </label>
            );
          })}
        </div>
      </div>

      <div className="vol-section">
        <div className="vol-tone-head">
          <span className="vol-subhead">Guitar tone</span>
          {bankStatus === "loading" ? <span className="vol-tone-status">Loading samples…</span> : null}
          {bankStatus === "error" && tone !== "synth" ? <span className="vol-tone-status">Using built-in synth</span> : null}
        </div>
        <div className="vol-presets" role="group" aria-label="Guitar tone">
          {toneOptions.map((opt) => {
            const active = tone === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                className={`vol-preset vol-tone-btn ${active ? "is-on" : ""}`}
                aria-pressed={active}
                title={opt.hint}
                onClick={() => chooseTone(opt.id)}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
        <p className="vol-caption">{activeToneOption.hint}</p>
      </div>

      {showDevice && outputs?.supported ? (
        <div className="vol-section">
          <label className="vol-device">
            <span className="vol-subhead">Sound output</span>
            <select
              value={outputs.id}
              onChange={(e) => void outputs.choose(e.target.value)}
              aria-label="audio output"
            >
              {outputs.devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : null}
    </div>
  );
}

/** Always-available topbar output volume control with an abyssal glass popover. */
export function VolumeControl() {
  const vol = useAudioVolume();
  const outputs = useOutputs();
  const [open, setOpen] = useState(false);
  const openRef = useRef(open);
  openRef.current = open;
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  // Close on Escape before room-level Escape traps (Tuner, Metronome, Practice room) see it.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!openRef.current || event.key !== "Escape") return;
      event.stopImmediatePropagation();
      event.stopPropagation();
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    return () => document.removeEventListener("pointerdown", onPointer, true);
  }, [open]);

  const effectiveMuted = vol.muted || vol.master <= 0;
  const boosted = !effectiveMuted && vol.master > 100;
  const shortLabel = effectiveMuted ? "Muted" : `${vol.master}%`;

  return (
    <div ref={rootRef} className={`vol-control ${open ? "is-open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className={`device-sync-trigger shell-volume ${effectiveMuted ? "is-muted" : ""} ${boosted ? "is-boost" : ""}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Output volume, ${effectiveMuted ? "muted" : boosted ? `${vol.master}% boost` : `${vol.master}%`}`}
        title={`Output volume (${shortLabel})`}
        onClick={() => setOpen((v) => !v)}
      >
        <Glyph name={speakerGlyph(vol.master, vol.muted)} size={19} />
        <span className="vol-trigger-val">{shortLabel}</span>
      </button>

      {open ? (
        <div className="vol-popover" role="dialog" aria-label="Output volume">
          <VolumePanel outputs={outputs} showDevice />
        </div>
      ) : null}
    </div>
  );
}
