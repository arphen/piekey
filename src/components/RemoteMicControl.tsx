import { lazy, Suspense, useEffect, useState } from "react";
import { LATENCY_CHANGE_EVENT, loadLatency } from "../audio/latency";
import { isLocalhostName, routeLabel } from "../listen/remoteMic";
import type { InputApi } from "../listen/useInput";
import { Glyph } from "./Glyph";
import "../listen/remote-mic.css";

const RemoteMicModal = lazy(() => import("./RemoteMicModal"));

export function RemoteMicControl({
  input,
  variant = "drawer",
}: {
  input: InputApi;
  variant?: "drawer" | "bar";
}) {
  const [open, setOpen] = useState(false);
  const [measuredLag, setMeasuredLag] = useState<number | null>(() => loadLatency());
  const remoteMic = input.remoteMic;

  useEffect(() => {
    const sync = () => setMeasuredLag(loadLatency());
    sync();
    window.addEventListener(LATENCY_CHANGE_EVENT, sync);
    return () => window.removeEventListener(LATENCY_CHANGE_EVENT, sync);
  }, [remoteMic?.status, input.deviceId]);

  if (!remoteMic) return null;

  const connected = remoteMic.status === "connected";
  const waiting = remoteMic.status === "waiting" || remoteMic.status === "starting";

  const openSetup = () => {
    const onLocalhost = typeof location !== "undefined" && isLocalhostName(location.hostname);
    const hasHttpsUrl = /^https:\/\//i.test(remoteMic.appUrl.trim());
    if ((remoteMic.status === "idle" || remoteMic.status === "error") && (!onLocalhost || hasHttpsUrl)) {
      void remoteMic.startHosting();
    }
    setOpen(true);
  };

  const modal = open ? (
    <Suspense fallback={null}>
      <RemoteMicModal input={input} remoteMic={remoteMic} onClose={() => setOpen(false)} />
    </Suspense>
  ) : null;

  if (variant === "bar") {
    const label = connected
      ? remoteMic.phoneMuted
        ? `${remoteMic.phoneName ?? "Phone"} (muted)`
        : measuredLag !== null
          ? `${remoteMic.phoneName ?? "Phone"} · ${measuredLag}ms`
          : `${remoteMic.phoneName ?? "Phone"} · Calibrate`
      : waiting
        ? "Phone mic…"
        : "Phone mic";
    return (
      <>
        <button
          type="button"
          className={`pill rm-bar-btn ${connected ? (remoteMic.phoneMuted || measuredLag === null ? "is-muted" : "is-live") : ""}`}
          onClick={openSetup}
          title={
            connected
              ? measuredLag !== null
                ? `Wireless phone microphone (${measuredLag} ms calibrated audio lag) — click to re-calibrate or disconnect`
                : "Wireless phone microphone connected — click to calibrate audio timing"
              : "Use your phone’s microphone via QR code"
          }
        >
          <Glyph name="phone" size={15} />
          <span>{label}</span>
        </button>
        {modal}
      </>
    );
  }

  const routeText =
    remoteMic.rttMs !== null
      ? `${routeLabel(remoteMic.route)} · ${remoteMic.rttMs} ms`
      : routeLabel(remoteMic.route);

  return (
    <>
      <div className={`rm-drawer-card ${connected ? (remoteMic.phoneMuted ? "is-muted" : "is-live") : ""}`}>
        <div className="rm-drawer-top">
          <span className="rm-drawer-title">
            {connected ? (
              <span className={`rm-dot ${remoteMic.phoneMuted ? "is-muted" : ""}`} aria-hidden="true" />
            ) : waiting ? (
              <span className="rm-dot is-wait" aria-hidden="true" />
            ) : (
              <Glyph name="phone" size={15} />
            )}
            <span>
              {connected
                ? remoteMic.phoneMuted
                  ? `${remoteMic.phoneName ?? "Phone"} muted`
                  : `${remoteMic.phoneName ?? "Phone"} mic active`
                : waiting
                  ? "Waiting for phone…"
                  : "Phone microphone"}
            </span>
          </span>
        </div>

        <span className="rm-drawer-meta">
          {connected
            ? remoteMic.phoneMuted
              ? `Unmute on your phone to hear your guitar · ${routeText}`
              : `${routeText} · acoustic guitar via WebRTC`
            : waiting
              ? "Scan the QR code on your phone to connect."
              : "Scan a QR code to use your phone’s mic over Wi-Fi instead of the laptop mic."}
        </span>

        <div className="rm-drawer-actions">
          {connected ? (
            <>
              <button type="button" className="rm-drawer-btn" onClick={() => setOpen(true)}>
                Details
              </button>
              <button type="button" className="rm-drawer-btn is-danger" onClick={remoteMic.disconnect}>
                Disconnect
              </button>
            </>
          ) : waiting ? (
            <>
              <button type="button" className="rm-drawer-btn is-primary" onClick={() => setOpen(true)}>
                Show QR code
              </button>
              <button type="button" className="rm-drawer-btn" onClick={remoteMic.cancelHosting}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="rm-drawer-btn is-primary" onClick={openSetup}>
              <Glyph name="phone" size={14} />
              <span>Use phone microphone</span>
            </button>
          )}
        </div>
      </div>
      {modal}
    </>
  );
}
