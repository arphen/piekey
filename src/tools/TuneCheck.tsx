import { useEffect, useRef, useState } from "react";
import type { InputApi } from "../listen/useInput";
import { useTuner } from "./useTuner";

const STRINGS = [
  { note: "E", octave: 2, hz: 82.407 },
  { note: "A", octave: 2, hz: 110 },
  { note: "D", octave: 3, hz: 146.832 },
  { note: "G", octave: 3, hz: 195.998 },
  { note: "B", octave: 3, hz: 246.942 },
  { note: "E", octave: 4, hz: 329.628 },
];
const OK_CENTS = 6;
const GAUGE_SPAN = 50; // ±50 cents full deflection on the visual pitch bar
const FRESH_MS = 20 * 60 * 1000;
const TUNED_KEY = "guitar-tuned-at";
let tunedAt = 0; // the guitar stays tuned for the sitting, not forever

function readTunedAt(): number {
  if (tunedAt > 0) return tunedAt;
  try {
    const raw = window.sessionStorage?.getItem(TUNED_KEY);
    const parsed = raw ? Number(raw) : 0;
    if (Number.isFinite(parsed) && parsed > 0) {
      const age = Date.now() - parsed;
      if (age >= 0 && age < FRESH_MS) return performance.now() - age;
    }
  } catch {
    // private/unavailable storage
  }
  return 0;
}

function markTuned() {
  tunedAt = performance.now();
  try {
    window.sessionStorage?.setItem(TUNED_KEY, String(Date.now()));
  } catch {
    // ignore storage failures
  }
}

export const isTuned = () => {
  const at = readTunedAt();
  return at > 0 && performance.now() - at < FRESH_MS;
};

/** Nearest open string and signed cents from it, within a semitone either way. */
function nearest(frequency: number): { index: number; cents: number } | null {
  let best = -1;
  let bestCents = Infinity;
  STRINGS.forEach((s, i) => {
    const c = 1200 * Math.log2(frequency / s.hz);
    if (Math.abs(c) < Math.abs(bestCents)) { best = i; bestCents = c; }
  });
  return best >= 0 && Math.abs(bestCents) <= 100 ? { index: best, cents: bestCents } : null;
}

type Mark = "none" | "confirmed";
type TuneDir = "idle" | "up" | "down" | "lock";

