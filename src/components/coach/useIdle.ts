import { useEffect, useState } from "react";

const IDLE_MS = 2600; // then the corner buttons and the cursor fade

/** True once the mouse has been still for a while. */
export function useIdle(enabled: boolean): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setIdle(false);
      return;
    }
    let id = window.setTimeout(() => setIdle(true), IDLE_MS);
    const on = () => {
      setIdle(false);
      window.clearTimeout(id);
      id = window.setTimeout(() => setIdle(true), IDLE_MS);
    };
    window.addEventListener("mousemove", on);
    window.addEventListener("mousedown", on);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("mousemove", on);
      window.removeEventListener("mousedown", on);
    };
  }, [enabled]);
  return idle;
}
