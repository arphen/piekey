import { useCallback, useEffect, useRef, useState } from "react";
import { midiOf } from "../listen/pitch";
import type { InputApi } from "../listen/useInput";
import { initSearch, stepSearch, type SearchOptions, type SearchState } from "./search";

/** Searches for `targets` one by one while `enabled` (search.ts). Notes in `ignore` work the app, not the exercise. */
export function useSearch(targets: number[], input: InputApi, enabled: boolean, opts: SearchOptions, ignore?: ReadonlySet<number>) {
  const [state, setState] = useState<SearchState>(() => initSearch(targets.length));
  const ref = useRef(state);
  const targetsRef = useRef(targets);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const ignoreRef = useRef(ignore);
  ignoreRef.current = ignore;

  const commit = useCallback((next: SearchState) => {
    ref.current = next;
    setState(next);
  }, []);
  const restart = useCallback(() => commit(initSearch(targetsRef.current.length)), [commit]);

  useEffect(() => {
    targetsRef.current = targets;
    restart();
  }, [targets, restart]);

  const { subscribe } = input;
  useEffect(() => {
    if (!enabled) return;
    return subscribe((f) => {
      const prev = ref.current;
      const heard = midiOf(f);
      const midi = heard !== null && ignoreRef.current?.has(heard) ? null : heard;
      const next = stepSearch(prev, targetsRef.current, { midi, rms: f.rms, now: f.now }, optsRef.current);
      ref.current = next;
      if (next.index !== prev.index || next.tries !== prev.tries || next.hint !== prev.hint || next.path !== prev.path) setState(next);
    });
  }, [enabled, subscribe]);

  const total = targets.length;
  return { ...state, total, done: total > 0 && state.index >= total, restart };
}

export type SearchApi = ReturnType<typeof useSearch>;
