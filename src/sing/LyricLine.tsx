import { useEffect, useMemo, useRef } from "react";
import type { Timeline } from "../tunes/order";
import { phraseSyllables, type VocalPhrase } from "./phrases";

const LEAD_BEATS = 4; // lamps before a line comes in after a rest

/** The line being sung, each syllable filling as the music passes it, and the next line under it. */
export function LyricLine({ timeline, phrase, next, playing, counting, restingAt, beatNow }: {
  timeline: Timeline;
  phrase: VocalPhrase | null;
  next: VocalPhrase | null;
  playing: boolean;
  counting: number; // beats left of the count-in
  restingAt: number; // where the song waits while stopped
  beatNow(): number;
}) {
  const syllables = useMemo(() => (phrase ? phraseSyllables(timeline, phrase) : []), [timeline, phrase]);
  const line = useRef<HTMLParagraphElement>(null);
  const lead = useRef<HTMLSpanElement>(null);

  // Written straight to the elements: this moves every frame.
  useEffect(() => {
    let raf = 0;
    const draw = () => {
      const beat = beatNow();
      const spans = line.current?.querySelectorAll<HTMLElement>("[data-syllable]");
      spans?.forEach((el, i) => {
        const s = syllables[i];
        if (!s) return;
        const sung = Math.max(0, Math.min(1, (beat - s.from) / Math.max(0.05, s.to - s.from)));
        el.style.setProperty("--sung", `${(sung * 100).toFixed(1)}%`);
      });
      const ahead = phrase ? phrase.startBeat - beat + counting : 0;
      lead.current?.childNodes.forEach((el, i) => {
        (el as HTMLElement).className = playing && ahead > 0 && ahead <= LEAD_BEATS - i ? "is-on" : "";
      });
      if (playing) raf = window.requestAnimationFrame(draw);
    };
    draw();
    return () => window.cancelAnimationFrame(raf);
  }, [syllables, phrase, playing, counting, restingAt, beatNow]);

  return (
    <div className="sing-lyrics">
      <span className="sing-lead" ref={lead} aria-hidden="true">
        {Array.from({ length: LEAD_BEATS }, (_, i) => <i key={i} />)}
      </span>
      <p className="sing-line" ref={line}>
        {syllables.length
          ? syllables.map((s, i) => (
              <span key={i}><span data-syllable>{s.text}</span>{s.wordEnd ? " " : ""}</span>
            ))
          : phrase?.text || (phrase ? `Bars ${phrase.barStart}–${phrase.barEnd}` : "")}
      </p>
      <p className="sing-line-next">{next?.text ?? ""}</p>
    </div>
  );
}
