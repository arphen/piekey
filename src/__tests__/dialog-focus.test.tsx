// @vitest-environment jsdom
import { act, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useDialogFocus } from "../nav/useDialogFocus";

it("holds keyboard focus inside a dialog, closes on Escape and gives focus back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  function Dialog({ close }: { close(): void }) {
    const ref = useRef<HTMLDivElement>(null);
    useDialogFocus(ref, true, close);
    return <div ref={ref} tabIndex={-1} role="dialog"><button id="one" /><button id="two" /></div>;
  }
  function Page() {
    const [open, setOpen] = useState(false);
    return <><button id="opener" onClick={() => setOpen(true)} />{open ? <Dialog close={() => setOpen(false)} /> : null}</>;
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  await act(async () => root.render(<Page />));
  const opener = host.querySelector<HTMLElement>("#opener")!;
  const key = (init: KeyboardEventInit) => act(async () => { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })); });
  opener.focus();
  await act(async () => opener.click());
  expect(document.activeElement?.getAttribute("role")).toBe("dialog");
  await key({ key: "Tab" });
  expect(document.activeElement?.id).toBe("one");
  await key({ key: "Tab", shiftKey: true });
  expect(document.activeElement?.id).toBe("two");
  await key({ key: "Tab" });
  expect(document.activeElement?.id).toBe("one");
  await key({ key: "Escape" });
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(document.activeElement).toBe(opener);
  await act(async () => root.unmount());
  host.remove();
});
