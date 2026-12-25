import { lazy, Suspense, useEffect, useState } from "react";
import { RoomBoundary } from "./shell/RoomBoundary";

// Two apps behind one address: the fretboard, and the page a phone opens to be its microphone (#mic=…).
// The phone needs a few kilobytes of it, so neither is loaded before it is known which one this is.
const MainApp = lazy(() => import("./shell/MainApp"));
const RemoteMicSender = lazy(() => import("./components/RemoteMicSender"));

function readMicFragment(): string | null {
  try {
    return new URLSearchParams(location.hash.slice(1)).get("mic");
  } catch {
    return null;
  }
}

export default function App() {
  const [micInvite, setMicInvite] = useState<string | null>(readMicFragment);

  useEffect(() => {
    const onHash = () => {
      const next = readMicFragment();
      if (next) setMicInvite(next);
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  return (
    <RoomBoundary>
      {micInvite ? (
        <Suspense fallback={<p className="boot" role="status">Opening wireless microphone…</p>}>
          <RemoteMicSender rawInvite={micInvite} onExit={() => setMicInvite(null)} />
        </Suspense>
      ) : <Suspense fallback={null}><MainApp /></Suspense>}
    </RoomBoundary>
  );
}
