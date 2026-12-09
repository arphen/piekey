import { useEffect, useRef, type MutableRefObject } from "react";
import type { Timeline } from "../tunes/order";
import type { VocalChordMark, VocalPhrase, VocalSectionMark } from "./phrases";
import type { NoteProgress, PhraseScore } from "./scoring";
import { formatMidiNote, type TracePoint, type VocalSample } from "./vocalPitch";

export interface VerdictBanner {
  id: number;
  text: string;
  sub: string;
  tier: "perfect" | "great" | "good" | "miss";
  createdAt: number;
}

export interface PitchHighwayData {
  timeline: Timeline;
  phrases: readonly VocalPhrase[];
  chords: readonly VocalChordMark[];
  sections: readonly VocalSectionMark[];
  playing: boolean;
  beatAt(continuous?: boolean): number | null;
  idleBeat: number;
  loopRange: { from: number; to: number } | null;
  octaveFree: boolean;
  /** Mutable high-frequency refs written on every 25ms audio frame (zero React re-renders). */
  liveSampleRef: MutableRefObject<VocalSample | null>;
  traceRef: MutableRefObject<TracePoint[]>;
  noteStatesRef: MutableRefObject<NoteProgress[]>;
  activeTargetRef: MutableRefObject<number | null>;
  liveCentsErrRef: MutableRefObject<number | null>;
  verdictRef: MutableRefObject<VerdictBanner | null>;
}

interface Sparkle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  hue: string;
}

const PAST_BEATS = 3.2;
const FUTURE_BEATS = 9.8;
const TOTAL_BEATS = PAST_BEATS + FUTURE_BEATS;
const NOW_FRAC = PAST_BEATS / TOTAL_BEATS; // ~0.246 from left edge
const TOP_RULER_PX = 42;
const BOTTOM_PAD_PX = 34;
const LEFT_RAIL_PX = 52;

const COLOR_PERFECT = "#f3c969";
const COLOR_GREAT = "#56d69a";
const COLOR_GOOD = "#67c3d8";
const COLOR_MISS = "#e07171";
const COLOR_FREE = "#8ec2e6";

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function tierColor(q: NoteProgress["quality"] | TracePoint["quality"]): string {
  if (q === "perfect") return COLOR_PERFECT;
  if (q === "great") return COLOR_GREAT;
  if (q === "good") return COLOR_GOOD;
  if (q === "miss") return COLOR_MISS;
  return COLOR_FREE;
}

/**
 * SingStar-style scrolling pitch-bar highway canvas.
 * Runs on a single 60fps requestAnimationFrame loop driven by the audio-heard beat clock.
 */
