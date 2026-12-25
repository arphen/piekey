import { useEffect, useRef, type RefObject } from "react";

const CONTROLS = 'button:not(:disabled), select:not(:disabled), textarea:not(:disabled), input:not(:disabled):not([type="hidden"]), a[href], [tabindex]:not([tabindex="-1"])';

const stack: HTMLElement[] = []; // with one dialog over another, only the last one opened takes the keys

/** Whether Tab can land on it: nothing between it and the dialog hides it. */
function reachable(el: HTMLElement, panel: HTMLElement): boolean {
  if (el.closest('[hidden], [inert], [aria-hidden="true"]') || getComputedStyle(el).visibility === "hidden") return false;
  for (let at: HTMLElement | null = el; at && at !== panel; at = at.parentElement) if (getComputedStyle(at).display === "none") return false;
  return true;
}

/**
 * Keyboard focus for something laid over the room: it moves in when that opens, Tab stays inside, and it goes
 * back to where it was on closing. `onEscape` only where nothing else listens for the key.
 * The element needs tabIndex={-1}.
 */
export function useDialogFocus(ref: RefObject<HTMLElement>, open = true, onEscape?: () => void) {
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useEffect(() => {
    if (!open) return;
    const panel = ref.current;
    if (!panel) return;
    const from = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!panel.contains(from)) panel.focus({ preventScroll: true });
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || stack[stack.length - 1] !== panel) return;
      if (event.key === "Escape" && escape.current) {
        event.preventDefault();
        event.stopImmediatePropagation();
        escape.current();
      } else if (event.key === "Tab") {
        const controls = [...panel.querySelectorAll<HTMLElement>(CONTROLS)].filter((el) => reachable(el, panel));
        const first = controls[0];
        const last = controls[controls.length - 1];
        const at = document.activeElement;
        const outside = !panel.contains(at) || at === panel;
        if (!first) { event.preventDefault(); panel.focus(); }
        else if (outside || at === (event.shiftKey ? first : last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    };
    stack.push(panel);
    window.addEventListener("keydown", onKey, true);
    return () => {
      const place = stack.lastIndexOf(panel);
      if (place >= 0) stack.splice(place, 1);
      window.removeEventListener("keydown", onKey, true);
      const at = document.activeElement;
      if (from?.isConnected && (!at || at === document.body || panel.contains(at))) from.focus({ preventScroll: true });
    };
  }, [open, ref]);
}
