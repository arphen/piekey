// What moves with the loop is drawn straight into the page on every frame, past React.

import { useRef, useEffect, useCallback } from "react";
import { type LooperApi } from "./looperApi";

export const RING_R = 108;
export const RING_C = 2 * Math.PI * RING_R;

export function useLooperReadouts(looper: LooperApi) {
  const arcRef = useRef<SVGCircleElement>(null);
  const needleRef = useRef<SVGGElement>(null);
  const dialReadoutRef = useRef<HTMLDivElement>(null);
  const strumRingRef = useRef<SVGCircleElement>(null);
  const quickMeterRef = useRef<HTMLSpanElement>(null);
  const cursorsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const registerCursor = useCallback((id: string, el: HTMLDivElement | null) => {
    if (el) cursorsRef.current.set(id, el);
    else cursorsRef.current.delete(id);
  }, []);
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const p = looper.getPhase();
      const frac = p.playing && !p.countingIn ? p.phase : 0;
      if (arcRef.current) arcRef.current.style.strokeDashoffset = `${(RING_C * (1 - frac)).toFixed(2)}`;
      if (needleRef.current) needleRef.current.style.transform = `rotate(${(frac * 360).toFixed(2)}deg)`;
      if (quickMeterRef.current) {
        const m = looper.getMonitorMeters();
        const lvl = m.state === "active" ? m.output : m.input;
        quickMeterRef.current.style.transform = `scaleX(${Math.max(0.04, lvl).toFixed(3)})`;
      }
      if (dialReadoutRef.current) {
        const take = looper.getTakeProgress();
        if (looper.phase === "count-in" || p.countingIn) {
          dialReadoutRef.current.textContent = p.countInBeat < 0 ? "…" : `${p.countInBeat + 1}`;
        } else if (looper.pendingCut) {
          dialReadoutRef.current.textContent = `Bar ${looper.pendingCut.targetBars}…`;
        } else if (take && looper.phase === "recording") {
          dialReadoutRef.current.textContent = `${take.bar}.${take.beat}`;
        } else if (take && looper.phase === "overdubbing") {
          dialReadoutRef.current.textContent =
            take.cycle > 1 ? `×${take.cycle} · ${take.bar}.${take.beat}` : `${take.bar}.${take.beat}`;
        } else if (looper.phase === "armed-overdub" && p.playing) {
          const rem = Math.max(1, looper.totalBeats - p.beatInLoop);
          dialReadoutRef.current.textContent = `−${rem}`;
        } else if (looper.drumsPlaying && looper.phase === "empty") {
          dialReadoutRef.current.textContent = `${p.beatInBar + 1}`;
        } else if (p.playing) {
          dialReadoutRef.current.textContent = `${p.barIndex + 1}.${p.beatInBar + 1}`;
        } else if (looper.phase === "armed-strum") {
          dialReadoutRef.current.textContent = "Play…";
        } else if (looper.phase === "calibrating" && looper.calibration) {
          dialReadoutRef.current.textContent = `${looper.calibration.beatsPlayed}/${looper.calibration.totalBeats}`;
        } else if (looper.layers.length > 0) {
          dialReadoutRef.current.textContent = `${looper.activeBars}b`;
        } else {
          dialReadoutRef.current.textContent =
            looper.barChoice === "free" ? "∞" : `${looper.barChoice}b`;
        }
      }
      if (strumRingRef.current) {
        const lvl = looper.phase === "armed-strum" ? looper.getInputLevel() : 0;
        strumRingRef.current.style.opacity = looper.phase === "armed-strum" ? `${0.2 + lvl * 0.7}` : "0";
        strumRingRef.current.setAttribute("r", `${(RING_R - 14 + lvl * 12).toFixed(1)}`);
      }
      for (const el of cursorsRef.current.values()) {
        el.style.left = `${(frac * 100).toFixed(2)}%`;
        el.style.opacity = p.playing && !p.countingIn ? "1" : "0";
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [looper]);
  return { quickMeterRef, registerCursor, strumRingRef, arcRef, needleRef, dialReadoutRef };
}
