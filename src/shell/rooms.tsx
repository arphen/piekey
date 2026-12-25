import { Component, lazy, type ComponentType, type ErrorInfo, type ReactNode } from "react";

// Home is part of the shell; every other view is its own file, fetched when first opened. Once Home is
// up they are all fetched in the background, so opening one does not wait.

const loads: (() => Promise<unknown>)[] = [];
function room<C extends ComponentType<any>>(load: () => Promise<{ default: C }>) {
  loads.push(load);
  return lazy(load);
}

export const PracticeRoom = room(() => import("../components/PracticeRoom").then((m) => ({ default: m.PracticeRoom })));
export const TuneView = room(() => import("../components/TuneView").then((m) => ({ default: m.TuneView })));
export const CurriculumView = room(() => import("../components/CurriculumView").then((m) => ({ default: m.CurriculumView })));
export const ProgressView = room(() => import("../components/ProgressView").then((m) => ({ default: m.ProgressView })));
export const FreePlayView = room(() => import("../components/FreePlayView").then((m) => ({ default: m.FreePlayView })));
export const FocusView = room(() => import("../components/FocusView").then((m) => ({ default: m.FocusView })));
export const ScalesView = room(() => import("../components/ScalesView").then((m) => ({ default: m.ScalesView })));
export const TriadsView = room(() => import("../components/TriadsView").then((m) => ({ default: m.TriadsView })));
export const EarHub = room(() => import("../components/EarHub").then((m) => ({ default: m.EarHub })));
export const GuitarTools = room(() => import("../tools/GuitarTools").then((m) => ({ default: m.GuitarTools })));
export const LooperView = room(() => import("../looper/LooperRoom").then((m) => ({ default: m.LooperView })));
export const StudioView = room(() => import("../studio/StudioRoom").then((m) => ({ default: m.StudioView })));
export const SingView = room(() => import("../sing/SingRoom").then((m) => ({ default: m.SingView })));

/** Fetch the rooms one after another while nothing else is going on. Returns the way to stop. */
export function preloadRooms(): () => void {
  let stopped = false;
  void (async () => {
    for (const load of loads) {
      await new Promise<void>((resolve) => {
        if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 2000 });
        else setTimeout(resolve, 200);
      });
      if (stopped) return;
      await load().catch(() => undefined); // asked for again when it is opened
    }
  })();
  return () => { stopped = true; };
}

/** What stands in for a room until its file is here. */
export const Opening = () => <main className="room-opening" role="status" aria-label="Opening" />;

/** A room that could not be fetched, or that failed, does not take the rest of the app with it. */
export class RoomBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error("A room failed", error, info.componentStack); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="room-empty" role="alert">
        <h2>This room could not open</h2>
        <p>What you have saved is untouched. Check the connection if the app is new on this device, then open it again.</p>
        <button type="button" onClick={() => location.reload()}>Open again</button>
      </main>
    );
  }
}
