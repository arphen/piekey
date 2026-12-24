import { useSyncExternalStore } from "react";

// Which water is drawn is a preference for this device, like the room mode: it is not one of the
// syncable keys (src/sync/model.ts), so it stays out of exchange and backup. On unless turned off.
const KEY = "guitar-water-flow";
const CHANGE = "guitar-water-flow-change";
let transient: boolean | undefined;

function readFlowingWater(): boolean {
  if (transient !== undefined) return transient;
  try { return localStorage.getItem(KEY) !== "off"; } catch { return true; }
}

function setFlowingWater(on: boolean): void {
  try { localStorage.setItem(KEY, on ? "on" : "off"); transient = undefined; }
  catch { transient = on; }
  window.dispatchEvent(new Event(CHANGE));
}

function subscribe(listener: () => void): () => void {
  const stored = (event: StorageEvent) => { if (event.key === KEY || event.key === null) { transient = undefined; listener(); } };
  window.addEventListener(CHANGE, listener);
  window.addEventListener("storage", stored);
  return () => { window.removeEventListener(CHANGE, listener); window.removeEventListener("storage", stored); };
}

export function useFlowingWater(): { on: boolean; set(on: boolean): void } {
  return { on: useSyncExternalStore(subscribe, readFlowingWater, () => true), set: setFlowingWater };
}