function ChevronUp({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className="ss-tune-chev is-up">
      <path d="M3 9.2 L7 5.2 L11 9.2" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function ChevronDown({ size = 12 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden="true" className="ss-tune-chev is-down">
      <path d="M3 4.8 L7 8.8 L11 4.8" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * Center-stage non-blocking tune strip on Ready: pluck open strings to confirm each in tune
 * with live directional up/down visual cues, or play straight into the session at any time.
 */
export function TuneCheck({ input, onDone, onSkip }: { input: InputApi; onDone(): void; onSkip(): void }) {
  const reading = useTuner(input, true);
  const [marks, setMarks] = useState<Mark[]>(() => STRINGS.map(() => "none"));
  const [live, setLive] = useState<{ index: number; cents: number } | null>(null);
  const hold = useRef<{ index: number; since: number } | null>(null);
  const done = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  useEffect(() => {
    if (reading.state !== "pitch") { hold.current = null; setLive(null); return; }
    const found = nearest(reading.pitch.frequency);
    setLive(found);
    if (!found) { hold.current = null; return; }
    const inTune = Math.abs(found.cents) <= OK_CENTS;
    setMarks((prev) => {
      const next = [...prev];
      const here = prev[found.index];
      if (!inTune) {
        if (here !== "none" && Math.abs(found.cents) > OK_CENTS * 2) next[found.index] = "none";
        hold.current = null;
        return next;
      }
      const since = hold.current?.index === found.index ? hold.current.since : performance.now();
      hold.current = { index: found.index, since };
      if (performance.now() - since < 280) return prev;
      if (here === "none") next[found.index] = "confirmed";
      return next;
    });
  }, [reading]);

  const allConfirmed = marks.every((m) => m === "confirmed");
  useEffect(() => {
    if (allConfirmed && !done.current) {
      done.current = true;
      markTuned();
      onDoneRef.current();
    }
  }, [allConfirmed]);

  const dir: TuneDir = !live
    ? "idle"
    : Math.abs(live.cents) <= OK_CENTS
      ? "lock"
      : live.cents < 0
        ? "up"
        : "down";
  const clamped = live ? Math.max(-GAUGE_SPAN, Math.min(GAUGE_SPAN, live.cents)) : 0;
  // Normalized -1..+1 where negative = flat (below target) and positive = sharp (above target)
  const norm = clamped / GAUGE_SPAN;
  const dotPct = 50 + norm * 44; // 6%..94% along the horizontal meter
  const trailLeft = norm < 0 ? dotPct : 50;
  const trailWidth = Math.abs(dotPct - 50);

  const say = reading.state === "quiet"
    ? "Pluck open strings"
    : reading.state === "uncertain"
      ? "One string at a time"
      : !live
        ? "Between strings"
        : dir === "lock"
          ? "In tune"
          : dir === "up"
            ? "Tune up"
            : "Tune down";
  const centsText = live ? `${live.cents > 0 ? "+" : ""}${Math.round(live.cents)}¢` : null;

  return (
    <section className={`ss-tune is-${dir}`} data-dir={dir} aria-label="Tune your guitar">
      {/* Precision horizontal pitch meter with explicit Tune-Up (↑) and Tune-Down (↓) cues */}
      <div className="ss-tune-meter" aria-hidden="true">
        <span className={`ss-tune-side is-up ${dir === "up" ? "is-active" : ""}`}>
          <ChevronUp size={13} />
          <span>Up</span>
        </span>
        <div className="ss-tune-rail">
          <span className="ss-tune-zone" />
          <span className="ss-tune-zero" />
          {live ? (
            <>
              <span
                className="ss-tune-fill"
                style={{ left: `${trailLeft}%`, width: `${trailWidth}%` }}
              />
              <span
                className="ss-tune-bead"
                style={{ left: `${dotPct}%` }}
              />
            </>
          ) : null}
        </div>
        <span className={`ss-tune-side is-down ${dir === "down" ? "is-active" : ""}`}>
          <span>Down</span>
          <ChevronDown size={13} />
        </span>
      </div>

      {/* Six strings with vertical pitch-offset cue inside the active string pill */}
      <ol className="ss-tune-strings">
        {STRINGS.map((s, i) => {
          const here = live?.index === i;
          const off = here && Math.abs(live.cents) > OK_CENTS;
          const isFlat = off && live.cents < 0;
          const isSharp = off && live.cents > 0;
          const locked = here && !off;
          // Vertical bead inside the string pill: 50% = target center; flat sits lower (up to 84%), sharp sits higher (down to 16%)
          const vPct = here ? 50 - norm * 34 : 50;
          const status = marks[i] === "confirmed" ? "in tune" : isFlat ? "flat, tune up" : isSharp ? "sharp, tune down" : locked ? "in tune" : "not yet";
          return (
            <li
              key={i}
              className={`mark-${marks[i]} ${here ? "is-heard" : ""} ${isFlat ? "is-flat" : isSharp ? "is-sharp" : locked ? "is-lock" : ""}`}
              aria-label={`${s.note}${s.octave}: ${status}`}
            >
              <span className="ss-tune-cue is-top" aria-hidden="true">
                {isFlat ? <ChevronUp size={12} /> : null}
              </span>
              <span className="ss-tune-vrail" aria-hidden="true">
                <i className="ss-tune-vzero" />
                {here ? <em className="ss-tune-vdot" style={{ top: `${vPct}%` }} /> : null}
              </span>
              <b>{s.note}<small>{s.octave}</small></b>
              <span className="ss-tune-cue is-bot" aria-hidden="true">
                {marks[i] === "confirmed" ? "✓" : isSharp ? <ChevronDown size={12} /> : locked ? "●" : ""}
              </span>
            </li>
          );
        })}
      </ol>

      <div className="ss-tune-foot">
        <p className="ss-tune-say" role="status">
          {dir === "up" ? <ChevronUp size={12} /> : dir === "down" ? <ChevronDown size={12} /> : null}
          <span>{say}</span>
          {centsText ? <em>{centsText}</em> : null}
        </p>
        <button type="button" className="ss-tune-skip" onClick={() => { markTuned(); onSkip(); }}>Hide</button>
      </div>
    </section>
  );
}
