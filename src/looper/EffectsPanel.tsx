import { memo, useEffect, useRef, type ReactNode } from "react";
import { AUTOTUNE_KEYS, AUTOTUNE_SCALES } from "./autotune";
import { CAB_TYPES, REVERB_TYPES, type DriveType } from "./fxDsp";
import { Knob, Lcd, matchPreset, PanelIcon, PresetKeys } from "./panel";
import {
  PEDAL_DESCRIPTIONS,
  PEDALBOARD_PRESETS,
  type MonitorMeters,
  type MonitorRuntimeState,
  type MonitorSettings,
  type MonitorSettingsPatch,
  type PedalboardPatch,
  type PedalboardState,
} from "./pedalboard";
import { DELAY_DIVISIONS } from "./presets";
import {
  VOCAL_BOARD_PRESETS,
  VOCAL_DELAY_DIVISIONS,
  VOCAL_MODULE_DESCRIPTIONS,
  type VocalBoardPatch,
  type VocalBoardState,
} from "./vocalboard";

export type FxRigTab = "guitar" | "vocal";

export const DRIVE_TYPES: readonly { id: DriveType; label: string }[] = [
  { id: "warm", label: "Warm" },
  { id: "od", label: "OD" },
  { id: "crunch", label: "Crunch" },
  { id: "fuzz", label: "Fuzz" },
];
export const KEY_OPTIONS = AUTOTUNE_KEYS.map((label, id) => ({ id, label }));

export function formatDb(db: number): string {
  const rounded = Math.round(db * 2) / 2;
  return `${rounded > 0 ? "+" : ""}${rounded} dB`;
}

/** A pedal: its name is the footswitch, the lamp says on or off, a display holds its mode. */
function Pedal({
  id,
  name,
  on,
  hint,
  lcd,
  onToggle,
  children,
}: {
  id: string;
  name: string;
  on: boolean;
  hint: string;
  lcd?: ReactNode;
  onToggle(): void;
  children: ReactNode;
}) {
  return (
    <div className={`lp-stomp lp-stomp-${id} ${on ? "is-on" : ""}`}>
      <div className="lp-stomp-bar">
        <button type="button" className="lp-stomp-head" aria-pressed={on} title={hint} onClick={onToggle}>
          <span className="lp-stomp-led" aria-hidden="true" />
          <strong>{name}</strong>
        </button>
        {lcd}
      </div>
      <div className="lp-knobs">{children}</div>
    </div>
  );
}

function PingPongKey({ on, label, onToggle }: { on: boolean; label: string; onToggle(): void }) {
  return (
    <button type="button" className={`lp-key ${on ? "is-on" : ""}`} aria-pressed={on} aria-label={label} title="Ping-pong: repeats jump between left and right" onClick={onToggle}>
      <PanelIcon name="bounce" size={13} />
    </button>
  );
}

