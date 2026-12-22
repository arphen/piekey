import { useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";

// Control-panel parts for the looper: rotary knobs, one-line displays, lamps and icons. A control says its
// name in a word at most; its value shows while it is touched, and `title`/`aria-label` carry the rest.

const TURN = 270; // degrees from stop to stop
const DRAG_PX = 150; // pointer travel from stop to stop

function arc(fromPct: number, toPct: number): string {
  const at = (pct: number): [number, number] => {
    const a = ((-TURN / 2 + (pct / 100) * TURN - 90) * Math.PI) / 180;
    return [20 + 17 * Math.cos(a), 20 + 17 * Math.sin(a)];
  };
  const lo = Math.min(fromPct, toPct);
  const hi = Math.max(fromPct, toPct);
  if (hi - lo < 0.4) return "";
  const [x0, y0] = at(lo);
  const [x1, y1] = at(hi);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A17 17 0 ${((hi - lo) / 100) * TURN > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const FULL_ARC = arc(0, 100);

/**
 * Rotary knob. Drag up or right to turn it up (sideways on touch, so the page still scrolls), double-click
 * to reset. A hidden range input underneath keeps the keyboard, screen readers and form semantics.
 */
export function Knob({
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
  label?: string;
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
  const inputRef = useRef<HTMLInputElement>(null);
  const drag = useRef<{ x: number; y: number; from: number; last: number } | null>(null);
  const [turning, setTurning] = useState(false);
  const pct = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  const zeroPct = min < 0 && max > 0 ? (-min / (max - min)) * 100 : 0;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    inputRef.current?.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, from: value, last: value };
    setTurning(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const travel = e.clientX - d.x + (e.pointerType === "touch" ? 0 : d.y - e.clientY);
    const raw = d.from + (travel / DRAG_PX) * (max - min);
    const next = Math.max(min, Math.min(max, min + Math.round((raw - min) / step) * step));
    if (next === d.last) return;
    d.last = next;
    onChange(next);
  };
  const end = () => {
    drag.current = null;
    setTurning(false);
  };

  return (
    <div
      className={`lp-knob ${turning ? "is-turning" : ""} ${label ? "" : "is-bare"} ${className}`}
      title={title ?? ariaLabel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={onReset}
    >
      <svg viewBox="0 0 40 40" aria-hidden="true">
        <path className="lp-knob-track" d={FULL_ARC} />
        <path className="lp-knob-arc" d={arc(zeroPct, pct)} />
        <circle className="lp-knob-cap" cx="20" cy="20" r="12" />
        <line className="lp-knob-mark" x1="20" y1="9.6" x2="20" y2="14.6" style={{ transform: `rotate(${(-TURN / 2 + (pct / 100) * TURN).toFixed(1)}deg)` } as CSSProperties} />
      </svg>
      <input
        ref={inputRef}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-label={ariaLabel}
        aria-valuetext={readout}
        onChange={(e) => onChange(Number(e.currentTarget.value))}
      />
      <span className="lp-knob-text" aria-hidden="true">
        {label ? <span className="lp-knob-label">{label}</span> : null}
        <span className="lp-knob-value">{readout}</span>
      </span>
    </div>
  );
}

export interface LcdOption<T extends string | number> {
  id: T;
  label: string;
}

/** One-line display that opens the full list: shows the current choice instead of a row of buttons. */
export function Lcd<T extends string | number>({
  value,
  options,
  ariaLabel,
  title,
  placeholder,
  className = "",
  disabled,
  onChange,
}: {
  value: T | null;
  options: readonly LcdOption<T>[];
  ariaLabel: string;
  title?: string;
  /** Shown when `value` matches none of the options. */
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  onChange(id: T): void;
}) {
  const index = options.findIndex((o) => o.id === value);
  return (
    <select
      className={`lp-lcd ${className}`}
      aria-label={ariaLabel}
      title={title ?? ariaLabel}
      disabled={disabled}
      value={index < 0 ? "" : String(options[index].id)}
      onChange={(e) => {
        const picked = options.find((o) => String(o.id) === e.currentTarget.value);
        if (picked) onChange(picked.id);
      }}
    >
      {index < 0 ? <option value="" disabled>{placeholder ?? "—"}</option> : null}
      {options.map((o) => (
        <option key={String(o.id)} value={String(o.id)}>{o.label}</option>
      ))}
    </select>
  );
}

/** One key per preset, so changing sound mid-loop is a single press. A preset you have since adjusted stays outlined. */
export function PresetKeys({
  value,
  options,
  ariaLabel,
  onChange,
}: {
  value: string | null;
  options: readonly { id: string; label: string; short: string; description: string }[];
  ariaLabel: string;
  onChange(id: string): void;
}) {
  const last = useRef<string | null>(null);
  if (value !== null) last.current = value;
  return (
    <div className="lp-preset-keys" role="group" aria-label={ariaLabel}>
      {options.map((o, i) => (
        <button
          key={o.id}
          type="button"
          className={`lp-key lp-preset-key ${o.id === value ? "is-on" : value === null && o.id === last.current ? "is-edited" : ""}`}
          aria-pressed={o.id === value}
          aria-label={o.label}
          title={`${o.label}: ${o.description} (Shift+${i + 1})`}
          onClick={() => onChange(o.id)}
        >
          {o.short}
        </button>
      ))}
    </div>
  );
}

/** Small lamps: how many of something there are, without a word or a number. */
export function Pips({ count, max = 6 }: { count: number; max?: number }) {
  if (count <= 0) return null;
  return (
    <span className="lp-pips" aria-hidden="true">
      {Array.from({ length: Math.min(count, max) }, (_, i) => <i key={i} />)}
    </span>
  );
}

type Settings = Record<string, unknown>;

/**
 * Which preset a set of controls is at, or null once anything audible was turned. Settings of a stage
 * that is switched off are ignored: they make no sound.
 */
export function matchPreset<S extends object>(presets: readonly { id: string; state: S }[], state: S): string | null {
  const same = (a: unknown, b: unknown): boolean => {
    if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return a === b;
    const x = a as Settings;
    const y = b as Settings;
    if (x.on === false && y.on === false && !("cab" in x)) return true;
    if (x.on === false && y.on === false) return x.cab === y.cab;
    return Object.keys(x).every((k) => k === "enabled" || same(x[k], y[k]));
  };
  return presets.find((p) => same(p.state, state))?.id ?? null;
}

const ICONS = {
  stop: <rect x="6" y="6" width="12" height="12" rx="1.5" fill="currentColor" stroke="none" />,
  play: <path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none" />,
  record: <circle cx="12" cy="12" r="6.5" fill="currentColor" stroke="none" />,
  dub: <><circle cx="10" cy="13" r="6" fill="currentColor" stroke="none" /><path d="M19 3v7M15.5 6.5h7" /></>,
  loop: <><path d="M17 3l3 3-3 3" /><path d="M4 11.5V10a4 4 0 0 1 4-4h12" /><path d="M7 21l-3-3 3-3" /><path d="M20 12.5V14a4 4 0 0 1-4 4H4" /></>,
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  close: <path d="m6.5 6.5 11 11M6.5 17.5l11-11" />,
  cut: <><circle cx="6.5" cy="7" r="2.6" /><circle cx="6.5" cy="17" r="2.6" /><path d="M8.8 8.4 20 16.5M8.8 15.6 20 7.5" /></>,
  undo: <><path d="M8 4.5 4 8.5l4 4" /><path d="M4 8.5h10a5.5 5.5 0 0 1 0 11H9" /></>,
  redo: <><path d="m16 4.5 4 4-4 4" /><path d="M20 8.5H10a5.5 5.5 0 0 0 0 11h5" /></>,
  drum: <><ellipse cx="12" cy="9" rx="8" ry="3.2" /><path d="M4 9v7c0 1.8 3.6 3.2 8 3.2s8-1.4 8-3.2V9" /><path d="m8 2.5 3.2 5.2M18.5 2.5 14 8" /></>,
  phones: <><path d="M4 15v-2.5a8 8 0 0 1 16 0V15" /><rect x="3" y="14" width="4.4" height="6.5" rx="1.6" /><rect x="16.6" y="14" width="4.4" height="6.5" rx="1.6" /></>,
  guitar: <><path d="M13.8 10.2 20 4M18.4 3l2.6 2.6" /><path d="M13.6 8.6c-1.5-1-3.3-.7-4.3.5-.7.9-.6 1.6-1.7 2.1-1.3.6-2.7.5-3.7 1.9-1.5 2-1 4.6.7 6.3s4.3 2.2 6.3.7c1.4-1 1.3-2.4 1.9-3.7.5-1.1 1.2-1 2.1-1.7 1.2-1 1.5-2.8.5-4.3" /><circle cx="9.7" cy="14.3" r="1.5" /></>,
  mic: <><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6" /></>,
  power: <><path d="M12 3.5v8" /><path d="M7.3 6.7a7.5 7.5 0 1 0 9.4 0" /></>,
  reset: <><path d="M4.5 5v5h5" /><path d="M5 10a7.7 7.7 0 1 1-.7 4.5" /></>,
  print: <><circle cx="12" cy="12" r="8.5" /><circle cx="12" cy="12" r="3.2" fill="currentColor" stroke="none" /></>,
  bounce: <path d="M3 17 8 7l4 10 4-10 5 10" />,
  chain: <><rect x="2.5" y="8" width="6" height="8" rx="1.5" /><rect x="15.5" y="8" width="6" height="8" rx="1.5" /><path d="M9.5 12h5m-2-2 2 2-2 2" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  prev: <path d="m14.5 6-6 6 6 6" />,
  next: <path d="m9.5 6 6 6-6 6" />,
  snap: <><path d="M6 4v8a6 6 0 0 0 12 0V4h-4v8a2 2 0 0 1-4 0V4z" /><path d="M6 8h4M14 8h4" /></>,
  pencil: <path d="m4.5 19.5 1-4.2L16 4.8l3.2 3.2L8.7 18.5z" />,
} satisfies Record<string, ReactNode>;

export type PanelIconName = keyof typeof ICONS;

export function PanelIcon({ name, size = 14 }: { name: PanelIconName; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {ICONS[name]}
    </svg>
  );
}
