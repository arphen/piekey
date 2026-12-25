import { useEffect, useState } from "react";

interface Sentinel { release(): Promise<void>; addEventListener?(type: "release", run: () => void): void }
type WakeLockNav = Navigator & { wakeLock?: { request(type: "screen"): Promise<Sentinel> } };

/** Keeps the screen lit while mounted. Browsers drop the lock whenever the page is hidden, so it is asked for again on return. */
export function useWakeLock(): boolean {
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    let gone = false;
    let asking = false;
    let held: Sentinel | null = null;
    const ask = () => {
      const source = (navigator as WakeLockNav).wakeLock;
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
      document.removeEventListener("visibilitychange", ask);
      void held?.release().catch(() => undefined);
    };
  }, []);
  return awake;
}
