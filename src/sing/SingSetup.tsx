import { useEffect, useRef, type MutableRefObject } from "react";
import { InputBar } from "../components/InputBar";
import type { InputApi } from "../listen/useInput";
import { TOLERANCE_PRESETS, type SingTolerance } from "./scoring";
import type { SingApi } from "./useSing";
import type { VocalChannel, VocalGate, VocalSample } from "./vocalPitch";

const CHANNELS: { id: VocalChannel; label: string; title: string }[] = [
  { id: "auto", label: "Auto", title: "Whichever input is louder" },
  { id: "ch1", label: "1", title: "The voice is on input 1" },
  { id: "ch2", label: "2", title: "The voice is on input 2" },
];
const GATES: { id: VocalGate; label: string; title: string }[] = [
  { id: "low", label: "Low", title: "Hears a quiet voice" },
  { id: "normal", label: "Mid", title: "For most rooms" },
  { id: "high", label: "High", title: "Ignores more of the room" },
];
const JUDGES = (Object.keys(TOLERANCE_PRESETS) as SingTolerance[]).map((id) => ({
  id,
  label: TOLERANCE_PRESETS[id].label,
  title: `On pitch within ${TOLERANCE_PRESETS[id].goodCents} cents`,
}));

/** One of a few: a recessed switch. */
export function Seg<T extends string>({ label, value, options, onChange }: {
  label: string;
  value: T;
  options: readonly { id: T; label: string; title?: string }[];
  onChange(id: T): void;
}) {
  return (
    <div className="sing-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" className={o.id === value ? "is-on" : ""} aria-pressed={o.id === value} title={o.title} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const meter = (rms: number) => Math.min(1, Math.sqrt(Math.max(0, rms)) * 2.4);

function ChannelMeters({ sample }: { sample: MutableRefObject<VocalSample | null> }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const id = window.setInterval(() => {
      const s = sample.current;
      const [a, b] = box.current?.querySelectorAll<HTMLElement>("i") ?? [];
      if (a) a.style.transform = `scaleX(${meter(s?.ch1Rms ?? 0).toFixed(3)})`;
      if (b) b.style.transform = `scaleX(${meter(s?.ch2Rms ?? 0).toFixed(3)})`;
    }, 60);
    return () => window.clearInterval(id);
  }, [sample]);
  return <span className="sing-meters" ref={box} aria-hidden="true"><b><i /></b><b><i /></b></span>;
}

/** Everything set once: the microphone, how it is judged, and the octave. */
export function SingSetup({ sing, input }: { sing: SingApi; input: InputApi }) {
  const { prefs, setPref } = sing;
  return (
    <div className="sing-setup" role="group" aria-label="Sing setup">
      <InputBar input={input} />
      <div className="sing-setup-row">
        <span>Input</span>
        <Seg label="Input channel" value={prefs.channel} options={CHANNELS} onChange={(id) => setPref("channel", id)} />
        <ChannelMeters sample={sing.highwayData.liveSampleRef} />
      </div>
      <div className="sing-setup-row">
        <span>Gate</span>
        <Seg label="Noise gate" value={prefs.gate} options={GATES} onChange={(id) => setPref("gate", id)} />
      </div>
      <div className="sing-setup-row">
        <span>Judge</span>
        <Seg label="Pitch judging" value={prefs.tolerance} options={JUDGES} onChange={(id) => setPref("tolerance", id)} />
      </div>
      <div className="sing-setup-row">
        <span>Octave</span>
        <Seg
          label="Octave"
          value={prefs.octaveFree ? "any" : "written"}
          options={[{ id: "any", label: "Any", title: "Sing in whichever octave suits you" }, { id: "written", label: "As written" }]}
          onChange={(id) => setPref("octaveFree", id === "any")}
        />
        <button type="button" className="sing-key" disabled={sing.transpose - 12 < -12} title="Notes and guide an octave down" onClick={() => sing.setTranspose(sing.transpose - 12)}>−8va</button>
        <button type="button" className="sing-key" disabled={sing.transpose + 12 > 12} title="Notes and guide an octave up" onClick={() => sing.setTranspose(sing.transpose + 12)}>+8va</button>
      </div>
      <div className="sing-setup-row">
        <span>Count-in</span>
        <Seg label="Count-in" value={prefs.countIn ? "on" : "off"} options={[{ id: "on", label: "On" }, { id: "off", label: "Off" }]} onChange={(id) => setPref("countIn", id === "on")} />
      </div>
    </div>
  );
}
