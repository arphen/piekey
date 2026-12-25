import { useCallback, useEffect, useRef, useState } from "react";
import { midiOf } from "../listen/pitch";
import type { InputApi } from "../listen/useInput";
import { SUMMON_NOTE } from "../song/notekeys";
import { createLeadKeys, type LeadState } from "./leadKeys";
import { readNavSilence } from "./silence";

// The shell is played, not clicked. Notes from the 12th fret up (nothing in an exercise sits that
// high) move a cursor across everything on screen that can be pressed. The notes are shown in
// the legend; the cursor is a ring on the element, gone again when the mouse moves. Every action
// is two clear notes: the lead (D♯5, high e fret 11) and then the action's note, so a single note
// played while noodling or tuning presses nothing.

/** The note that arms the shell's keys. */
export const NAV_LEAD = SUMMON_NOTE;

/** What each key does, played after `NAV_LEAD`. */
export const NAV_KEYS = [
  { id: "prev", midi: 76, label: "previous", glyph: "◀" }, // E5, the 12th fret of the high e
  { id: "next", midi: 77, label: "on", glyph: "▶" },
  { id: "press", midi: 78, label: "press", glyph: "●" },
  { id: "home", midi: 79, label: "back", glyph: "↩" }, // the shell's Back: one step out, home at the root
  { id: "tabLeft", midi: 80, label: "mode ◀", glyph: "‹" },
  { id: "tabRight", midi: 81, label: "mode ▶", glyph: "›" },
] as const;

type NavId = (typeof NAV_KEYS)[number]["id"];

const PRESSABLE = 'button:not(:disabled), select:not(:disabled), a[href], [role="button"]:not([aria-disabled="true"])';
const CURSOR = "gnav-cursor";

const mutes = new Set<symbol>();
/**
 * A screen that makes its own sound (the ear trainer) mutes the nav while it plays, so the speakers
 * cannot press keys. Returns the way to let go; the nav hears again once every holder has.
 */
export function muteNav(): () => void {
  const hold = Symbol();
  mutes.add(hold);
  return () => { mutes.delete(hold); };
}

/** True while a full-screen session is open: it has its own gestures, the shell stays quiet. */
/** A practice room or free play owns the guitar; a room parked behind another tab does not. */
export const sessionOpen = () => document.querySelector(".ss:not(.is-parked)") !== null;

/** With a modal open, only what is in it can be reached. */
function topLayer(): ParentNode {
  const modals = [...document.querySelectorAll<HTMLElement>('dialog[open], [aria-modal="true"]')].filter((el) => el.getClientRects().length > 0);
  return modals[modals.length - 1] ?? document;
}

/** Everything pressable and showing, in reading order. */
export function pressables(root: ParentNode = topLayer()): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(PRESSABLE)].filter(
    (el) => !el.closest('[data-nav-skip], [inert], [aria-hidden="true"]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden",
  );
}

/** The element after `from` (or before), wrapping. With no usable cursor: the first thing below the top bar, else the first thing. */
export function step(list: HTMLElement[], from: HTMLElement | null, dir: 1 | -1): HTMLElement | null {
  if (!list.length) return null;
  const at = from ? list.indexOf(from) : -1;
  if (at < 0) {
    const body = list.find((el) => !el.closest(".topbar"));
    return dir === 1 ? (body ?? list[0]) : list[list.length - 1];
  }
  return list[(at + dir + list.length) % list.length];
}

