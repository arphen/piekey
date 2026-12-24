import { useEffect, useMemo, useRef } from "react";
import type { Timeline } from "../tunes/order";
import type { VocalPhrase, VocalSectionMark } from "./phrases";
import type { PhraseScore } from "./scoring";
import type { SingLoop } from "./useSing";

/** The whole song at a glance: sections, the melody's shape, how each line went, and what is looping. */
export function SongMap({ timeline, phrases, sections, results, loop, playing, beatNow, restingAt, onSeek, onPhrase, onSection }: {
  timeline: Timeline;
  phrases: readonly VocalPhrase[];
  sections: readonly VocalSectionMark[];
  results: Record<number, PhraseScore>;
  loop: SingLoop | null;
  playing: boolean;
  beatNow(): number;
  restingAt: number; // where the song waits while stopped
  onSeek(beat: number): void;
  onPhrase(index: number | null): void;
  onSection(index: number): void;
}) {
  const total = Math.max(1, timeline.total);
  const pct = (beat: number) => `${((beat / total) * 100).toFixed(3)}%`;
  const head = useRef<HTMLElement>(null);

  const shape = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const t of timeline.targets) {
      lo = Math.min(lo, t.midi);
      hi = Math.max(hi, t.midi);
    }
    const span = Math.max(5, hi - lo);
    return timeline.targets.map((t) => `M${t.t.toFixed(2)} ${(18 - ((t.midi - lo) / span) * 14).toFixed(2)}h${Math.max(0.1, t.dur - 0.08).toFixed(2)}`).join("");
  }, [timeline]);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      if (head.current) head.current.style.left = `${((beatNow() / total) * 100).toFixed(3)}%`;
      if (playing) raf = window.requestAnimationFrame(draw);
    };
    draw();
    return () => window.cancelAnimationFrame(raf);
  }, [beatNow, total, playing, restingAt]);

  return (
    <div className="sing-map">
      <div className="sing-map-sections" role="group" aria-label="Loop a section">
        {sections.map((s, i) => (
          <button
            key={`${s.beat}-${i}`}
            type="button"
            className={loop && loop.phrase === null && loop.from === s.beat ? "is-on" : ""}
            style={{ left: pct(s.beat), width: pct((sections[i + 1]?.beat ?? total) - s.beat) }}
            title={`Loop ${s.label}`}
            onClick={() => onSection(i)}
          >
            {s.label}
          </button>
        ))}
      </div>
      <div
        className="sing-map-lines"
        role="group"
        aria-label="Loop a line"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          if (e.target === e.currentTarget && box.width > 0) onSeek(((e.clientX - box.left) / box.width) * total);
        }}
      >
        {loop ? <span className="sing-map-loop" style={{ left: pct(loop.from), width: pct(loop.to - loop.from) }} /> : null}
        {phrases.map((p) => {
          const res = results[p.index];
          const name = p.text || `Bars ${p.barStart}–${p.barEnd}`;
          const on = loop?.phrase === p.index;
          return (
            <button
              key={p.index}
              type="button"
              className={`sing-map-line ${res ? `is-${res.verdict}` : ""} ${on ? "is-on" : ""}`}
              style={{ left: pct(p.startBeat), width: pct(p.endBeat - p.startBeat) }}
              aria-pressed={on}
              aria-label={`Loop line ${p.index + 1}: ${name}`}
              title={`${name}${res ? ` (${Math.round(res.accuracy * 100)}%)` : ""}`}
              onClick={() => onPhrase(on ? null : p.index)}
            />
          );
        })}
        <svg viewBox={`0 0 ${total} 20`} preserveAspectRatio="none" aria-hidden="true"><path d={shape} /></svg>
        <i className="sing-map-head" ref={head} aria-hidden="true" />
      </div>
    </div>
  );
}
