// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { AbyssalWater } from "../components/AbyssalWater";
import { useFlowingWater } from "../components/abyssal/preference";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); localStorage.clear(); });

function Screen() {
  const flowing = useFlowingWater();
  return <><AbyssalWater scene="home" /><button type="button" onClick={() => flowing.set(!flowing.on)}>flow</button></>;
}

it("flows unless switched off, keeps the choice, and falls back to the earlier water without WebGL2", async () => {
  const asked: string[] = [];
  vi.stubGlobal("WebGLRenderingContext", class {});
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((type: string) => { asked.push(type); return null; }) as never);
  const mount = async () => {
    asked.length = 0;
    const host = document.createElement("div");
    const root = createRoot(host);
    await act(async () => root.render(<Screen />));
    return { flip: () => act(async () => host.querySelector("button")!.click()), leave: () => act(async () => root.unmount()) };
  };

  vi.stubGlobal("WebGL2RenderingContext", class {});
  let screen = await mount();
  expect(asked).toEqual(["webgl2", "webgl"]); // tried the current first; this browser gave none
  await screen.flip();
  expect(localStorage.getItem("guitar-water-flow")).toBe("off");
  await screen.leave();

  screen = await mount();
  expect(asked).toEqual(["webgl"]);
  await screen.flip();
  expect(localStorage.getItem("guitar-water-flow")).toBe("on");
  await screen.leave();
});