const GuitarPedals = memo(function GuitarPedals({ state: s, onUpdate }: { state: PedalboardState; onUpdate(patch: PedalboardPatch): void }) {
  const pct = (label: string, ariaLabel: string, value: number, set: (v: number) => void, max = 100) => (
    <Knob label={label} ariaLabel={ariaLabel} min={0} max={max} value={value} readout={`${value}%`} onChange={set} />
  );
  const eq = (label: string, band: "bass" | "mid" | "treble") => (
    <Knob
      label={label}
      ariaLabel={`Live amp ${band}`}
      min={-10}
      max={10}
      step={0.5}
      value={s.eq[band]}
      readout={formatDb(s.eq[band])}
      onChange={(v) => onUpdate({ eq: { [band]: v } })}
      onReset={() => onUpdate({ eq: { [band]: 0 } })}
    />
  );
  return (
    <div className={`lp-stomp-grid ${s.enabled ? "" : "is-bypassed"}`}>
      <Pedal id="comp" name="Comp" on={s.comp.on} hint={PEDAL_DESCRIPTIONS.comp} onToggle={() => onUpdate({ comp: { on: !s.comp.on } })}>
        {pct("Sustain", "Guitar compressor amount", s.comp.amount, (v) => onUpdate({ comp: { on: true, amount: v } }))}
      </Pedal>
      <Pedal id="wah" name="Wah" on={s.wah.on} hint={PEDAL_DESCRIPTIONS.wah} onToggle={() => onUpdate({ wah: { on: !s.wah.on } })}>
        {pct("Depth", "Guitar auto-wah depth", s.wah.depth, (v) => onUpdate({ wah: { on: true, depth: v } }))}
        {pct("Sens", "Guitar auto-wah sensitivity", s.wah.sensitivity, (v) => onUpdate({ wah: { on: true, sensitivity: v } }))}
      </Pedal>
      <Pedal
        id="drive"
        name="Drive"
        on={s.drive.on}
        hint={PEDAL_DESCRIPTIONS.drive}
        lcd={<Lcd value={s.drive.type} options={DRIVE_TYPES} ariaLabel="Drive type" onChange={(type) => onUpdate({ drive: { on: true, type } })} />}
        onToggle={() => onUpdate({ drive: { on: !s.drive.on } })}
      >
        {pct("Gain", "Guitar drive gain", s.drive.gain, (v) => onUpdate({ drive: { on: true, gain: v } }))}
        {pct("Tone", "Guitar drive tone", s.drive.tone, (v) => onUpdate({ drive: { on: true, tone: v } }))}
      </Pedal>
      <div className="lp-stomp lp-stomp-amp is-always">
        <div className="lp-stomp-bar">
          <strong className="lp-stomp-name">Amp</strong>
          <Lcd
            value={s.drive.cab}
            options={CAB_TYPES}
            ariaLabel="Amp speaker"
            title="Amp and speaker. Choose “No amp” for acoustic guitar or a microphone"
            onChange={(cab) => onUpdate({ drive: { cab } })}
          />
        </div>
        <div className="lp-knobs">
          {eq("Bass", "bass")}
          {eq("Mid", "mid")}
          {eq("Treble", "treble")}
        </div>
      </div>
      <Pedal id="tremolo" name="Trem" on={s.tremolo.on} hint={PEDAL_DESCRIPTIONS.tremolo} onToggle={() => onUpdate({ tremolo: { on: !s.tremolo.on } })}>
        {pct("Depth", "Guitar tremolo depth", s.tremolo.depth, (v) => onUpdate({ tremolo: { on: true, depth: v } }))}
        {pct("Rate", "Guitar tremolo rate", s.tremolo.rate, (v) => onUpdate({ tremolo: { on: true, rate: v } }))}
      </Pedal>
      <Pedal id="phaser" name="Phaser" on={s.phaser.on} hint={PEDAL_DESCRIPTIONS.phaser} onToggle={() => onUpdate({ phaser: { on: !s.phaser.on } })}>
        {pct("Depth", "Guitar phaser depth", s.phaser.depth, (v) => onUpdate({ phaser: { on: true, depth: v } }))}
        {pct("Rate", "Guitar phaser rate", s.phaser.rate, (v) => onUpdate({ phaser: { on: true, rate: v } }))}
      </Pedal>
      <Pedal id="chorus" name="Chorus" on={s.chorus.on} hint={PEDAL_DESCRIPTIONS.chorus} onToggle={() => onUpdate({ chorus: { on: !s.chorus.on } })}>
        {pct("Depth", "Guitar chorus depth", s.chorus.depth, (v) => onUpdate({ chorus: { on: true, depth: v } }))}
        {pct("Rate", "Guitar chorus rate", s.chorus.rate, (v) => onUpdate({ chorus: { on: true, rate: v } }))}
      </Pedal>
      <Pedal
        id="delay"
        name="Echo"
        on={s.delay.on}
        hint={PEDAL_DESCRIPTIONS.delay}
        lcd={
          <>
            <PingPongKey
              on={s.delay.mode === "pingpong"}
              label="Guitar ping-pong echo"
              onToggle={() => onUpdate({ delay: { on: true, mode: s.delay.mode === "pingpong" ? "tape" : "pingpong" } })}
            />
            <Lcd value={s.delay.div} options={DELAY_DIVISIONS} ariaLabel="Guitar echo time" onChange={(div) => onUpdate({ delay: { on: true, div } })} />
          </>
        }
        onToggle={() => onUpdate({ delay: { on: !s.delay.on } })}
      >
        {pct("Mix", "Guitar delay mix", s.delay.mix, (v) => onUpdate({ delay: { on: true, mix: v } }))}
        {pct("Repeat", "Guitar delay feedback", s.delay.feedback, (v) => onUpdate({ delay: { on: true, feedback: v } }), 88)}
      </Pedal>
      <Pedal
        id="reverb"
        name="Reverb"
        on={s.reverb.on}
        hint={PEDAL_DESCRIPTIONS.reverb}
        lcd={<Lcd value={s.reverb.type} options={REVERB_TYPES} ariaLabel="Guitar reverb space" onChange={(type) => onUpdate({ reverb: { on: true, type } })} />}
        onToggle={() => onUpdate({ reverb: { on: !s.reverb.on } })}
      >
        {pct("Mix", "Guitar reverb mix", s.reverb.mix, (v) => onUpdate({ reverb: { on: true, mix: v } }))}
      </Pedal>
    </div>
  );
});

