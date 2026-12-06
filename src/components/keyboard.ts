const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

/** True for an unmodified Space key press (matching either physical code or key value). */
export function isSpaceKey(event: KeyboardEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey && (event.code === "Space" || event.key === " ");
}

/**
 * True only when the target is an element where the user is typing text or numbers.
 * Buttons, selects, range sliders, checkboxes and SVG controls are NOT text entry.
 */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.tagName === "TEXTAREA") return true;
  if (target instanceof HTMLElement) {
    if (target.isContentEditable) return true;
    const editable = target.getAttribute("contenteditable");
    if (editable !== null && editable.toLowerCase() !== "false") return true;
  }
  if (target.tagName === "INPUT") {
    const type = ((target as HTMLInputElement).type || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

/**
 * Claim Space for transport/pause control from a capture-phase keydown listener.
 * Returns true when the caller should run its Space action. Swallows auto-repeat
 * presses as well so holding Space never scrolls or triggers a focused control.
 */
export function claimSpace(event: KeyboardEvent): boolean {
  if (!isSpaceKey(event)) return false;
  if (isTextEntryTarget(event.target) || isTextEntryTarget(document.activeElement)) return false;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat) return false;
  const active = document.activeElement;
  if (
    active &&
    active !== document.body &&
    active !== document.documentElement &&
    typeof (active as HTMLElement).blur === "function"
  ) {
    (active as HTMLElement).blur();
  }
  return true;
}
