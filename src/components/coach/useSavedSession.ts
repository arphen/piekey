// An exercise left open is kept as it stands, so it is still there after a reload or a visit elsewhere.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Deck, Focus } from "../../song/deck";
import { today } from "../../song/leitner";
import type { SessionPlan } from "../../song/planner";
import { clearPartialSession, loadPartialSession, resolvePartialSession, savePartialSession, type PartialSession, type SessionSnapshot } from "../../song/resume";
import type { SessionApi } from "../../song/useSession";

/** What the room adds to a session's queue: how its strip is divided, and which exercises play with gaps in the band. */
export interface RoomCourse {
  blocks: SessionPlan["blocks"];
  gapIds: ReadonlySet<string>;
}

interface SavedSessionOptions {
  session: SessionApi;
  deck: Deck;
  tuneId: string;
  focus: Focus;
  course: RoomCourse;
  /** An exercise was chosen before the room opened, so nothing is offered to go on with. */
  chosen: boolean;
  /** Changes whenever the room's panels do: a good moment to save. */
  panels: string;
}

export function useSavedSession({ session, deck, tuneId, focus, course, chosen, panels }: SavedSessionOptions) {
  const { running, finished } = session;
  const [revision, setRevision] = useState(0);
  const partial = useMemo<PartialSession | null>(
    () => (!running && !chosen ? resolvePartialSession(loadPartialSession(tuneId, focus), deck) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `revision` counts the changes to the stored session read here
    [running, chosen, tuneId, focus, deck, revision],
  );
  const forget = useCallback(() => {
    clearPartialSession(tuneId, focus);
    setRevision((n) => n + 1);
  }, [tuneId, focus]);
  const keep = useCallback((snapshot: SessionSnapshot) => {
    savePartialSession({ v: 1, tuneId, focus, savedAt: Date.now(), day: today(), ...snapshot, blocks: course.blocks, gapIds: [...course.gapIds] });
  }, [tuneId, focus, course]);

  useEffect(() => {
    if (!running) return;
    const snapshot = session.snapshot?.();
    if (snapshot) keep(snapshot);
    // Nothing left to carry on with: finished, or the last exercise has its result
    else if (finished || (session.phase === "result" && session.pos >= session.queue.length - 1)) clearPartialSession(tuneId, focus);
  }, [running, finished, session.pos, session.queue, session.log, session.phase, session.selfGuided, session.bpm, session.bankedBpm, session.passes?.length, session.passLog?.length, session.paused, session.memoryStage, session.spot, panels, tuneId, focus, keep]); // eslint-disable-line react-hooks/exhaustive-deps

  const latest = useRef({ session, keep });
  latest.current = { session, keep };
  useEffect(() => {
    const save = () => {
      const { session: now, keep: keepNow } = latest.current;
      const snapshot = now.running ? now.snapshot?.() : null;
      if (snapshot) keepNow(snapshot);
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") save(); };
    window.addEventListener("pagehide", save, true); // before the practice window lets go of this room (PracticeWindowBoundary)
    window.addEventListener("beforeunload", save);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", save, true);
      window.removeEventListener("beforeunload", save);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  /** End the session (recording what was played), keeping what is left of it for next time. */
  const leave = useCallback(() => {
    const { session: now, keep: keepNow } = latest.current;
    const snapshot = now.exit();
    if (!now.running) return;
    if (snapshot) keepNow(snapshot);
    else clearPartialSession(tuneId, focus);
    setRevision((n) => n + 1);
  }, [tuneId, focus]);

  return { partial, forget, leave };
}