const VocalModules = memo(function VocalModules({ state: s, onUpdate }: { state: VocalBoardState; onUpdate(patch: VocalBoardPatch): void }) {
  const pct = (label: string, ariaLabel: string, value: number, set: (v: number) => void) => (
    <Knob label={label} ariaLabel={ariaLabel} min={0} max={100} value={value} readout={`${value}%`} onChange={set} />
  );
  return (
    <div className={`lp-stomp-grid ${s.enabled ? "" : "is-bypassed"}`}>
      <Pedal id="vocal-comp" name="Comp" on={s.comp.on} hint={VOCAL_MODULE_DESCRIPTIONS.comp} onToggle={() => onUpdate({ comp: { on: !s.comp.on } })}>
        {pct("Level", "Vocal compressor amount", s.comp.amount, (v) => onUpdate({ comp: { on: true, amount: v } }))}
      </Pedal>
      <Pedal id="vocal-sculpt" name="Gate" on={s.gate.on} hint={VOCAL_MODULE_DESCRIPTIONS.gate} onToggle={() => onUpdate({ gate: { on: !s.gate.on } })}>
        {pct("Floor", "Vocal noise gate threshold", s.gate.threshold, (v) => onUpdate({ gate: { on: true, threshold: v } }))}
      </Pedal>
      <div className="lp-stomp lp-stomp-vocal-tone is-always is-wide">
        <div className="lp-stomp-bar">
          <strong className="lp-stomp-name">Tone</strong>
        </div>
        <div className="lp-knobs">
          <Knob label="Warm" ariaLabel="Vocal warmth" min={-6} max={6} step={0.5} value={s.tone.warmth} readout={formatDb(s.tone.warmth)} onChange={(v) => onUpdate({ tone: { warmth: v } })} onReset={() => onUpdate({ tone: { warmth: 0 } })} />
          <Knob label="Pres" ariaLabel="Vocal presence" min={-6} max={6} step={0.5} value={s.tone.presence} readout={formatDb(s.tone.presence)} onChange={(v) => onUpdate({ tone: { presence: v } })} onReset={() => onUpdate({ tone: { presence: 0 } })} />
          <Knob label="Air" ariaLabel="Vocal air shelf" min={0} max={10} step={0.5} value={s.tone.air} readout={formatDb(s.tone.air)} onChange={(v) => onUpdate({ tone: { air: v } })} />
          {pct("De-ess", "Vocal de-esser", s.tone.deEss, (v) => onUpdate({ tone: { deEss: v } }))}
        </div>
      </div>
      <Pedal
        id="vocal-pitch"
        name="Pitch"
        on={s.pitch.amount > 0}
        hint={VOCAL_MODULE_DESCRIPTIONS.pitch}
        lcd={
          <>
            {s.pitch.scale !== "chromatic" ? (
              <Lcd value={s.pitch.key} options={KEY_OPTIONS} ariaLabel="Vocal pitch key" onChange={(key) => onUpdate({ pitch: { key } })} />
            ) : null}
            <Lcd value={s.pitch.scale} options={AUTOTUNE_SCALES} ariaLabel="Vocal pitch scale" onChange={(scale) => onUpdate({ pitch: { scale } })} />
          </>
        }
        onToggle={() => onUpdate({ pitch: { amount: s.pitch.amount > 0 ? 0 : 60 } })}
      >
        <Knob label="Snap" ariaLabel="Vocal pitch correction amount" min={0} max={100} step={5} value={s.pitch.amount} readout={`${s.pitch.amount}%`} onChange={(v) => onUpdate({ pitch: { amount: v } })} />
      </Pedal>
      <Pedal id="vocal-double" name="Double" on={s.doubler.on} hint={VOCAL_MODULE_DESCRIPTIONS.doubler} onToggle={() => onUpdate({ doubler: { on: !s.doubler.on } })}>
        {pct("Mix", "Vocal doubler mix", s.doubler.mix, (v) => onUpdate({ doubler: { on: true, mix: v } }))}
        {pct("Width", "Vocal doubler stereo width", s.doubler.width, (v) => onUpdate({ doubler: { on: true, width: v } }))}
      </Pedal>
      <Pedal id="vocal-warmth" name="Preamp" on={s.warmthFx.on} hint={VOCAL_MODULE_DESCRIPTIONS.warmth} onToggle={() => onUpdate({ warmthFx: { on: !s.warmthFx.on } })}>
        {pct("Tube", "Vocal tube saturation", s.warmthFx.drive, (v) => onUpdate({ warmthFx: { on: true, drive: v } }))}
        {pct("Radio", "Vocal radio filter", s.warmthFx.radio, (v) => onUpdate({ warmthFx: { on: true, radio: v } }))}
      </Pedal>
      <Pedal
        id="delay"
        name="Echo"
        on={s.delay.on}
        hint={VOCAL_MODULE_DESCRIPTIONS.space}
        lcd={
          <>
            <PingPongKey on={s.delay.pingPong} label="Vocal ping-pong echo" onToggle={() => onUpdate({ delay: { on: true, pingPong: !s.delay.pingPong } })} />
            <Lcd value={s.delay.div} options={VOCAL_DELAY_DIVISIONS} ariaLabel="Vocal echo time" onChange={(div) => onUpdate({ delay: { on: true, div } })} />
          </>
        }
        onToggle={() => onUpdate({ delay: { on: !s.delay.on } })}
      >
        {pct("Mix", "Vocal echo mix", s.delay.mix, (v) => onUpdate({ delay: { on: true, mix: v } }))}
      </Pedal>
      <Pedal
        id="reverb"
        name="Reverb"
        on={s.reverb.on}
        hint={VOCAL_MODULE_DESCRIPTIONS.space}
        lcd={<Lcd value={s.reverb.type} options={REVERB_TYPES} ariaLabel="Vocal reverb space" onChange={(type) => onUpdate({ reverb: { on: true, type } })} />}
        onToggle={() => onUpdate({ reverb: { on: !s.reverb.on } })}
      >
        {pct("Mix", "Vocal reverb mix", s.reverb.mix, (v) => onUpdate({ reverb: { on: true, mix: v } }))}
        <Knob label="Pre" ariaLabel="Vocal reverb pre-delay" min={0} max={80} step={2} value={s.reverb.preDelayMs} readout={`${s.reverb.preDelayMs}ms`} onChange={(v) => onUpdate({ reverb: { on: true, preDelayMs: v } })} />
      </Pedal>
    </div>
  );
});

