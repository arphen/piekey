import { Component, type ErrorInfo, type ReactNode } from "react";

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
