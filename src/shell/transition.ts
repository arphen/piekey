import { flushSync } from "react-dom";

type ViewTransitionLike = { finished?: Promise<unknown>; ready?: Promise<unknown>; updateCallbackDone?: Promise<unknown> };
type ViewTransitionDocument = Document & { startViewTransition?(update: () => Promise<void> | void): ViewTransitionLike };
export type TransitionKind = "right" | "left" | "fade";
/** Resolves once a selector has appeared, checked on timers (rendering is held during a view transition). */
const appeared = (selector: string, ms: number) => new Promise<void>((resolve) => {
  const until = Date.now() + ms;
  const check = () => (document.querySelector(selector) || Date.now() > until ? resolve() : window.setTimeout(check, 16));
  check();
});
export interface PressOrigin { el: Element | null; x: number; y: number }
/** The morph's source: a pressed exercise/card title in the page (never a topbar button or icon blossom). */
function markMorphSource(from: Element | null): () => void {
  if (!from || from.closest(".topbar, .hm-skill-btn")) return () => undefined;
  const el =
    from.closest("[data-morph]") ??
    from.closest(".hm-skill-card, .hm-ex-row, .hm-mode-pill")?.querySelector("strong") ??
    from.closest(".hm-rhythm-chip")?.querySelector("span") ??
    from.closest(".hm-card, .lib-card, .lib-row")?.querySelector("h3, .lib-card-title, .lib-row-title");
  if (!(el instanceof HTMLElement)) return () => undefined;
  el.style.viewTransitionName = "room-title";
  return () => { el.style.viewTransitionName = ""; };
}
let vtSerial = 0;
/**
 * Unified directional screen transitions across every view (Home, Library, Song, Progress,
 * Practice, Free play, Tuner, Metronome): glides the topbar tab ink and slides the transparent
 * stage sideways over the continuous abyssal lagoon. Falls back cleanly without View Transitions
 * or under reduced motion.
 */
export function transitionScreen(
  kind: TransitionKind,
  update: () => void,
  options?: { morphFrom?: Element | null; waitSelector?: string },
) {
  const rootEl = document.documentElement;
  const doc = document as ViewTransitionDocument;
  const still = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!doc.startViewTransition || still) { update(); return; }
  const token = ++vtSerial;
  rootEl.dataset.vt = kind;
  const unmark = options?.morphFrom ? markMorphSource(options.morphFrom) : () => undefined;
  const clear = () => {
    unmark();
    if (vtSerial === token) delete rootEl.dataset.vt;
  };
  try {
    const vt = doc.startViewTransition(async () => {
      unmark();
      flushSync(update);
      if (options?.waitSelector) await appeared(options.waitSelector, 450);
    });
    // An overtaken or hidden-page transition rejects; the screen itself has changed all the same.
    vt?.ready?.catch?.(() => undefined);
    vt?.updateCallbackDone?.catch?.((error: unknown) => console.error("Screen change failed", error));
    if (vt?.finished && typeof vt.finished.then === "function") void vt.finished.then(clear, clear);
    else window.setTimeout(clear, 550);
  } catch {
    unmark();
    clear();
    update();
  }
}