/** The live effects unit: preset display, meters and master switches over a row of pedals. */
export const EffectsPanel = memo(function EffectsPanel({
  rig,
  guitar,
  vocal,
  monitor,
  runtime,
  pausedForMic,
  liveRig,
  printPedals,
  getMeters,
  onMonitor,
  onWake,
  onGuitar,
  onGuitarPreset,
  onResetGuitar,
  onVocal,
  onVocalPreset,
  onResetVocal,
  onTogglePrint,
}: {
  rig: FxRigTab;
  guitar: PedalboardState;
  vocal: VocalBoardState;
  monitor: MonitorSettings;
  runtime: MonitorRuntimeState;
  pausedForMic: boolean;
  liveRig: FxRigTab;
  printPedals: boolean;
  getMeters(): MonitorMeters;
  onMonitor(patch: MonitorSettingsPatch): void;
  onWake(): void;
  onGuitar(patch: PedalboardPatch): void;
  onGuitarPreset(id: string): void;
  onResetGuitar(): void;
  onVocal(patch: VocalBoardPatch): void;
  onVocalPreset(id: string): void;
  onResetVocal(): void;
  onTogglePrint(): void;
}) {
  const inRef = useRef<HTMLDivElement>(null);
  const outRef = useRef<HTMLDivElement>(null);
  const clipRef = useRef<HTMLSpanElement>(null);
  const lagRef = useRef<HTMLSpanElement>(null);
  const metersOn = runtime !== "suspended" && monitor.mode !== "off" && !pausedForMic;

  useEffect(() => {
    if (!metersOn) return;
    let raf = 0;
    const tick = () => {
      const m = getMeters();
      if (inRef.current) inRef.current.style.transform = `scaleX(${Math.max(0.01, m.input).toFixed(3)})`;
      if (outRef.current) outRef.current.style.transform = `scaleX(${Math.max(0.01, m.output).toFixed(3)})`;
      clipRef.current?.classList.toggle("is-clip", m.clipping);
      if (lagRef.current) lagRef.current.textContent = m.state === "active" && m.latencyMs > 0 ? `${m.latencyMs}ms` : "";
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [getMeters, metersOn]);

  const isGuitar = rig === "guitar";
  const enabled = isGuitar ? guitar.enabled : vocal.enabled;

  return (
    <section
      className={`lp-studio-fx is-${rig} ${liveRig === rig && monitor.mode !== "off" ? "is-live-rig" : ""}`}
      data-pool="calm"
      aria-label={isGuitar ? "Guitar Effects" : "Vocal Effects"}
    >
      <div className="lp-fx-dock-head">
        {isGuitar ? (
          <PresetKeys key="guitar" value={guitar.enabled ? matchPreset(PEDALBOARD_PRESETS, guitar) : null} options={PEDALBOARD_PRESETS} ariaLabel="Guitar effects preset" onChange={onGuitarPreset} />
        ) : (
          <PresetKeys key="vocal" value={vocal.enabled ? matchPreset(VOCAL_BOARD_PRESETS, vocal) : null} options={VOCAL_BOARD_PRESETS} ariaLabel="Vocal effects preset" onChange={onVocalPreset} />
        )}

        {metersOn ? (
          <div className="lp-meters" title="Input and output level" aria-hidden="true">
            <div className="lp-vu-track"><div ref={inRef} className="lp-vu-fill is-in" /></div>
            <div className="lp-vu-track"><div ref={outRef} className="lp-vu-fill is-out" /></div>
            <span ref={clipRef} className="lp-vu-clip" />
            <span ref={lagRef} className="lp-mon-latency" />
          </div>
        ) : (
          <button
            type="button"
            className="lp-key is-call"
            aria-label={runtime === "suspended" ? "Wake audio" : "Hear effects live"}
            title={runtime === "suspended" ? "Wake audio" : "Hear the effects in your headphones"}
            onClick={() => (runtime === "suspended" ? onWake() : onMonitor({ mode: "live", rigTarget: rig }))}
          >
            <PanelIcon name="phones" size={15} />
          </button>
        )}

        <div className="lp-keys">
          <button type="button" className={`lp-key ${printPedals ? "is-rec" : ""}`} aria-pressed={printPedals} aria-label="Record with effects" title={printPedals ? "Loops are recorded with these effects" : "Loops are recorded dry"} onClick={onTogglePrint}>
            <PanelIcon name="print" />
          </button>
          <button type="button" className="lp-key" aria-label="Reset effects" title="Reset effects" onClick={isGuitar ? onResetGuitar : onResetVocal}>
            <PanelIcon name="reset" />
          </button>
          <button
            type="button"
            className={`lp-key ${enabled ? "is-on" : ""}`}
            aria-pressed={enabled}
            aria-label="Effects on"
            title={enabled ? "Bypass all effects" : "Switch effects on"}
            onClick={() => (isGuitar ? onGuitar({ enabled: !enabled }) : onVocal({ enabled: !enabled }))}
          >
            <PanelIcon name="power" />
          </button>
        </div>
      </div>
      {isGuitar ? <GuitarPedals state={guitar} onUpdate={onGuitar} /> : <VocalModules state={vocal} onUpdate={onVocal} />}
    </section>
  );
});
