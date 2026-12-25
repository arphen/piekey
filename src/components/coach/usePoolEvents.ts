// Decoration only: the pool hears clean passes, streaks and exercise moves; nothing comes back.

import { useEffect, useMemo, useRef } from "react";
import { usePoolEmit } from "../../pool/PoolRoom";
import type { SessionApi } from "../../song/useSession";

/** Returns a number that goes up with every note or pass that landed. */
export function usePoolEvents(session: SessionApi): number {
  const emit = usePoolEmit();
  const { outcome, run, pos, decay, missSerial, tempoLift, passLog } = session;
  const hits = useMemo(() => (session.results ?? []).filter((r) => r === "hit").length, [session.results]);

  // counted while rendering, so landing a note never costs the room a second render
  const landed = useRef({ outcome, hits: 0, run: 0, serial: 0 });
  const seen = landed.current;
  if (hits > seen.hits) seen.serial++;
  if (run > seen.run) seen.serial++;
  if (outcome !== seen.outcome && outcome?.result === "clean") seen.serial++;
  Object.assign(seen, { hits, run, outcome });
  const { serial } = seen;

  const told = useRef({ serial, missSerial, run: 0, outcome, lift: 0, passes: 0, pos: null as number | null });
  useEffect(() => {
    if (serial > told.current.serial && decay > 0) emit({ kind: "heal", strength: 0.55 });
    told.current.serial = serial;
  }, [serial, decay, emit]);
  useEffect(() => {
    if (missSerial > told.current.missSerial) emit({ kind: "decay", strength: 0.42, tone: "miss" });
    told.current.missSerial = missSerial;
  }, [missSerial, emit]);
  useEffect(() => {
    if (run > told.current.run && run >= 12 && run % 12 === 0) emit({ kind: "bloom", strength: 0.42, at: "focus" });
    told.current.run = run;
  }, [run, emit]);
  useEffect(() => {
    if (outcome === told.current.outcome) return;
    told.current.outcome = outcome;
    if (outcome?.result === "clean") emit({ kind: "bloom", strength: outcome.newBest ? 1 : 0.85, at: "focus" });
    else if (outcome?.result === "fail") emit({ kind: "decay", strength: 0.78, tone: "miss" });
  }, [outcome, emit]);
  useEffect(() => {
    if (!tempoLift || tempoLift.key === told.current.lift) return;
    told.current.lift = tempoLift.key;
    emit({ kind: "bloom", strength: 0.55, at: "focus" });
  }, [tempoLift, emit]);
  useEffect(() => {
    const log = passLog ?? [];
    const latest = log[log.length - 1];
    if (log.length > told.current.passes && !latest.clean && !latest.settle) {
      const drifted = latest.reason === "timing";
      emit({ kind: "decay", strength: drifted ? 0.45 : 0.72, tone: drifted ? "drift" : "miss" });
    }
    told.current.passes = log.length;
  }, [passLog, emit]);
  useEffect(() => {
    const before = told.current.pos;
    if (before !== null && before !== pos) emit({ kind: "sweep", direction: pos > before ? 1 : -1 });
    told.current.pos = pos;
  }, [pos, emit]);
  return serial;
}
