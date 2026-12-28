import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createRemoteMicSender,
  decodeRemoteMicInvite,
  routeLabel,
  type RemoteCalibState,
  type RemoteLooperAction,
  type RemoteLooperState,
  type RemoteMicInvite,
  type RemoteMicRoute,
  type RemoteMicSenderSession,
} from "../listen/remoteMic";
import { rootMeanSquare } from "../pitchDetection";
import { Glyph } from "./Glyph";
import micStyles from "../listen/remote-mic.css?inline";

type SenderPhase = "ready" | "connecting" | "connected" | "interrupted" | "disconnected" | "error";

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

function phoneDeviceLabel(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android";
  return "Phone";
}

function micErrorText(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : "";
  const rawMessage = err instanceof Error && err.message ? err.message : "";
  const detail = name && rawMessage && rawMessage !== name ? `${name}: ${rawMessage}` : name || rawMessage;
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone permission was blocked. Allow microphone access in Safari settings and tap Try again.";
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return `No microphone was found on this device${detail ? ` (${detail})` : ""}. Open this link in Safari (not an in-app browser) and check iOS Settings → Privacy & Security → Microphone.`;
  }
  if (name === "NotReadableError") {
    return "Another app is currently using the microphone. Close it and try again.";
  }
  return detail || "Could not open the microphone.";
}

function rawAudioConstraints(): MediaTrackConstraints | true {
  const supported = navigator.mediaDevices?.getSupportedConstraints?.();
  if (!supported) return { echoCancellation: false };
  const constraints: MediaTrackConstraints = {};
  if (supported.echoCancellation) constraints.echoCancellation = false;
  if (supported.noiseSuppression) constraints.noiseSuppression = false;
  if (supported.autoGainControl) constraints.autoGainControl = false;
  return Object.keys(constraints).length > 0 ? constraints : true;
}

export async function openRawPhoneMic(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(
      window.isSecureContext === false
        ? "Phone microphone access requires HTTPS."
        : "This browser cannot access the microphone. Open this link in Safari.",
    );
  }
  const preferred = rawAudioConstraints();
  const attempts: MediaStreamConstraints[] = [{ audio: preferred, video: false }];
  if (preferred !== true && Object.keys(preferred).length > 1) {
    attempts.push({ audio: { echoCancellation: false }, video: false });
  }
  if (preferred !== true) {
    attempts.push({ audio: true, video: false });
  }
  let lastError: unknown;
  for (const constraints of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      lastError = err;
      const name = err instanceof DOMException || err instanceof Error ? err.name : "";
      // Only stop early on explicit permission denial. iOS Safari can throw NotFoundError or
      // OverconstrainedError for unsupported audio constraints, so fall back to simpler constraints.
      if (name === "NotAllowedError" || name === "SecurityError") throw err;
    }
  }
  throw lastError;
}

