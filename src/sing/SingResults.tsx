import { useRef } from "react";
import { useDialogFocus } from "../nav/useDialogFocus";
import type { SingResult } from "./useSing";
import type { VocalPhrase } from "./phrases";

function intonation(cents: number | null, spread: number | null): string {
  if (cents === null) return "—";
  const lean = Math.abs(cents) <= 7 ? "centred" : `${Math.abs(cents)}¢ ${cents < 0 ? "flat" : "sharp"}`;
  return spread === null ? lean : `${lean} ±${spread}¢`;
}

/** After the song: the score, and every line as a bar to press and loop. */
export function SingResults({ title, result, phrases, onLoop, onAgain, onClose }: {
  title: string;
  result: SingResult;
  phrases: readonly VocalPhrase[];
  onLoop(phrase: number): void;
  onAgain(): void;
  onClose(): void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  useDialogFocus(panel); // the room itself listens for Escape
  const weakest = result.weakestPhrases[0]?.phraseIndex;
  return (
    <div className="sing-results-veil" ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Result" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sing-results">
        <header>
          <div>
            <h2>{title}</h2>
            {result.whole ? (result.isNewBest ? <span className="is-best">New best</span> : null) : <span>From bar {result.fromBar}</span>}
          </div>
          <strong className={`sing-rank rank-${result.rank}`}>{result.rank}</strong>
        </header>
        <p className="sing-results-score">{result.score.toLocaleString()}</p>
        <dl>
          <div><dt>On pitch</dt><dd>{result.accuracyPct}%</dd></div>
          <div><dt>Perfect</dt><dd>{result.perfectPct}%</dd></div>
          <div><dt>Streak</dt><dd>{result.maxStreak}</dd></div>
          <div><dt>Intonation</dt><dd>{intonation(result.avgCents, result.stabilityCents)}</dd></div>
        </dl>
        <div className="sing-results-lines" role="group" aria-label="Loop a line">
          {phrases.map((p) => {
            const score = result.phrases[p.index];
            if (!score) return null;
            const pct = Math.round(score.accuracy * 100);
            const name = p.text || `Bars ${p.barStart}–${p.barEnd}`;
            return (
              <button key={p.index} type="button" className={`is-${score.verdict}`} title={`${name} (${pct}%)`} aria-label={`Loop line ${p.index + 1}: ${name}, ${pct}%`} onClick={() => onLoop(p.index)}>
                <i style={{ height: `${Math.max(6, pct)}%` }} />
              </button>
            );
          })}
        </div>
        <footer>
          {weakest !== undefined ? (
            <button type="button" className="sing-key" title={result.weakestPhrases[0].text} onClick={() => onLoop(weakest)}>Loop weakest line</button>
          ) : null}
          <button type="button" className="sing-key" onClick={onClose}>Close</button>
          <button type="button" className="sing-key is-main" onClick={onAgain}>Sing again</button>
        </footer>
      </div>
    </div>
  );
}