/** A select moves to its next option, like a dial; everything else is clicked. */
export function press(el: HTMLElement) {
  if (el instanceof HTMLSelectElement) {
    const n = el.options.length;
    const usable = (option: HTMLOptionElement) => !option.disabled && !(option.parentElement instanceof HTMLOptGroupElement && option.parentElement.disabled);
    const next = Array.from({ length: n }, (_, i) => (el.selectedIndex + 1 + i + n) % n).find((i) => usable(el.options[i]));
    if (next === undefined || next === el.selectedIndex) return;
    const set = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
    set?.call(el, el.options[next].value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
    return;
  }
  el.click();
}

const idleState = (silenceMs: number): LeadState => ({
  armed: false,
  held: null,
  ready: silenceMs <= 0,
  waitMs: Math.max(0, silenceMs),
});

/**
 * Lead-then-action notes drive the cursor. `tab` moves between modes; `home` is the shell's Back.
 * Returns whether the lead is armed, the action key sounding (an index into `NAV_KEYS`),
 * and whether the configured silence window before arming has elapsed.
 */
export function useGuitarNav(
  input: InputApi,
  handlers: { home(): void; tab(dir: 1 | -1): void },
  silenceMs = readNavSilence() * 1000,
): LeadState {
  const cursor = useRef<HTMLElement | null>(null);
  const fns = useRef(handlers);
  fns.current = handlers;
  const silenceRef = useRef(silenceMs);
  silenceRef.current = silenceMs;
  const keysRef = useRef<ReturnType<typeof createLeadKeys> | null>(null);
  const showRef = useRef<(() => void) | null>(null);

  const place = useCallback((el: HTMLElement | null) => {
    cursor.current?.classList.remove(CURSOR);
    cursor.current = el;
    if (!el) return;
    el.classList.add(CURSOR);
    el.scrollIntoView({ block: "center", behavior: "smooth" });
  }, []);

  // the mouse takes over: the ring goes
  useEffect(() => {
    const off = () => cursor.current && place(null);
    window.addEventListener("mousemove", off);
    return () => window.removeEventListener("mousemove", off);
  }, [place]);

  const fire = useCallback(
    (k: number) => {
      const id: NavId = NAV_KEYS[k].id;
      const list = pressables();
      const here = cursor.current && list.includes(cursor.current) ? cursor.current : null;
      if (id === "prev" || id === "next") place(step(list, here, id === "next" ? 1 : -1));
      else if (id === "press") {
        if (here) press(here);
        else place(step(list, null, 1));
      } else if (id === "home") {
        place(null);
        fns.current.home();
      } else {
        place(null);
        fns.current.tab(id === "tabRight" ? 1 : -1);
      }
    },
    [place],
  );

  const [shown, setShown] = useState<LeadState>(() => idleState(silenceMs));
  const listening = input.status === "listening" && !input.paused;
  const { subscribe } = input;
  useEffect(() => {
    setShown(idleState(silenceRef.current));
    if (!listening) {
      keysRef.current = null;
      showRef.current = null;
      place(null);
      return;
    }
    const keys = createLeadKeys(NAV_LEAD, NAV_KEYS.map((k) => k.midi), silenceRef.current);
    keysRef.current = keys;
    let last = "";
    const show = () => {
      const waitSec = keys.state.ready ? 0 : Math.ceil(keys.state.waitMs / 1000);
      const now = `${keys.state.armed}:${keys.state.held}:${keys.state.ready}:${waitSec}`;
      if (now === last) return;
      last = now;
      setShown({ armed: keys.state.armed, held: keys.state.held, ready: keys.state.ready, waitMs: waitSec * 1000 });
    };
    showRef.current = show;
    const unsub = subscribe((f) => {
      const midi = midiOf(f);
      // a session or a sounding screen owns the guitar: nothing armed there carries over. Looked up only when a
      // note sounds or something is left to clear, not for every silent frame.
      if (mutes.size > 0 || ((midi !== null || keys.state.armed || cursor.current) && sessionOpen())) {
        if (cursor.current) place(null);
        keys.reset();
        show();
        return;
      }
      const k = keys.feed(midi, f.now);
      show();
      if (k !== null) fire(k);
    });
    return () => {
      unsub();
      place(null);
      if (keysRef.current === keys) keysRef.current = null;
      if (showRef.current === show) showRef.current = null;
    };
  }, [listening, subscribe, fire, place]);

  useEffect(() => {
    if (keysRef.current) {
      keysRef.current.setSilence(silenceMs);
      showRef.current?.();
    } else {
      setShown(idleState(silenceMs));
    }
  }, [silenceMs]);

  return shown;
}