export default function RemoteMicSender({
  rawInvite,
  onExit,
}: {
  rawInvite: string;
  onExit(): void;
}) {
  const parsed = useMemo<{ invite: RemoteMicInvite | null; error: string | null }>(() => {
    try {
      return { invite: decodeRemoteMicInvite(rawInvite), error: null };
    } catch (err) {
      return { invite: null, error: err instanceof Error ? err.message : "Invalid phone mic QR code." };
    }
  }, [rawInvite]);

  const [phase, setPhase] = useState<SenderPhase>(() => (parsed.invite ? "ready" : "error"));
  const [error, setError] = useState<string | null>(() => parsed.error);
  const [muted, setMuted] = useState(false);
  const [route, setRoute] = useState<RemoteMicRoute>("unknown");
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [wakeLocked, setWakeLocked] = useState(false);
  const [looperState, setLooperState] = useState<RemoteLooperState | null>(null);
  const [calibState, setCalibState] = useState<RemoteCalibState | null>(null);
  const [onGuitar, setOnGuitar] = useState(true);
  const lastTouchCmdAtRef = useRef(0);

  const glowRef = useRef<HTMLSpanElement>(null);
  const sessionRef = useRef<RemoteMicSenderSession | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const meterCtxRef = useRef<AudioContext | null>(null);
  const meterTimerRef = useRef<number | null>(null);
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const mountedRef = useRef(true);
  const connectedOnceRef = useRef(false);
  const mutedRef = useRef(false);
  mutedRef.current = muted;

  // Strip the pairing secret from the URL fragment immediately after reading it.
  useEffect(() => {
    try {
      const fragment = new URLSearchParams(location.hash.slice(1));
      if (fragment.has("mic")) {
        fragment.delete("mic");
        history.replaceState(null, "", `${location.pathname}${location.search}${fragment.size ? `#${fragment}` : ""}`);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    const lock = wakeLockRef.current;
    wakeLockRef.current = null;
    setWakeLocked(false);
    if (lock) void lock.release().catch(() => undefined);
  }, []);

  const acquireWakeLock = useCallback(() => {
    const nav = navigator as Navigator & { wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> } };
    if (!nav.wakeLock?.request) return;
    void nav.wakeLock
      .request("screen")
      .then((lock) => {
        if (!mountedRef.current) {
          void lock.release().catch(() => undefined);
          return;
        }
        wakeLockRef.current = lock;
        setWakeLocked(true);
      })
      .catch(() => setWakeLocked(false));
  }, []);

  const stopMeter = useCallback(() => {
    if (meterTimerRef.current !== null) {
      window.clearInterval(meterTimerRef.current);
      meterTimerRef.current = null;
    }
    if (meterCtxRef.current) {
      void meterCtxRef.current.close().catch(() => undefined);
      meterCtxRef.current = null;
    }
    if (glowRef.current) glowRef.current.style.transform = "scale(0.65)";
  }, []);

  /** `interrupted`: the computer keeps the pairing, so Reconnect works; otherwise it is told goodbye. */
  const stopResources = useCallback((interrupted = false) => {
    stopMeter();
    releaseWakeLock();
    const session = sessionRef.current;
    sessionRef.current = null;
    session?.close(interrupted);
    const s = streamRef.current;
    streamRef.current = null;
    s?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
  }, [releaseWakeLock, stopMeter]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopResources();
    };
  }, [stopResources]);

  // Re-acquire Screen Wake Lock when returning to Safari while streaming.
  useEffect(() => {
    if (phase !== "connected") return;
    const onVisible = () => {
      if (document.visibilityState === "visible") acquireWakeLock();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [phase, acquireWakeLock]);

  const startLocalMeter = useCallback(
    (stream: MediaStream) => {
      stopMeter();
      try {
        const Ctor = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!Ctor) return;
        const ctx = new Ctor({ latencyHint: "interactive" });
        meterCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.2;
        src.connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        if (ctx.state !== "running") void ctx.resume().catch(() => undefined);
        meterTimerRef.current = window.setInterval(() => {
          if (!glowRef.current) return;
          if (mutedRef.current || ctx.state !== "running") {
            glowRef.current.style.transform = "scale(0.65)";
            return;
          }
          analyser.getFloatTimeDomainData(buf);
          const lvl = Math.min(1, Math.sqrt(rootMeanSquare(buf)) * 2.4);
          glowRef.current.style.transform = `scale(${(0.68 + lvl * 0.42).toFixed(3)})`;
        }, 80);
      } catch {
        // Level ring is visual feedback only.
      }
    },
    [stopMeter],
  );

  const startStreaming = () => {
    const invite = parsed.invite;
    if (!invite) return;
    stopResources();
    setPhase("connecting");
    setError(null);
    setMuted(false);
    setRoute("unknown");
    setRttMs(null);

    // Call getUserMedia synchronously inside the tap gesture (required on iOS Safari).
    const micPromise = openRawPhoneMic();

    void (async () => {
      let micStream: MediaStream;
      try {
        micStream = await micPromise;
      } catch (err) {
        if (!mountedRef.current) return;
        releaseWakeLock();
        setPhase("error");
        setError(micErrorText(err));
        return;
      }

      if (!mountedRef.current) {
        micStream.getTracks().forEach((t) => t.stop());
        return;
      }

      acquireWakeLock();

      streamRef.current = micStream;
      const track = micStream.getAudioTracks()[0];
      if (track) {
        track.onended = () => {
          if (!mountedRef.current || streamRef.current !== micStream) return;
          stopResources(true);
          setPhase("interrupted");
          setError("Your phone paused the microphone (for example after locking the screen or a call).");
        };
      }

      const session = createRemoteMicSender({
        deviceName: phoneDeviceLabel(),
        onMetrics: (metrics) => {
          if (!mountedRef.current || sessionRef.current !== session) return;
          setRoute(metrics.route);
          setRttMs(metrics.rttMs);
        },
        onLooperState: (state) => {
          if (!mountedRef.current || sessionRef.current !== session) return;
          setLooperState(state);
          if (state) setOnGuitar(state.onGuitar);
        },
        onCalibState: (state) => {
          if (!mountedRef.current || sessionRef.current !== session) return;
          setCalibState(state);
        },
        onDisconnect: ({ intentional, message }) => {
          if (!mountedRef.current || sessionRef.current !== session) return;
          stopResources();
          setLooperState(null);
          setCalibState(null);
          setPhase(intentional ? "disconnected" : "interrupted");
          setError(intentional ? null : message);
        },
        onError: (err) => {
          if (!mountedRef.current || sessionRef.current !== session) return;
          setError(err.message);
        },
      });
      sessionRef.current = session;

      try {
        await session.connect(invite, micStream, { allowExpiredReconnect: connectedOnceRef.current });
        if (!mountedRef.current || sessionRef.current !== session) return;
        connectedOnceRef.current = true;
        startLocalMeter(micStream);
        setPhase("connected");
      } catch (err) {
        if (!mountedRef.current) return;
        stopResources();
        setPhase("error");
        setError(err instanceof Error ? err.message : "Could not connect to your computer.");
      }
    })();
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    sessionRef.current?.setMuted(next);
  };

  const sendLooper = (action: RemoteLooperAction) => {
    sessionRef.current?.sendLooperCommand(action);
  };

  const toggleOnGuitar = () => {
    const next = !onGuitar;
    setOnGuitar(next);
    sessionRef.current?.sendPlacement(next);
  };

  const triggerCalibrate = () => {
    const cancel = Boolean(calibState?.running);
    sessionRef.current?.sendCalibrate(cancel);
  };

  const disconnect = () => {
    stopResources();
    setMuted(false);
    setLooperState(null);
    setCalibState(null);
    setRoute("unknown");
    setRttMs(null);
    setError(null);
    setPhase("disconnected");
  };

  const hostName = parsed.invite?.hostName ?? "your computer";
  const statusLine =
    muted
      ? "Muted"
      : rttMs !== null
        ? `Live · ${routeLabel(route)} · ${rttMs} ms`
        : `Live · ${routeLabel(route)}`;

  return (
    <div className="rm-sender">
      <style>{micStyles}</style>
      <header className="rm-sender-head">
        <span className="rm-sender-brand">
          <Glyph name="melody" size={18} />
          <span>Piekey</span>
        </span>
        {parsed.invite ? <span className="rm-sender-host">Mic for {hostName}</span> : null}
      </header>

      <main className={`rm-sender-main ${phase === "connected" && looperState?.open ? "is-looper-deck" : ""}`}>
        {!(phase === "connected" && looperState?.open) ? (
          <div
            className={`rm-orb-wrap ${phase === "connected" ? (muted ? "is-muted" : "is-live") : "is-idle"}`}
            aria-hidden="true"
          >
            <span className="rm-orb-glow" ref={glowRef} />
            <span className="rm-orb-core">
              <Glyph name={muted ? "volumeMute" : "mic"} size={38} />
            </span>
          </div>
        ) : null}

        {phase === "ready" ? (
          <>
            <h1>Wireless microphone</h1>
            <p className="rm-sender-sub">
              Stream this phone’s mic straight to <strong>{hostName}</strong> for acoustic guitar practice—raw capture, no echo or noise suppression.
            </p>
            <button type="button" className="rm-sender-cta" onClick={startStreaming}>
              <Glyph name="mic" size={20} />
              <span>Start microphone</span>
            </button>
          </>
        ) : null}

        {phase === "connecting" ? (
          <>
            <h1>Connecting…</h1>
            <p className="rm-sender-sub">Linking directly to {hostName} over WebRTC.</p>
          </>
        ) : null}

        {phase === "connected" ? (
          looperState?.open ? (
            <section className="rm-looper" aria-label="Phone looper remote">
              <div className="rm-looper-meta">
                <span className={`rm-sender-pill ${muted ? "is-muted" : ""}`} role="status">
                  <span className={`rm-dot ${muted ? "is-muted" : ""}`} aria-hidden="true" />
                  <span>{statusLine}</span>
                </span>
                <span className="rm-looper-info">
                  Part {looperState.partLabel} · {looperState.bpm} BPM · {looperState.layerCount} {looperState.layerCount === 1 ? "track" : "tracks"}
                </span>
              </div>

              <div className="rm-looper-beats" aria-hidden="true">
                {Array.from({ length: looperState.beatsPerBar }, (_, i) => {
                  const lit = looperState.beatIndex === i;
                  return (
                    <span
                      key={i}
                      className={`rm-beat-dot ${i === 0 ? "is-downbeat" : ""} ${lit ? (looperState.counting ? "is-count" : "is-lit") : ""}`}
                    />
                  );
                })}
              </div>

              <button
                type="button"
                className={`rm-looper-pedal phase-${looperState.phase} ${looperState.pendingCutBars ? "is-pending" : ""}`}
                onPointerDown={(e) => {
                  if (e.pointerType === "touch") {
                    lastTouchCmdAtRef.current = performance.now();
                    sendLooper("pedal");
                  }
                }}
                onClick={() => {
                  if (performance.now() - lastTouchCmdAtRef.current < 400) return;
                  sendLooper("pedal");
                }}
              >
                <span className="rm-looper-pedal-label">{looperState.primaryLabel}</span>
                <span className="rm-looper-pedal-sub">
                  {looperState.pendingCutBars
                    ? `Closing at Bar ${looperState.pendingCutBars}`
                    : looperState.phase === "recording" || looperState.phase === "overdubbing"
                      ? "Tap to close loop on Beat 1"
                      : looperState.phase === "playing"
                        ? `${looperState.activeBars} ${looperState.activeBars === 1 ? "bar" : "bars"} looping · tap to overdub`
                        : looperState.phase === "count-in"
                          ? "Count-in… tap to cancel"
                          : "Tap to start loop"}
                </span>
              </button>

              <div className="rm-looper-row is-four">
                <button
                  type="button"
                  className={looperState.phase === "playing" || looperState.phase === "recording" || looperState.phase === "overdubbing" || looperState.phase === "count-in" || looperState.drumsPlaying ? "is-stop-live" : ""}
                  disabled={looperState.phase === "empty" && !looperState.drumsPlaying}
                  onClick={() => sendLooper("stop")}
                >
                  <Glyph name={looperState.phase === "stopped" ? "play" : "stop"} size={18} />
                  <span>{looperState.phase === "stopped" ? "Play" : "Stop"}</span>
                </button>
                <button
                  type="button"
                  disabled={looperState.phase === "empty" && looperState.layerCount === 0}
                  onClick={() => sendLooper("retake")}
                >
                  <Glyph name="loop" size={18} />
                  <span>Retake</span>
                </button>
                <button
                  type="button"
                  disabled={looperState.layerCount === 0}
                  onClick={() => sendLooper("undo")}
                >
                  <Glyph name="undo" size={18} />
                  <span>Undo</span>
                </button>
                <button
                  type="button"
                  className={looperState.drumsPlaying ? "is-on" : ""}
                  aria-pressed={looperState.drumsPlaying}
                  onClick={() => sendLooper("drums")}
                >
                  <Glyph name="free" size={18} />
                  <span>Drums</span>
                </button>
              </div>

              <button
                type="button"
                className={`rm-calib-btn ${calibState?.running ? "is-running" : calibState?.measuredMs == null ? "is-needed" : "is-ok"}`}
                disabled={muted && !calibState?.running}
                onClick={triggerCalibrate}
              >
                <Glyph name={calibState?.running ? "close" : "clock"} size={17} />
                <span className="rm-calib-copy">
                  <strong>
                    {calibState?.running
                      ? `Calibrating ${calibState.played}/${calibState.total} · ${calibState.heard} heard (tap to cancel)`
                      : calibState?.measuredMs != null
                        ? `Sync calibrated · ${calibState.measuredMs} ms`
                        : "Calibrate audio sync"}
                  </strong>
                  <span>
                    {calibState?.running
                      ? "Hold phone near speakers or pluck on each click"
                      : calibState?.message
                        ? calibState.message
                        : "Tap once to lock wireless mic timing"}
                  </span>
                </span>
              </button>

              <button
                type="button"
                className={`rm-placement-btn ${onGuitar ? "is-on" : ""}`}
                aria-pressed={onGuitar}
                onClick={toggleOnGuitar}
              >
                <span className="rm-placement-title">{onGuitar ? "On guitar · Body EQ & de-thump ON" : "Room mic · Neutral EQ"}</span>
                <span className="rm-placement-hint">
                  {onGuitar ? "Cuts guitar-top boom, rumble & tap thuds" : "Tap if phone is resting flat on the guitar"}
                </span>
              </button>

              <div className="rm-sender-controls is-compact">
                <button type="button" className={muted ? "is-muted" : ""} onClick={toggleMute}>
                  <Glyph name={muted ? "mic" : "volumeMute"} size={16} />
                  <span>{muted ? "Unmute" : "Mute"}</span>
                </button>
                <button type="button" className="is-stop" onClick={disconnect}>
                  <Glyph name="close" size={16} />
                  <span>Disconnect</span>
                </button>
              </div>
              {wakeLocked ? <span className="rm-sender-wake">Screen stays awake while connected</span> : null}
            </section>
          ) : (
            <>
              <h1>{muted ? "Microphone muted" : "Listening for guitar"}</h1>
              <span className={`rm-sender-pill ${muted ? "is-muted" : ""}`} role="status">
                <span className={`rm-dot ${muted ? "is-muted" : ""}`} aria-hidden="true" />
                <span>{statusLine}</span>
              </span>
              <p className="rm-sender-sub">
                Place your phone flat on top of the guitar or facing the 12th fret. Open Looper on {hostName} for loop start/stop buttons right here.
              </p>
              <button
                type="button"
                className={`rm-calib-btn ${calibState?.running ? "is-running" : calibState?.measuredMs == null ? "is-needed" : "is-ok"}`}
                disabled={muted && !calibState?.running}
                onClick={triggerCalibrate}
              >
                <Glyph name={calibState?.running ? "close" : "clock"} size={17} />
                <span className="rm-calib-copy">
                  <strong>
                    {calibState?.running
                      ? `Calibrating ${calibState.played}/${calibState.total} · ${calibState.heard} heard (tap to cancel)`
                      : calibState?.measuredMs != null
                        ? `Sync calibrated · ${calibState.measuredMs} ms`
                        : "Calibrate audio sync"}
                  </strong>
                  <span>
                    {calibState?.running
                      ? "Hold phone near speakers or pluck on each click"
                      : calibState?.message
                        ? calibState.message
                        : "Tap once to lock wireless mic timing"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className={`rm-placement-btn ${onGuitar ? "is-on" : ""}`}
                aria-pressed={onGuitar}
                onClick={toggleOnGuitar}
              >
                <span className="rm-placement-title">{onGuitar ? "On guitar · Body EQ & de-thump ON" : "Room mic · Neutral EQ"}</span>
                <span className="rm-placement-hint">
                  {onGuitar ? "Cuts guitar-top boom, rumble & tap thuds" : "Tap if phone is resting flat on the guitar"}
                </span>
              </button>
              <div className="rm-sender-controls">
                <button type="button" className={muted ? "is-muted" : ""} onClick={toggleMute}>
                  <Glyph name={muted ? "mic" : "volumeMute"} size={18} />
                  <span>{muted ? "Unmute" : "Mute"}</span>
                </button>
                <button type="button" className="is-stop" onClick={disconnect}>
                  <Glyph name="close" size={18} />
                  <span>Disconnect</span>
                </button>
              </div>
              {wakeLocked ? <span className="rm-sender-wake">Screen stays awake while connected</span> : null}
            </>
          )
        ) : null}

        {phase === "interrupted" ? (
          <>
            <h1>Microphone paused</h1>
            <p className="rm-sender-sub">{error ?? "The connection was interrupted."}</p>
            <button type="button" className="rm-sender-cta" onClick={startStreaming}>
              <Glyph name="sync" size={20} />
              <span>Reconnect microphone</span>
            </button>
          </>
        ) : null}

        {phase === "disconnected" ? (
          <>
            <h1>Disconnected</h1>
            <p className="rm-sender-sub">
              Your phone’s microphone is off. Scan a new QR code on {hostName} whenever you want to use it again.
            </p>
          </>
        ) : null}

        {phase === "error" ? (
          <>
            <h1>Could not connect</h1>
            <p className="rm-sender-sub" role="alert">
              {error ?? "Could not start wireless microphone."}
            </p>
            {parsed.invite ? (
              <button type="button" className="rm-sender-cta" onClick={startStreaming}>
                <Glyph name="sync" size={20} />
                <span>Try again</span>
              </button>
            ) : null}
          </>
        ) : null}
      </main>

      <footer className="rm-sender-foot">
        <button
          type="button"
          onClick={() => {
            stopResources();
            onExit();
          }}
        >
          Open full Piekey app
        </button>
      </footer>
    </div>
  );
}
