// Marks drawn over the score and the result: wrong-note shadows, mistake flash, glints, the
// beat rail, box pips, the result mark and the notation guide.
import { Fragment, memo, useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import type { NoteResult } from "../../core/contract";
import { type Context } from "../../song/deck";
import { analyzeWrongNote, mistakeDeltaText, type StaffShadowInfo } from "../../song/staffShadow";
import { pretty } from "../../song/harmony";
import { BOXES } from "../../song/leitner";
import { type Outcome, type SessionApi } from "../../song/useSession";
import { noteName as keyName } from "../GuitarPad";
import { readNoteBoxes } from "../../song/noteBoxes";
import { RecordingStatus } from "../RecordingStatus";

export function BoxPips({ box, gained = 0 }: { box: number; gained?: number }) {
  return (
    <span className="ss-pips" title={box ? `box ${box} of ${BOXES}` : "new"}>
      {Array.from({ length: BOXES }, (_, i) => (
        <i key={i} className={`${i < box ? "is-on" : ""} ${i + 1 === gained ? "is-new" : ""}`} />
      ))}
    </span>
  );
}

export function NotationGuide({ onClose }: { onClose(): void }) {
  return (
    <div className="ss-symbols" role="region" aria-label="Notation symbols guide">
      <div className="ss-symbols-head">
        <strong>Reading symbols</strong>
        <button type="button" onClick={onClose} aria-label="Close symbols guide">×</button>
      </div>
      <div className="ss-symbols-grid">
        <div>
          <p className="ss-symbols-cat">Notes (sound)</p>
          <ul>
            <li><b>𝅝</b><span>Whole · 4 beats</span></li>
            <li><b>𝅗𝅥</b><span>Half · 2 beats</span></li>
            <li><b>♩</b><span>Quarter · 1 beat</span></li>
            <li><b>♪</b><span>8th (1 beam) · ½ beat</span></li>
            <li><b>𝅘𝅥𝅯</b><span>16th (2 beams) · ¼ beat</span></li>
            <li><b>♩.</b><span>Dot · +50% longer</span></li>
          </ul>
        </div>
        <div>
          <p className="ss-symbols-cat">Rests (silence)</p>
          <ul>
            <li><b>𝄻</b><span>Whole rest (hangs) · 4 beats</span></li>
            <li><b>𝄼</b><span>Half rest (sits) · 2 beats</span></li>
            <li><b>𝄽</b><span>Quarter rest · 1 beat</span></li>
            <li><b>𝄾</b><span>8th rest (1 flag) · ½ beat</span></li>
            <li><b>𝄿</b><span>16th rest (2 flags) · ¼ beat</span></li>
          </ul>
        </div>
        <div>
          <p className="ss-symbols-cat">Groupings &amp; pitch</p>
          <ul>
            <li><b>3</b><span>Triplet · 3 notes in space of 2</span></li>
            <li><b>‿</b><span>Tie · hold note, don&apos;t re-pick</span></li>
            <li><b>♯ / ♭</b><span>Sharp (+1 fret) / Flat (−1 fret)</span></li>
            <li><b>♮</b><span>Natural · cancels ♯ or ♭</span></li>
            <li><b>‖: :‖</b><span>Repeat section</span></li>
          </ul>
        </div>
      </div>
    </div>
  );
}

export function ResultMark({
  o,
  titleOf,
  secret,
  isLast,
  nextKey,
  onNext,
  onAgain,
}: {
  o: Outcome;
  titleOf(id: string): string;
  secret?: string;
  isLast: boolean;
  nextKey: number | null;
  onNext(): void;
  onAgain(): void;
}) {
  const self = o.conditions?.source === "self";
  const autoSkip = o.result === "skip" && !o.excluded;
  const text = o.excluded
    ? "Accepted · excluded from sessions"
    : self
      ? "Practice noted · unscored"
      : o.result === "clean"
        ? `Box ${o.to}`
        : o.result === "ok"
          ? `Stays in box ${o.to}`
          : o.result === "fail"
            ? "Back a step"
            : "";
  const also = o.also.map((a) => titleOf(a.id)).filter(Boolean);
  const deltaText = !self && o.result === "clean"
    ? o.newBest && o.startBpm && o.bpm > o.startBpm
      ? `♩${o.startBpm} → ♩${o.bpm} (+${o.bpm - o.startBpm} · new best)`
      : o.newBest
        ? `New best · ♩${o.bpm}`
        : o.priorBest && o.bpm >= o.priorBest
          ? `Matched best · ♩${o.bpm}`
          : o.startBpm && o.bpm > o.startBpm
            ? `♩${o.startBpm} → ♩${o.bpm} (+${o.bpm - o.startBpm})`
            : null
    : null;
  return (
    <div className={`ss-result is-${o.excluded ? "clean" : o.result}`}>
      <svg viewBox="0 0 100 100" aria-hidden="true">
        <circle cx="50" cy="50" r="44" pathLength={1} />
        {o.excluded || o.result === "clean" || o.result === "ok" ? <path d="M31 52 L45 66 L70 37" pathLength={1} /> : o.result === "fail" ? <path d="M33 50 H67" pathLength={1} /> : <path d="M40 34 L60 50 L40 66" pathLength={1} />}
      </svg>
      {secret ? <p className="ss-result-secret">{secret}</p> : null}
      {text ? <p>{text}</p> : null}
      {deltaText ? <p className={`ss-result-delta ${o.newBest ? "is-best" : ""}`}>{deltaText}</p> : null}
      {o.result !== "skip" && !self ? <BoxPips box={o.to} gained={o.to > o.from ? o.to : 0} /> : null}
      {o.result !== "skip" ? (
        <p className="ss-result-facts">
          {!self ? <>{o.conditions?.tempo === "own-pace" ? "reference " : ""}♩ {o.bpm}</> : "Unscored"}
          {o.share !== null ? ` · ${Math.round(o.share * 100)}%` : ""}
        </p>
      ) : null}
      {o.unlocked?.length ? (
        <p className="ss-result-unlock">Unlocks {o.unlocked.join(" · ")}</p>
      ) : null}
      {o.bars?.length ? (
        <ol className="ss-runbars" aria-label="the run-through, bar by bar">
          {o.bars.map((b) => (
            <li key={b.bar} className={b.share >= 0.9 ? "is-in" : b.share < 0.7 ? "is-short" : ""} title={`bar ${b.bar + 1} · ${Math.round(b.share * 100)}%`} />
          ))}
        </ol>
      ) : null}
      {o.recordingId ? <RecordingStatus ids={[o.recordingId]} /> : null}
      {also.length ? (
        <p className="ss-result-also">
          carried up with it: {also.slice(0, 3).join(" · ")}
          {also.length > 3 ? ` +${also.length - 3}` : ""}
        </p>
      ) : null}
      {!autoSkip ? (
        <div className="ss-result-actions">
          <button type="button" className="ss-result-next" onClick={onNext}>
            {isLast ? "Session summary →" : "Next exercise →"}
          </button>
          {!o.excluded ? (
            <button type="button" className="ss-result-again" onClick={onAgain}>
              Play again
            </button>
          ) : null}
        </div>
      ) : null}
      {!autoSkip ? (
        <p className="ss-result-hint">
          {nextKey !== null ? `Space / Enter or hold ${keyName(nextKey)} to continue` : "Space / Enter or click to continue"}
        </p>
      ) : null}
    </div>
  );
}

export function Harm({ ctx, scale = false }: { ctx: Context | null | undefined; scale?: boolean }) {
  const chord = ctx?.chord;
  const next = chord && ctx.next && ctx.next.symbol !== chord.symbol ? ctx.next : null;
  return (
    <div className="ss-harm">
      {chord ? (
        <>
          <b key={chord.symbol}>{pretty(chord.symbol)}</b>
          <i>{ctx.roman}</i>
          {scale ? <span>{ctx.scale.name}</span> : null}
          {next ? <em>→ {pretty(next.symbol)}</em> : null}
        </>
      ) : ctx?.scale ? (
        <>
          <b className="ss-harm-scale" key={ctx.scale.id}>{ctx.scale.name}</b>
          <span>{ctx.scale.names.join(" · ")}</span>
        </>
      ) : null}
    </div>
  );
}

export interface WrongNote {
  n: number; // printed note (index among the score's non-rest notes)
  midi: number; // what sounded
  want: number; // what is written, sounding
  vexKey: string;
  name: string; // what sounded, by name
  wantName: string; // and what is written
  spot?: { string: number; fret: number } | null;
  degree?: string;
}

interface Ghost {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
  info: StaffShadowInfo;
  name: string;
  wantName: string;
  wx: number; // the written note: where its name goes
  wy: number;
}

function entryLabel(offsetBeats: number): string | null {
  if (!(offsetBeats > 1e-6)) return null;
  const beatNum = Math.floor(offsetBeats + 1e-6) + 1;
  const frac = offsetBeats - Math.floor(offsetBeats + 1e-6);
  if (Math.abs(frac) < 0.05) return `enters on beat ${beatNum}`;
  if (Math.abs(frac - 0.5) < 0.08) return `enters on ${beatNum} &`;
  if (Math.abs(frac - 0.25) < 0.08) return `enters on ${beatNum} e`;
  if (Math.abs(frac - 0.75) < 0.08) return `enters on ${beatNum} a`;
  if (Math.abs(frac - 1 / 3) < 0.06 || Math.abs(frac - 2 / 3) < 0.06) return `enters off beat ${beatNum}`;
  return null;
}

/**
 * Eye-level beat rail directly above the score: 4 tactile beat pills pulsing strictly on the heard
 * audio clock (beat 1 anchored brightly), plus an unmistakable "Bar 1 in N" re-entry countdown
 * during count-in, turnaround bars, and post-final-note tails.
 */
export function StageBeatRail({
  beat,
  counting,
  reentry,
  turnaround,
  bpm,
  entryOffset = 0,
}: {
  beat: SessionApi["beat"];
  counting: number;
  reentry: number;
  turnaround: boolean;
  bpm: number;
  entryOffset?: number;
}) {
  const total = Math.max(2, Math.min(8, beat.beats || 4));
  const active = beat.active ? beat.index : -1;
  const entry = entryLabel(entryOffset);
  const tag = counting
    ? `Count-in · bar 1 in ${counting}${entry ? ` · ${entry}` : ""}`
    : reentry > 0
      ? `${turnaround ? "Turnaround" : "Next pass"} · bar 1 in ${reentry}${entry ? ` · ${entry}` : ""}`
      : null;
  return (
    <div
      className={`ss-beat-rail ${beat.active ? "is-live" : ""} ${active === 0 ? "is-downbeat" : ""} ${counting || reentry > 0 ? "is-reentry" : ""}`}
      style={{ "--beat-decay": `${Math.min(0.75, 50 / (bpm || 80))}s` } as CSSProperties}
      aria-live="off"
    >
      <div className="ss-beat-dots" aria-hidden="true">
        {Array.from({ length: total }, (_, i) => (
          <span
            key={i === active ? `${i}:${beat.serial}` : i}
            className={`ss-beat-dot ${i === 0 ? "is-one" : ""} ${i === active ? "is-now" : ""}`}
          >
            {i + 1}
          </span>
        ))}
      </div>
      {tag ? (
        <span className="ss-beat-cue">
          <i aria-hidden="true" />
          <b>{tag}</b>
        </span>
      ) : null}
    </div>
  );
}

/**
 * The shadow score: an engraved hollow head beside each missed note, at the exact staff height that
 * was played, WITH real ledger lines, staff-line/space helper ticks, and upright accidental glyphs
 * so mistakes actually reinforce sight-reading memory.
 */
export const ScoreShadows = memo(function ScoreShadows({ host, wrong, keySignature }: { host: RefObject<HTMLDivElement>; wrong: WrongNote[]; keySignature: string }) {
  const key = wrong.map((w) => `${w.n}:${w.midi}`).join(",");
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  const [layout, setLayout] = useState(0);
  const shown = wrong.length > 0;
  // zooming or resizing engraves the score again somewhere else: the marks follow it
  useEffect(() => {
    const el = host.current;
    if (!shown || !el || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    let first = true;
    const moved = () => {
      if (first) { first = false; return; }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setLayout((n) => n + 1));
    };
    const observer = new ResizeObserver(moved);
    observer.observe(el);
    const drawn = el.querySelector("svg");
    if (drawn) observer.observe(drawn);
    const redrawn = new MutationObserver((records) => { if (records.some((r) => [...r.addedNodes].some((n) => n instanceof SVGSVGElement))) { first = false; moved(); } });
    redrawn.observe(el, { childList: true, subtree: true });
    return () => { cancelAnimationFrame(frame); observer.disconnect(); redrawn.disconnect(); };
  }, [shown, host]);
  useEffect(() => {
    const el = host.current;
    if (!el || !wrong.length) {
      setGhosts([]);
      return;
    }
    const cached = readNoteBoxes(el);
    let hostRect: DOMRect | null = null;
    setGhosts(
      wrong.flatMap((w) => {
        let left: number;
        let top: number;
        let width: number;
        let height: number;
        const box = cached?.[w.n];
        if (box) {
          left = box.x;
          top = box.y;
          width = box.w;
          height = box.h;
        } else {
          hostRect ??= el.getBoundingClientRect();
          const head = el.querySelector(`[data-note="${w.n}"] .vf-notehead`)?.getBoundingClientRect();
          if (!head) return [];
          left = head.left - hostRect.left + el.scrollLeft;
          top = head.top - hostRect.top + el.scrollTop;
          width = head.width;
          height = head.height;
        }
        const info = analyzeWrongNote(w.midi, w.want, w.vexKey, keySignature, w.name);
        return [
          {
            key: `${w.n}:${w.midi}`,
            x: left + width * 1.9,
            y: top - (info.steps * height) / 2,
            w: width,
            h: height,
            info,
            name: w.name,
            wantName: w.wantName,
            wx: left + width / 2,
            wy: top + height,
          },
        ];
      }),
    );
  }, [key, layout]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      {ghosts.map((g) => (
        <Fragment key={g.key}>
          <span
            className={`ss-ghost-wrap ${g.info.onLine ? "is-line" : "is-space"}`}
            style={{ left: g.x, top: g.y, width: g.w, height: g.h }}
            aria-hidden="true"
          >
            {/* Exact engraved ledger lines for off-staff notes (below E4 or above F5) */}
            {g.info.ledgerHalfSpaces.map((half) => (
              <span
                key={half}
                className="ss-ghost-ledger"
                style={{ top: `${50 + half * 50}%` }}
              />
            ))}
            {/* Subtle line/space helper ticks so line vs space is unmistakable even in bar gaps */}
            {g.info.inStaff && g.info.onLine ? (
              <span className="ss-ghost-line" />
            ) : g.info.inStaff ? (
              <>
                <span className="ss-ghost-space is-top" />
                <span className="ss-ghost-space is-bot" />
              </>
            ) : null}
            {/* Upright musical accidental glyph (♯ / ♭ / ♮) */}
            {g.info.acc ? <i className="ss-ghost-acc">{g.info.acc}</i> : null}
            {/* Hollow coral notehead tilted like real engraving */}
            <span className="ss-ghost-head" />
            {/* Played note name */}
            <b className="ss-ghost-name">{g.name}</b>
          </span>
          <span className="ss-want-name" style={{ left: g.wx, top: g.wy }} aria-hidden="true">
            {g.wantName}
          </span>
        </Fragment>
      ))}
    </>
  );
});

/**
 * Quiet visual-mechanical mistake comparison directly beneath the score: renders a real 5-line
 * micro-staff with ledger lines comparing the note symbol you played (coral) against the written
 * target (emerald), paired with the exact fret direction so eye, ear, and hand memorize the fix.
 */
export function MistakeFlash({ wrong, keySignature }: { wrong: WrongNote[]; keySignature: string }) {
  const latest = wrong[wrong.length - 1];
  if (!latest) return null;
  const info = analyzeWrongNote(latest.midi, latest.want, latest.vexKey, keySignature, latest.name);
  const delta = mistakeDeltaText(latest.midi, latest.want);
  // Micro-staff geometry: 5 main staff lines at positions 0, 2, 4, 6, 8 (each diatonic step = 3.2px)
  const stepPx = 3.2;
  const minPos = Math.min(-2, info.wantPos, info.ghostPos);
  const maxPos = Math.max(10, info.wantPos, info.ghostPos);
  const yOf = (pos: number) => 10 + (maxPos - pos) * stepPx;
  const svgH = Math.max(46, Math.ceil((maxPos - minPos) * stepPx + 20));
  const ledgersFor = (pos: number): number[] => {
    const out: number[] = [];
    if (pos <= -2) for (let p = -2; p >= pos; p -= 2) out.push(p);
    else if (pos >= 10) for (let p = 10; p <= pos; p += 2) out.push(p);
    return out;
  };
  const ghostLedgers = ledgersFor(info.ghostPos);
  const wantLedgers = ledgersFor(info.wantPos);
  const gx = 28;
  const wx = 66;
  return (
    <div className="ss-mistake-bar" aria-live="polite">
      <svg className="ss-mistake-staff" viewBox={`0 0 92 ${svgH}`} width="92" height={svgH} aria-hidden="true">
        {[0, 2, 4, 6, 8].map((p) => (
          <line key={p} className="ss-ms-line" x1="6" x2="86" y1={yOf(p)} y2={yOf(p)} />
        ))}
        {ghostLedgers.map((p) => (
          <line key={`gl:${p}`} className="ss-ms-ledger is-played" x1={gx - 9} x2={gx + 9} y1={yOf(p)} y2={yOf(p)} />
        ))}
        {wantLedgers.map((p) => (
          <line key={`wl:${p}`} className="ss-ms-ledger is-want" x1={wx - 9} x2={wx + 9} y1={yOf(p)} y2={yOf(p)} />
        ))}
        {/* Played wrong notehead + accidental */}
        {info.acc ? <text className="ss-ms-acc is-played" x={gx - 12} y={yOf(info.ghostPos) + 3.5}>{info.acc}</text> : null}
        <ellipse className="ss-ms-head is-played" cx={gx} cy={yOf(info.ghostPos)} rx="4.6" ry="3.2" transform={`rotate(-18 ${gx} ${yOf(info.ghostPos)})`} />
        {/* Arrow linking played -> written */}
        <line className="ss-ms-arrow" x1={gx + 8} y1={yOf(info.ghostPos)} x2={wx - 9} y2={yOf(info.wantPos)} />
        {/* Target written notehead */}
        <ellipse className="ss-ms-head is-want" cx={wx} cy={yOf(info.wantPos)} rx="4.6" ry="3.2" transform={`rotate(-18 ${wx} ${yOf(info.wantPos)})`} />
      </svg>
      <div className="ss-mistake-copy">
        <span className="ss-mistake-pair">
          <b className="is-played">Played {latest.name}</b>
          <em aria-hidden="true">→</em>
          <b className="is-want">Written {latest.wantName}</b>
        </span>
        <small>
          {[
            delta,
            latest.degree ? `deg ${latest.degree}` : null,
            latest.spot ? `str ${latest.spot.string + 1} · ${latest.spot.fret === 0 ? "open" : `fret ${latest.spot.fret}`}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </div>
    </div>
  );
}

const GLINT_MS = 680;

const SPARKS = [24, 114, 204, 294];

/** A note as it lands: a lightweight GPU-composited glimmer using cached notehead coordinates (zero reflows). */
export const ScoreGlints = memo(function ScoreGlints({ host, results, reset }: { host: RefObject<HTMLDivElement>; results: readonly NoteResult[]; reset: string }) {
  const [bursts, setBursts] = useState<{ key: string; x: number; y: number; kind: "hit" | "miss" }[]>([]);
  const before = useRef<{ reset: string; results: readonly NoteResult[] }>({ reset, results });
  const serial = useRef(0);
  const timers = useRef(new Set<number>());
  useEffect(() => {
    const prev = before.current;
    before.current = { reset, results };
    const el = host.current;
    if (!el || prev.reset !== reset) return;
    const cached = readNoteBoxes(el);
    let hostRect: DOMRect | null = null;
    const fresh: { key: string; x: number; y: number; kind: "hit" | "miss" }[] = [];
    for (let n = 0; n < results.length; n++) {
      const r = results[n];
      if (!r || prev.results[n] === r) continue;
      const box = cached?.[n];
      if (box) {
        fresh.push({ key: `${serial.current++}`, x: box.x + box.w / 2, y: box.y + box.h / 2, kind: r });
      } else {
        hostRect ??= el.getBoundingClientRect();
        const head = el.querySelector(`[data-note="${n}"] .vf-notehead`)?.getBoundingClientRect();
        if (head) fresh.push({ key: `${serial.current++}`, x: head.left - hostRect.left + el.scrollLeft + head.width / 2, y: head.top - hostRect.top + el.scrollTop + head.height / 2, kind: r });
      }
    }
    if (!fresh.length) return;
    setBursts((now) => [...now.slice(-12), ...fresh]);
    const keys = new Set(fresh.map((b) => b.key));
    const id = window.setTimeout(() => {
      timers.current.delete(id);
      setBursts((now) => now.filter((b) => !keys.has(b.key)));
    }, GLINT_MS);
    timers.current.add(id);
  }, [results, reset]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => timers.current.forEach((id) => window.clearTimeout(id)), []);
  return (
    <>
      {bursts.map((b) => (
        <span key={b.key} className={`ss-glint is-${b.kind}`} style={{ left: b.x, top: b.y }} aria-hidden="true">
          <b />
          {SPARKS.map((a, i) => <i key={a} style={{ "--a": `${a + (i % 2 ? 14 : 0)}deg`, "--d": `${b.kind === "hit" ? 18 + (i % 2) * 6 : 10}px` } as CSSProperties} />)}
        </span>
      ))}
    </>
  );
});
