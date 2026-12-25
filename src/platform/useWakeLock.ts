import { useEffect, useState } from "react";

interface Sentinel { released?: boolean; release(): Promise<void>; addEventListener?(type: "release", run: () => void): void }
type WakeLockNav = Navigator & { wakeLock?: { request(type: "screen"): Promise<Sentinel> } };

/** Keeps the screen lit while `active`. Browsers drop the lock whenever the page is hidden, so it is asked for again on return. */
export function useWakeLock(active = true): boolean {
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    if (!active) return;
    let gone = false;
    let asking = false;
    let held: Sentinel | null = null;
    const ask = () => {
      const source = (navigator as WakeLockNav).wakeLock;
      if (held?.released) held = null; // given out as the page went away, and taken back unannounced
      if (gone || asking || held || document.hidden || !source) return;
      asking = true;
      source.request("screen").then((sentinel) => {
        if (gone) { void sentinel.release().catch(() => undefined); return; }
        held = sentinel;
        setAwake(true);
        sentinel.addEventListener?.("release", () => {
          if (held !== sentinel) return;
          held = null;
          if (!gone) setAwake(false);
        });
      }).catch(() => undefined).finally(() => { asking = false; });
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    return () => {
      gone = true;
      setAwake(false);
      document.removeEventListener("visibilitychange", ask);
      void held?.release().catch(() => undefined);
    };
  }, [active]);
  return awake;
}