export function PitchHighway({
  data,
  onSeekBeat,
}: {
  data: PitchHighwayData;
  onSeekBeat?(beat: number): void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dataRef = useRef(data);
  dataRef.current = data;

  // Smooth camera state across frames
  const camRef = useRef<{ mid: number; span: number; initialized: boolean }>({
    mid: 60,
    span: 16,
    initialized: false,
  });
  const sparklesRef = useRef<Sparkle[]>([]);
  const lastFrameRef = useRef<number>(0);

  // Reset camera when song changes
  useEffect(() => {
    const targets = data.timeline.targets;
    if (targets.length) {
      let lo = Infinity;
      let hi = -Infinity;
      const sample = targets.slice(0, 24);
      for (const t of sample) {
        if (t.midi < lo) lo = t.midi;
        if (t.midi > hi) hi = t.midi;
      }
      camRef.current = {
        mid: (lo + hi) / 2,
        span: Math.max(14, Math.min(24, hi - lo + 6)),
        initialized: true,
      };
    }
  }, [data.timeline]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let width = wrap.clientWidth || 800;
    let height = wrap.clientHeight || 360;
    let dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      const rect = wrap.getBoundingClientRect();
      width = Math.max(280, Math.round(rect.width));
      height = Math.max(220, Math.round(rect.height));
      dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
    };
    resize();

    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(resize) : null;
    ro?.observe(wrap);

    let raf = 0;

    const render = (ts: number) => {
      raf = window.requestAnimationFrame(render);
      const dt = lastFrameRef.current ? Math.min(0.05, (ts - lastFrameRef.current) / 1000) : 0.016;
      lastFrameRef.current = ts;

      const d = dataRef.current;
      const liveBeat = d.playing ? d.beatAt(true) : null;
      const beat = liveBeat !== null ? liveBeat : d.idleBeat;

      const plotLeft = LEFT_RAIL_PX;
      const plotWidth = Math.max(120, width - plotLeft);
      const nowX = plotLeft + plotWidth * NOW_FRAC;
      const pxPerBeat = plotWidth / TOTAL_BEATS;
      const beatToX = (b: number) => nowX + (b - beat) * pxPerBeat;

      const plotTop = TOP_RULER_PX;
      const plotBottom = height - BOTTOM_PAD_PX;
      const plotHeight = Math.max(100, plotBottom - plotTop);

      // Compute desired vertical pitch window from nearby notes
      const targets = d.timeline.targets;
      let visMin = Infinity;
      let visMax = -Infinity;
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        if (t.t + t.dur < beat - PAST_BEATS - 1) continue;
        if (t.t > beat + FUTURE_BEATS + 4) break;
        if (t.midi < visMin) visMin = t.midi;
        if (t.midi > visMax) visMax = t.midi;
      }
      if (!Number.isFinite(visMin) && targets.length > 0) {
        // Look ahead to the next upcoming notes (e.g. during intro)
        for (let i = 0; i < targets.length; i++) {
          const t = targets[i];
          if (t.t + t.dur >= beat) {
            for (let j = i; j < Math.min(targets.length, i + 16); j++) {
              visMin = Math.min(visMin, targets[j].midi);
              visMax = Math.max(visMax, targets[j].midi);
            }
            break;
          }
        }
      }
      if (Number.isFinite(visMin) && Number.isFinite(visMax)) {
        const desiredMid = (visMin + visMax) / 2;
        const desiredSpan = Math.max(14, Math.min(24, visMax - visMin + 6));
        if (!camRef.current.initialized) {
          camRef.current = { mid: desiredMid, span: desiredSpan, initialized: true };
        } else {
          const ease = 1 - Math.exp(-dt * 2.8);
          camRef.current.mid += (desiredMid - camRef.current.mid) * ease;
          camRef.current.span += (desiredSpan - camRef.current.span) * ease;
        }
      }

      const camMid = camRef.current.mid;
      const camSpan = camRef.current.span;
      const minMidi = camMid - camSpan / 2;
      const maxMidi = camMid + camSpan / 2;
      const semitonePx = plotHeight / camSpan;
      const midiToY = (m: number) => plotTop + ((maxMidi - m) / camSpan) * plotHeight;

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      // Soft translucent highway backdrop
      const bgGrad = ctx.createLinearGradient(0, 0, 0, height);
      bgGrad.addColorStop(0, "rgba(6, 15, 22, 0.72)");
      bgGrad.addColorStop(0.5, "rgba(8, 21, 30, 0.62)");
      bgGrad.addColorStop(1, "rgba(6, 15, 22, 0.78)");
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, width, height);

      // Top ruler backdrop
      ctx.fillStyle = "rgba(4, 11, 17, 0.56)";
      ctx.fillRect(0, 0, width, TOP_RULER_PX);
      ctx.strokeStyle = "rgba(182, 214, 228, 0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, TOP_RULER_PX);
      ctx.lineTo(width, TOP_RULER_PX);
      ctx.stroke();

      // Horizontal pitch grid lines + left pitch rail
      const firstLine = Math.ceil(minMidi);
      const lastLine = Math.floor(maxMidi);
      ctx.font = "500 10px 'JetBrains Mono', ui-monospace, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";

      for (let m = firstLine; m <= lastLine; m++) {
        const y = midiToY(m);
        if (y < plotTop + 4 || y > plotBottom - 4) continue;
        const pc = ((m % 12) + 12) % 12;
        const isC = pc === 0;
        const isWhite = pc === 0 || pc === 2 || pc === 4 || pc === 5 || pc === 7 || pc === 9 || pc === 11;

        ctx.strokeStyle = isC
          ? "rgba(210, 232, 240, 0.16)"
          : isWhite
            ? "rgba(170, 206, 220, 0.075)"
            : "rgba(170, 206, 220, 0.032)";
        ctx.lineWidth = isC ? 1 : 0.75;
        ctx.beginPath();
        ctx.moveTo(plotLeft, y);
        ctx.lineTo(width, y);
        ctx.stroke();

        // Label C, E, G, A (or every white key when zoomed in)
        if (isC || pc === 4 || pc === 7 || (semitonePx >= 22 && isWhite)) {
          ctx.fillStyle = isC ? "rgba(232, 244, 248, 0.78)" : "rgba(175, 208, 220, 0.45)";
          ctx.fillText(formatMidiNote(m), plotLeft - 8, y);
        }
      }

      // Active target pitch-alignment lane glow (makes it effortless to see target height!)
      const activeIdx = d.activeTargetRef.current;
      const activeTarget = activeIdx !== null ? targets[activeIdx] : null;
      if (activeTarget) {
        const ay = midiToY(activeTarget.midi);
        const laneH = Math.max(16, semitonePx * 1.15);
        const laneGrad = ctx.createLinearGradient(plotLeft, 0, width, 0);
        laneGrad.addColorStop(0, "rgba(243, 201, 105, 0.04)");
        laneGrad.addColorStop(NOW_FRAC, "rgba(243, 201, 105, 0.14)");
        laneGrad.addColorStop(1, "rgba(243, 201, 105, 0.02)");
        ctx.fillStyle = laneGrad;
        ctx.fillRect(plotLeft, ay - laneH / 2, plotWidth, laneH);
      }

      // Loop range shading
      if (d.loopRange) {
        const lx0 = Math.max(plotLeft, beatToX(d.loopRange.from));
        const lx1 = Math.min(width, beatToX(d.loopRange.to));
        if (lx1 > lx0) {
          ctx.fillStyle = "rgba(243, 201, 105, 0.06)";
          ctx.fillRect(lx0, plotTop, lx1 - lx0, plotHeight);
          ctx.strokeStyle = "rgba(243, 201, 105, 0.42)";
          ctx.lineWidth = 1.5;
          ctx.setLineDash([4, 4]);
          ctx.beginPath();
          if (lx0 > plotLeft) {
            ctx.moveTo(lx0, plotTop);
            ctx.lineTo(lx0, plotBottom);
          }
          if (lx1 < width) {
            ctx.moveTo(lx1, plotTop);
            ctx.lineTo(lx1, plotBottom);
          }
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      // Clip plot region for vertical barlines, notes, and pitch trace
      ctx.save();
      ctx.beginPath();
      ctx.rect(plotLeft, 0, plotWidth, height);
      ctx.clip();

      // Barlines + bar numbers
      ctx.font = "500 10px 'JetBrains Mono', ui-monospace, monospace";
      ctx.textAlign = "left";
      ctx.textBaseline = "top";
      for (const slot of d.timeline.slots) {
        const x = beatToX(slot.start);
        if (x < plotLeft - 40) continue;
        if (x > width + 40) break;
        ctx.strokeStyle = "rgba(182, 214, 228, 0.11)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, TOP_RULER_PX);
        ctx.lineTo(x, plotBottom);
        ctx.stroke();

        ctx.fillStyle = "rgba(175, 208, 220, 0.42)";
        ctx.fillText(String(slot.bar + 1), x + 4, 6);
      }

      // Section labels on top ruler
      ctx.font = "600 10px 'Inter', system-ui, sans-serif";
      for (const sec of d.sections) {
        const x = beatToX(sec.beat);
        if (x < plotLeft - 140 || x > width + 40) continue;
        const padX = 6;
        const tw = ctx.measureText(sec.label).width + padX * 2;
        roundRect(ctx, x + 22, 4, tw, 15, 7);
        ctx.fillStyle = "rgba(243, 201, 105, 0.18)";
        ctx.fill();
        ctx.fillStyle = "#f4d78b";
        ctx.fillText(sec.label, x + 22 + padX, 7);
      }

      // Chord symbols on top ruler
      ctx.font = "600 12px 'Sora', 'Inter', system-ui, sans-serif";
      ctx.textBaseline = "bottom";
      for (const ch of d.chords) {
        const x = beatToX(ch.beat);
        if (x < plotLeft - 60 || x > width + 40) continue;
        ctx.fillStyle = "rgba(218, 238, 246, 0.86)";
        ctx.fillText(ch.symbol, x + 4, TOP_RULER_PX - 5);
      }

      // Target Pitch Bars (SingStar capsules)
      const noteStates = d.noteStatesRef.current;
      const barH = Math.max(14, Math.min(24, semitonePx * 0.84));
      const barR = barH / 2;

      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        const x0 = beatToX(t.t);
        const x1 = beatToX(t.t + t.dur);
        if (x1 < plotLeft - 12) continue;
        if (x0 > width + 20) break;

        const w = Math.max(8, x1 - x0 - 2);
        const y = midiToY(t.midi);
        const top = y - barH / 2;
        const st = noteStates[i];
        const isCurrent = i === activeIdx;
        const isPast = t.t + t.dur < beat;

        // Capsule shell
        roundRect(ctx, x0, top, w, barH, barR);
        ctx.fillStyle = isCurrent
          ? "rgba(255, 255, 255, 0.18)"
          : isPast
            ? "rgba(130, 165, 185, 0.14)"
            : "rgba(148, 198, 224, 0.22)";
        ctx.fill();

        // Glowing fill for sung accuracy
        if (st && (st.fill > 0.01 || st.quality === "miss")) {
          const fillW = st.quality === "miss" && st.fill < 0.05 ? Math.min(w, Math.max(0, nowX - x0)) : w * st.fill;
          if (fillW > 1) {
            ctx.save();
            roundRect(ctx, x0, top, w, barH, barR);
            ctx.clip();
            const col = tierColor(st.quality);
            ctx.fillStyle = st.quality === "miss" ? "rgba(224, 113, 113, 0.34)" : col;
            ctx.globalAlpha = st.quality === "miss" ? 0.75 : 0.88;
            ctx.fillRect(x0, top, fillW, barH);
            ctx.restore();
          }
        }

        // Crisp border
        roundRect(ctx, x0, top, w, barH, barR);
        ctx.strokeStyle = isCurrent
          ? "rgba(243, 201, 105, 0.92)"
          : st && st.quality !== "idle" && st.quality !== "miss"
            ? tierColor(st.quality)
            : "rgba(196, 226, 240, 0.42)";
        ctx.lineWidth = isCurrent ? 1.8 : 1;
        ctx.stroke();

        // Note pitch name inside wide capsules
        if (w >= 34) {
          ctx.font = "600 10px 'JetBrains Mono', ui-monospace, monospace";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillStyle = st && st.fill > 0.35 && st.quality !== "miss" ? "rgba(10, 22, 28, 0.92)" : "rgba(232, 245, 250, 0.85)";
          ctx.fillText(formatMidiNote(t.midi), x0 + 7, y + 0.5);
        }

        // Note-aligned lyric syllable beneath the capsule
        if (t.lyric) {
          ctx.font = isCurrent ? "700 12px 'Inter', system-ui, sans-serif" : "500 11px 'Inter', system-ui, sans-serif";
          ctx.textAlign = "left";
          ctx.textBaseline = "top";
          ctx.fillStyle = isCurrent
            ? "#f8e2a6"
            : isPast
              ? "rgba(182, 210, 222, 0.48)"
              : "rgba(226, 242, 248, 0.88)";
          const cleanSyllable = t.lyric.replace(/-$/, "");
          ctx.fillText(cleanSyllable, x0 + 2, top + barH + 5);
        }
      }

      // Live Singer Pitch Ribbon (continuous contour trail)
      const trace = d.traceRef.current;
      if (trace.length > 1) {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        let prevPt: { x: number; y: number; beat: number; q: TracePoint["quality"] } | null = null;
        for (let i = 0; i < trace.length; i++) {
          const pt = trace[i];
          if (pt.midiFloat === null) {
            prevPt = null;
            continue;
          }
          const x = beatToX(pt.beat);
          if (x < plotLeft - 24 || x > nowX + 6) {
            prevPt = null;
            continue;
          }
          const y = midiToY(pt.midiFloat);
          if (prevPt && pt.beat - prevPt.beat < 0.35 && Math.abs(y - prevPt.y) < plotHeight * 0.45) {
            const col = tierColor(pt.quality);
            // Soft outer glow
            ctx.strokeStyle = col;
            ctx.globalAlpha = 0.28;
            ctx.lineWidth = 9;
            ctx.beginPath();
            ctx.moveTo(prevPt.x, prevPt.y);
            ctx.lineTo(x, y);
            ctx.stroke();

            // Core pitch line
            ctx.globalAlpha = 0.96;
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(prevPt.x, prevPt.y);
            ctx.lineTo(x, y);
            ctx.stroke();
          }
          prevPt = { x, y, beat: pt.beat, q: pt.quality };
        }
        ctx.globalAlpha = 1;
      }

      // Fixed "Now" Playhead vertical beam
      const beamGrad = ctx.createLinearGradient(0, TOP_RULER_PX, 0, plotBottom);
      beamGrad.addColorStop(0, "rgba(243, 201, 105, 0.25)");
      beamGrad.addColorStop(0.5, "rgba(243, 201, 105, 0.85)");
      beamGrad.addColorStop(1, "rgba(243, 201, 105, 0.25)");
      ctx.strokeStyle = beamGrad;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(nowX, TOP_RULER_PX);
      ctx.lineTo(nowX, plotBottom);
      ctx.stroke();

      // Live Singer Pitch Orb & Alignment Arrow on the Now-Line (works even while idle for warm-up!)
      const live = d.liveSampleRef.current;
      const centsErr = d.liveCentsErrRef.current;
      if (live && live.voiced && live.midiFloat !== null) {
        let displayMidi = live.midiFloat;
        if (d.octaveFree && activeTarget) {
          // Fold display orb to the target's octave so the singer visually aligns with the bar
          const oct = Math.round((activeTarget.midi - displayMidi) / 12);
          displayMidi += oct * 12;
        }
        const clampedY = Math.max(plotTop + 10, Math.min(plotBottom - 10, midiToY(displayMidi)));
        const isAligned = centsErr !== null && Math.abs(centsErr) <= 44;
        const isPerfect = centsErr !== null && Math.abs(centsErr) <= 24;
        const orbCol = activeTarget
          ? isPerfect
            ? COLOR_PERFECT
            : isAligned
              ? COLOR_GREAT
              : COLOR_MISS
          : COLOR_FREE;

        // Emit subtle golden sparkles while nailing a target note
        if (d.playing && activeTarget && isPerfect && sparklesRef.current.length < 36) {
          sparklesRef.current.push({
            x: nowX,
            y: clampedY + (Math.random() - 0.5) * 10,
            vx: -28 - Math.random() * 48,
            vy: (Math.random() - 0.5) * 34,
            life: 0,
            maxLife: 0.45 + Math.random() * 0.35,
            size: 1.8 + Math.random() * 2.2,
            hue: COLOR_PERFECT,
          });
        }

        // Outer halo
        const halo = ctx.createRadialGradient(nowX, clampedY, 2, nowX, clampedY, 22);
        halo.addColorStop(0, orbCol);
        halo.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = 0.55;
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.arc(nowX, clampedY, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;

        // Core orb
        ctx.fillStyle = "#ffffff";
        ctx.strokeStyle = orbCol;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(nowX, clampedY, 7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Directional flat/sharp guide arrow toward the active target
        if (activeTarget && centsErr !== null && Math.abs(centsErr) > 28) {
          const targetY = midiToY(activeTarget.midi);
          const needUp = centsErr < 0; // flat -> sing higher (smaller Y)
          ctx.strokeStyle = "rgba(224, 113, 113, 0.85)";
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(nowX, clampedY);
          ctx.lineTo(nowX, targetY);
          ctx.stroke();

          ctx.fillStyle = "#f29b9b";
          ctx.font = "700 10px 'Inter', system-ui, sans-serif";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillText(needUp ? "▲ higher" : "▼ lower", nowX + 13, clampedY);
        } else {
          // Crisp live pitch pill next to orb
          ctx.font = "600 11px 'JetBrains Mono', ui-monospace, monospace";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillStyle = orbCol;
          const label =
            centsErr !== null
              ? `${formatMidiNote(live.midiFloat)} ${centsErr >= 0 ? "+" : ""}${Math.round(centsErr)}¢`
              : formatMidiNote(live.midiFloat);
          ctx.fillText(label, nowX + 13, clampedY);
        }
      }

      // Render sparkles
      const sp = sparklesRef.current;
      for (let i = sp.length - 1; i >= 0; i--) {
        const p = sp[i];
        p.life += dt;
        if (p.life >= p.maxLife) {
          sp.splice(i, 1);
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        const alpha = 1 - p.life / p.maxLife;
        ctx.globalAlpha = alpha * 0.9;
        ctx.fillStyle = p.hue;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * alpha, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Floating Phrase Verdict Banner
      const verdict = d.verdictRef.current;
      if (verdict) {
        const age = (performance.now() - verdict.createdAt) / 1000;
        if (age < 1.6) {
          const lift = Math.min(26, age * 28);
          const alpha = age < 1.1 ? 1 : Math.max(0, 1 - (age - 1.1) / 0.5);
          const col = tierColor(verdict.tier);
          ctx.save();
          ctx.globalAlpha = alpha;
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.font = "800 17px 'Fraunces', 'Sora', Georgia, serif";
          ctx.fillStyle = col;
          ctx.fillText(verdict.text, nowX, plotTop + 34 - lift * 0.5);
          if (verdict.sub) {
            ctx.font = "600 11px 'JetBrains Mono', ui-monospace, monospace";
            ctx.fillStyle = "rgba(232, 245, 250, 0.9)";
            ctx.fillText(verdict.sub, nowX, plotTop + 52 - lift * 0.5);
          }
          ctx.restore();
        }
      }

      ctx.restore(); // end plot clip
      ctx.restore(); // end DPR scale
    };

    raf = window.requestAnimationFrame(render);
    return () => {
      window.cancelAnimationFrame(raf);
      ro?.disconnect();
    };
  }, []);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!onSeekBeat || !wrapRef.current) return;
    const rect = wrapRef.current.getBoundingClientRect();
    const x = e.clientX - rect.left;
    if (x < LEFT_RAIL_PX) return;
    const plotWidth = Math.max(120, rect.width - LEFT_RAIL_PX);
    const nowX = LEFT_RAIL_PX + plotWidth * NOW_FRAC;
    const pxPerBeat = plotWidth / TOTAL_BEATS;
    const cur = dataRef.current.playing ? (dataRef.current.beatAt(true) ?? dataRef.current.idleBeat) : dataRef.current.idleBeat;
    const clickedBeat = Math.max(0, Math.min(dataRef.current.timeline.total, cur + (x - nowX) / pxPerBeat));
    onSeekBeat(clickedBeat);
  };

  return (
    <div className="sing-highway-wrap" ref={wrapRef}>
      <canvas
        ref={canvasRef}
        className="sing-highway-canvas"
        onClick={handleClick}
        aria-label="Vocal pitch highway"
      />
    </div>
  );
}

export function verdictFromPhraseScore(ps: PhraseScore): VerdictBanner {
  const labels: Record<PhraseScore["verdict"], string> = {
    perfect: "PERFECT!",
    great: "GREAT!",
    good: "GOOD",
    miss: "OFF PITCH",
  };
  const sub =
    ps.verdict === "miss"
      ? `${Math.round(ps.accuracy * 100)}% pitch`
      : `+${ps.points} pts${ps.multiplier > 1 ? ` · ×${ps.multiplier}` : ""}`;
  return {
    id: ps.phraseIndex,
    text: labels[ps.verdict],
    sub,
    tier: ps.verdict,
    createdAt: performance.now(),
  };
}
