// How the exercise is going, told to the water behind it: a stage, an intensity, and the moments worth a gesture.

import { useRef } from "react";
import { computeRoomIntensity, type RoomMoment, type RoomStage } from "../../pool/stage";
import type { SessionApi } from "../../song/useSession";

function stageOf(session: SessionApi, inExercise: boolean): RoomStage {
  if (!inExercise || session.phase === "intro" || session.phase === "listen") return "idle";
  if (session.pushing) return "push";
  if (session.freeRide || session.wrapUp) return "cleared";
  if (session.settling || session.phase === "pace") return "settling";
  if (session.slowed || session.backed || session.decay >= 0.35) return "struggling";
  return "climbing";
}

/** What just happened, if it was anything: the push gets its own burst, the return a clear, calm look. */
function momentOf(session: SessionApi, before: { freeRide: boolean; pushing: boolean; passes: number }): RoomMoment["kind"] | null {
  if (Boolean(session.pushing) !== before.pushing) return session.pushing ? "push-start" : "push-return";
  if (session.freeRide && !before.freeRide) return "cleared";
  const log = session.passLog ?? [];
  const latest = log[log.length - 1];
  if (log.length <= before.passes || !latest.clean) return null;
  const { priorBest } = session;
  return priorBest !== null && priorBest !== undefined && latest.bpm !== undefined && latest.bpm > priorBest ? "new-best" : "clean-pass";
}

export function useRoomStage(session: SessionApi, inExercise: boolean) {
  const stage = stageOf(session, inExercise);
  const intensity = inExercise
    ? computeRoomIntensity({ bpm: session.bpm, bestBpm: session.priorBest, targetBpm: session.target, flow: session.flow, stage })
    : 0;
  const now = { freeRide: Boolean(session.freeRide), pushing: Boolean(session.pushing), passes: (session.passLog ?? []).length, card: session.card ? `${session.card.tuneId}:${session.card.id}` : null };
  const last = useRef({ freeRide: false, pushing: false, passes: 0, card: null as string | null, serial: 0, moment: null as RoomMoment | null });
  const seen = last.current;
  if (seen.card !== now.card) seen.moment = null;
  else {
    const kind = momentOf(session, seen);
    if (kind) seen.moment = { kind, serial: ++seen.serial };
  }
  Object.assign(seen, now);
  return { stage, intensity, moment: seen.moment };
}
