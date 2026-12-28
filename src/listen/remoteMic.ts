import Peer, { type DataConnection, type MediaConnection, type PeerOptions } from "peerjs";
import { syncNetworkConfig } from "../sync/transport";

export const REMOTE_MIC_PROTOCOL = "piekey-mic-1";
export const REMOTE_MIC_DEVICE_ID = "remote-mic";
export const REMOTE_MIC_INVITE_LIFETIME_MS = 15 * 60_000;

export const DEFAULT_REMOTE_MIC_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.cloudflare.com:3478" },
  { urls: "stun:stun.l.google.com:19302" },
];

export interface RemoteMicInvite {
  v: 1;
  peerId: string;
  secret: string;
  expiresAt: number;
  hostName: string;
}

export type RemoteMicRoute = "local" | "stun" | "relay" | "unknown";

export type RemoteLooperAction = "pedal" | "stop" | "undo" | "retake" | "drums";

export interface RemoteCalibState {
  running: boolean;
  played: number;
  total: number;
  heard: number;
  measuredMs: number | null;
  message?: string;
}

export interface RemoteLooperState {
  open: boolean;
  phase: string;
  primaryLabel: string;
  drumsPlaying: boolean;
  layerCount: number;
  bpm: number;
  beatsPerBar: number;
  activeBars: number;
  beatIndex: number;
  counting: boolean;
  pendingCutBars: number | null;
  partLabel: string;
  onGuitar: boolean;
}

export interface RemoteMicMetrics {
  rttMs: number | null;
  route: RemoteMicRoute;
}

export interface RemoteMicNetworkConfig {
  signaling?: Pick<PeerOptions, "host" | "port" | "path" | "secure" | "key">;
  iceServers?: RTCIceServer[];
}

export interface RemoteMicHostCallbacks {
  hostName: string;
  network?: RemoteMicNetworkConfig;
  connectionTimeoutMs?: number;
  onWaiting?(invite: RemoteMicInvite): void;
  onStream(stream: MediaStream, info: { phoneName: string }): void;
  onMetrics?(metrics: RemoteMicMetrics): void;
  onPhoneMute?(muted: boolean): void;
  onLooperCommand?(action: RemoteLooperAction): void;
  onPlacement?(onGuitar: boolean): void;
  onCalibrate?(cancel: boolean): void;
  onDisconnect?(reason: { intentional: boolean; message: string }): void;
  onError?(error: Error): void;
}

export interface RemoteMicHost {
  start(appUrl: string): Promise<{ invite: RemoteMicInvite; url: string }>;
  sendLooperState(state: RemoteLooperState | null): void;
  sendCalibState(state: RemoteCalibState): void;
  close(): void;
}

export interface RemoteMicSenderCallbacks {
  deviceName: string;
  network?: RemoteMicNetworkConfig;
  connectionTimeoutMs?: number;
  onConnected?(info: { hostName: string }): void;
  onMetrics?(metrics: RemoteMicMetrics): void;
  onLooperState?(state: RemoteLooperState | null): void;
  onCalibState?(state: RemoteCalibState): void;
  onDisconnect?(reason: { intentional: boolean; message: string }): void;
  onError?(error: Error): void;
}

export interface RemoteMicSenderSession {
  connect(invite: RemoteMicInvite | string, stream: MediaStream, opts?: { allowExpiredReconnect?: boolean }): Promise<{ hostName: string }>;
  setMuted(muted: boolean): void;
  sendLooperCommand(action: RemoteLooperAction): void;
  sendPlacement(onGuitar: boolean): void;
  sendCalibrate(cancel?: boolean): void;
  /** `interrupted`: gone for now, as when the phone locks. The computer keeps the pairing for a reconnect. */
  close(interrupted?: boolean): void;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const PING_INTERVAL_MS = 3000;
const HEARTBEAT_TIMEOUT_MS = 12_000;
const REJOIN_MS = 4000;

function errorFrom(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}

function asObject(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid microphone message.");
  return value as Record<string, unknown>;
}

function isLooperAction(value: unknown): value is RemoteLooperAction {
  return value === "pedal" || value === "stop" || value === "undo" || value === "retake" || value === "drums";
}

function parseCalibState(value: unknown): RemoteCalibState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r.running !== "boolean" ||
    typeof r.played !== "number" ||
    typeof r.total !== "number" ||
    typeof r.heard !== "number" ||
    (r.measuredMs !== null && typeof r.measuredMs !== "number")
  ) {
    return null;
  }
  return {
    running: r.running,
    played: Math.max(0, Math.round(r.played)),
    total: Math.max(1, Math.round(r.total)),
    heard: Math.max(0, Math.round(r.heard)),
    measuredMs: r.measuredMs === null ? null : Math.max(0, Math.min(650, Math.round(r.measuredMs))),
    ...(typeof r.message === "string" && r.message ? { message: r.message.slice(0, 160) } : {}),
  };
}

function parseLooperState(value: unknown): RemoteLooperState | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  if (
    typeof r.open !== "boolean" ||
    typeof r.phase !== "string" ||
    typeof r.primaryLabel !== "string" ||
    typeof r.drumsPlaying !== "boolean" ||
    typeof r.layerCount !== "number" ||
    typeof r.bpm !== "number" ||
    typeof r.beatsPerBar !== "number" ||
    typeof r.activeBars !== "number" ||
    typeof r.beatIndex !== "number" ||
    typeof r.counting !== "boolean" ||
    (r.pendingCutBars !== null && typeof r.pendingCutBars !== "number") ||
    typeof r.partLabel !== "string" ||
    typeof r.onGuitar !== "boolean"
  ) {
    return null;
  }
  return {
    open: r.open,
    phase: r.phase.slice(0, 24),
    primaryLabel: r.primaryLabel.slice(0, 24),
    drumsPlaying: r.drumsPlaying,
    layerCount: Math.max(0, Math.round(r.layerCount)),
    bpm: Math.max(40, Math.min(240, Math.round(r.bpm))),
    beatsPerBar: Math.max(1, Math.min(12, Math.round(r.beatsPerBar))),
    activeBars: Math.max(1, Math.min(64, Math.round(r.activeBars))),
    beatIndex: Math.round(r.beatIndex),
    counting: r.counting,
    pendingCutBars: r.pendingCutBars === null ? null : Math.max(1, Math.min(64, Math.round(r.pendingCutBars))),
    partLabel: r.partLabel.slice(0, 8),
    onGuitar: r.onGuitar,
  };
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function decodeBase64Url(value: unknown, length?: number): Uint8Array {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value) || value.length > 4096) {
    throw new Error("Invalid phone mic link.");
  }
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
  if (length !== undefined && bytes.length !== length) throw new Error("Invalid phone mic key.");
  return bytes;
}

function randomCode(byteLength: number): string {
  return encodeBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

function equalStrings(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacProof(secret: string, message: string): Promise<string> {
  const keyBytes = decodeBase64Url(secret, 32);
  const key = await crypto.subtle.importKey("raw", keyBytes.slice().buffer, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return encodeBase64Url(new Uint8Array(signature));
}

function validHostPeerId(value: unknown): value is string {
  return typeof value === "string" && /^piekey-mic-[A-Za-z0-9_-]{8,64}$/.test(value);
}

function parseInvite(value: unknown, now: number, ignoreExpiry = false): RemoteMicInvite {
  const raw = asObject(value);
  if (
    raw.v !== 1 ||
    !validHostPeerId(raw.peerId) ||
    typeof raw.secret !== "string" ||
    typeof raw.expiresAt !== "number" ||
    !Number.isSafeInteger(raw.expiresAt) ||
    typeof raw.hostName !== "string"
  ) {
    throw new Error("Invalid phone mic invitation.");
  }
  decodeBase64Url(raw.secret, 32);
  if (!ignoreExpiry && raw.expiresAt <= now) throw new Error("This phone mic QR code expired. Generate a new one on your computer.");
  if (!ignoreExpiry && raw.expiresAt > now + REMOTE_MIC_INVITE_LIFETIME_MS + 60_000) throw new Error("This phone mic invitation has an invalid expiry time.");
  const hostName = raw.hostName.trim().slice(0, 60) || "Computer";
  return { v: 1, peerId: raw.peerId, secret: raw.secret, expiresAt: raw.expiresAt, hostName };
}

export function encodeRemoteMicInvite(invite: RemoteMicInvite, now = Date.now()): string {
  return encodeBase64Url(encoder.encode(JSON.stringify(parseInvite(invite, now))));
}

export function decodeRemoteMicInvite(value: string, now = Date.now()): RemoteMicInvite {
  let code = value.trim();
  if (!code || code.length > 8192) throw new Error("Invalid phone mic invitation.");
  if (code.includes("#")) code = new URLSearchParams(code.slice(code.indexOf("#") + 1)).get("mic") ?? "";
  else if (code.startsWith("mic=")) code = new URLSearchParams(code).get("mic") ?? "";
  try {
    return parseInvite(JSON.parse(decoder.decode(decodeBase64Url(code))), now);
  } catch (error) {
    if (error instanceof Error && error.message.includes("expired")) throw error;
    throw new Error("Invalid phone mic invitation. Scan a fresh QR code from your computer.");
  }
}

export function isLocalhostName(hostname: string): boolean {
  return /^(localhost|127\..*|\[::1\]|::1)$/.test(hostname);
}

/** Build a phone-openable URL with the invite secret placed strictly in the URL fragment. */
export function buildRemoteMicUrl(appUrl: string, invite: RemoteMicInvite, now = Date.now()): string {
  let parsed: URL;
  try {
    parsed = new URL(appUrl);
  } catch {
    throw new Error("Enter the app’s HTTPS address (for example your hosted Piekey URL).");
  }
  if (isLocalhostName(parsed.hostname)) {
    throw new Error("Enter the app’s HTTPS address. A laptop localhost address cannot open on your phone.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Phone microphone access requires HTTPS. Enter the app’s HTTPS address.");
  }
  parsed.search = "";
  parsed.hash = new URLSearchParams({ mic: encodeRemoteMicInvite(invite, now) }).toString();
  return parsed.toString();
}

/**
 * Tune WebRTC Opus SDP for low-latency acoustic guitar capture:
 * - disable DTX so quiet sustained acoustic notes never drop out
 * - raise bitrate to 128 kbps for clean harmonic spectrum and chord detection
 * - request 10 ms frame packetization to shave transport latency
 */
export function optimizeGuitarOpusSdp(sdp: string): string {
  const eol = sdp.includes("\r\n") ? "\r\n" : "\n";
  const lines = sdp.split(/\r?\n/);
  const rtpmapIndex = lines.findIndex((line) => /^a=rtpmap:(\d+)\s+opus\/48000(?:\/2)?$/i.test(line));
  if (rtpmapIndex < 0) return sdp;
  const match = lines[rtpmapIndex].match(/^a=rtpmap:(\d+)\s+opus\/48000/i);
  if (!match) return sdp;
  const pt = match[1];
  const desired: Record<string, string> = {
    minptime: "10",
    usedtx: "0",
    useinbandfec: "0",
    stereo: "0",
    "sprop-stereo": "0",
    maxaveragebitrate: "128000",
  };
  const fmtpPrefix = `a=fmtp:${pt} `;
  const fmtpIndex = lines.findIndex((line) => line.startsWith(fmtpPrefix));
  let insertAfter = rtpmapIndex;
  if (fmtpIndex >= 0) {
    const existing = lines[fmtpIndex]
      .slice(fmtpPrefix.length)
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean);
    const params = new Map<string, string>();
    for (const part of existing) {
      const eq = part.indexOf("=");
      if (eq > 0) params.set(part.slice(0, eq).trim().toLowerCase(), part.slice(eq + 1).trim());
    }
    for (const [key, val] of Object.entries(desired)) params.set(key, val);
    lines[fmtpIndex] = `${fmtpPrefix}${Array.from(params.entries())
      .map(([key, val]) => `${key}=${val}`)
      .join(";")}`;
    insertAfter = fmtpIndex;
  } else {
    lines.splice(
      rtpmapIndex + 1,
      0,
      `${fmtpPrefix}${Object.entries(desired)
        .map(([key, val]) => `${key}=${val}`)
        .join(";")}`,
    );
    insertAfter = rtpmapIndex + 1;
  }
  const audioStart = lines.findIndex((line) => line.startsWith("m=audio "));
  if (audioStart >= 0) {
    let audioEnd = lines.length;
    for (let i = audioStart + 1; i < lines.length; i++) {
      if (lines[i].startsWith("m=")) {
        audioEnd = i;
        break;
      }
    }
    const ptimeIndex = lines.findIndex((line, i) => i > audioStart && i < audioEnd && line.startsWith("a=ptime:"));
    if (ptimeIndex >= 0) lines[ptimeIndex] = "a=ptime:10";
    else lines.splice(Math.min(insertAfter + 1, audioEnd), 0, "a=ptime:10");
  }
  return lines.join(eol);
}

export function routeLabel(route: RemoteMicRoute): string {
  if (route === "local") return "Local Wi-Fi";
  if (route === "stun") return "Direct (STUN)";
  if (route === "relay") return "Relayed (TURN)";
  return "Wireless";
}

function resolveNetwork(override?: RemoteMicNetworkConfig): {
  signaling?: Pick<PeerOptions, "host" | "port" | "path" | "secure" | "key">;
  iceServers: RTCIceServer[];
} {
  const fromEnv = override ?? syncNetworkConfig();
  return {
    signaling: fromEnv.signaling,
    iceServers: fromEnv.iceServers?.length ? fromEnv.iceServers : DEFAULT_REMOTE_MIC_ICE_SERVERS,
  };
}

function applyLowLatencyReceiverHints(pc: RTCPeerConnection | undefined): void {
  if (!pc?.getReceivers) return;
  try {
    for (const receiver of pc.getReceivers()) {
      const ext = receiver as RTCRtpReceiver & { playoutDelayHint?: number; jitterBufferTarget?: number };
      if ("playoutDelayHint" in ext) ext.playoutDelayHint = 0.01;
      if ("jitterBufferTarget" in ext) ext.jitterBufferTarget = 10;
    }
  } catch {
    // Optional browser tuning only.
  }
}

async function readIceMetrics(pc: RTCPeerConnection | undefined): Promise<RemoteMicMetrics> {
  if (!pc?.getStats) return { route: "unknown", rttMs: null };
  try {
    const stats = await pc.getStats();
    let activePair: Record<string, unknown> | undefined;
    const candidates = new Map<string, Record<string, unknown>>();
    stats.forEach((entry) => {
      const rec = entry as unknown as Record<string, unknown>;
      if (rec.type === "local-candidate" || rec.type === "remote-candidate") {
        if (typeof rec.id === "string") candidates.set(rec.id, rec);
      } else if (rec.type === "candidate-pair" && (rec.nominated || rec.state === "succeeded")) {
        if (!activePair || rec.nominated) activePair = rec;
      }
    });
    if (!activePair) return { route: "unknown", rttMs: null };
    const local = typeof activePair.localCandidateId === "string" ? candidates.get(activePair.localCandidateId) : undefined;
    const remote = typeof activePair.remoteCandidateId === "string" ? candidates.get(activePair.remoteCandidateId) : undefined;
    const types = [local?.candidateType, remote?.candidateType];
    const route: RemoteMicRoute = types.includes("relay")
      ? "relay"
      : types.includes("srflx") || types.includes("prflx")
        ? "stun"
        : types.includes("host")
          ? "local"
          : "unknown";
    const rttSec =
      typeof activePair.currentRoundTripTime === "number" && Number.isFinite(activePair.currentRoundTripTime)
        ? activePair.currentRoundTripTime
        : null;
    return { route, rttMs: rttSec !== null ? Math.round(rttSec * 1000) : null };
  } catch {
    return { route: "unknown", rttMs: null };
  }
}

/** Resolves to true once media can flow, to false when `gone`; rejects when the two cannot reach each other. */
function whenReached(pc: RTCPeerConnection | undefined, gone: () => boolean): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const state = pc?.iceConnectionState;
      if (gone()) resolve(false);
      else if (state === "failed") reject(new Error("Your phone and computer could not reach each other. Put both on the same Wi-Fi and try again."));
      else if (state === undefined || state === "connected" || state === "completed") resolve(true);
      else setTimeout(check, 100);
    };
    check();
  });
}

function sendJson(conn: DataConnection | undefined, payload: Record<string, unknown>): void {
  if (!conn?.open) return;
  try {
    conn.send(payload);
  } catch {
    // Connection closed mid-send; close handler will clean up.
  }
}

/** Both ends work this out from the pairing's nonces. The QR code alone does not give it away. */
const resumeKeyFor = (secret: string, hostNonce: string, phoneNonce: string) => hmacProof(secret, `${REMOTE_MIC_PROTOCOL}:resume-key:${hostNonce}:${phoneNonce}`);

/**
 * Laptop-side host: opens an ephemeral PeerJS endpoint, authenticates one phone via HMAC over
 * the control channel, answers its audio-only WebRTC call (`recvonly`), and delivers the live
 * `MediaStream` into `useInput`.
 */
export function createRemoteMicHost(callbacks: RemoteMicHostCallbacks): RemoteMicHost {
  const timeoutMs = callbacks.connectionTimeoutMs ?? 20_000;
  let peer: Peer | undefined;
  let invite: RemoteMicInvite | undefined;
  // A key proves that a reconnecting phone is the one that paired, once the QR code has expired. Each acceptance
  // makes a new one; the one before stays good until the phone's call shows that the acceptance arrived.
  let resumeKeys: string[] = [];
  let abortStart: (() => void) | undefined;
  let disposed = false;
  let activeControl: DataConnection | undefined;
  let activeCall: MediaConnection | undefined;
  let activeStream: MediaStream | undefined;
  let pendingCall: { peerId: string; callToken: string; phoneName: string } | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let lastPongAt = 0;
  let lastPingRttMs: number | null = null;
  let intentionalDisconnect = false;

  const stopHeartbeat = () => {
    if (pingTimer !== undefined) {
      clearInterval(pingTimer);
      pingTimer = undefined;
    }
  };

  const dropActivePhone = (notify: boolean, intentional: boolean, message: string) => {
    stopHeartbeat();
    const hadSession = Boolean(activeCall || activeStream || activeControl);
    const control = activeControl;
    const call = activeCall;
    const stream = activeStream;
    activeControl = undefined;
    activeCall = undefined;
    activeStream = undefined;
    pendingCall = undefined;
    lastPingRttMs = null;
    if (intentional && control?.open) {
      sendJson(control, { type: "bye" });
      setTimeout(() => {
        try { call?.close(); } catch { /* ignore */ }
        try { control?.close(); } catch { /* ignore */ }
      }, 50);
    } else {
      try { call?.close(); } catch { /* ignore */ }
      try { control?.close(); } catch { /* ignore */ }
    }
    stream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    });
    rejoin(); // the phone can only come back through the broker
    if (notify && hadSession && !disposed) {
      callbacks.onDisconnect?.({ intentional, message });
    }
  };

  /** Back to the pairing broker when it has dropped us, again and again until it answers. The sound itself does not go through it. */
  let rejoinTimer: ReturnType<typeof setTimeout> | undefined;
  const rejoin = () => {
    const current = peer;
    if (disposed || !current?.disconnected || current.destroyed) return;
    try { current.reconnect(); } catch { /* tried again below */ }
    clearTimeout(rejoinTimer);
    rejoinTimer = setTimeout(rejoin, REJOIN_MS);
  };

  const startHeartbeat = (control: DataConnection, call: MediaConnection) => {
    stopHeartbeat();
    lastPongAt = Date.now();
    const poll = () => {
      if (disposed || activeControl !== control || activeCall !== call) return;
      if (Date.now() - lastPongAt > HEARTBEAT_TIMEOUT_MS) {
        dropActivePhone(true, false, "Phone microphone connection timed out. Reconnect on your phone or choose another input.");
        return;
      }
      sendJson(control, { type: "ping", t: performance.now() });
      void readIceMetrics(call.peerConnection).then((ice) => {
        if (disposed || activeCall !== call) return;
        const rttMs = ice.rttMs ?? lastPingRttMs;
        callbacks.onMetrics?.({ route: ice.route, rttMs });
      });
    };
    poll();
    pingTimer = setInterval(poll, PING_INTERVAL_MS);
  };

  const handleControl = (conn: DataConnection) => {
    if (disposed || !invite) {
      conn.close();
      return;
    }
    const meta = conn.metadata && typeof conn.metadata === "object" ? (conn.metadata as Record<string, unknown>) : null;
    if (meta?.protocol !== REMOTE_MIC_PROTOCOL) {
      conn.close();
      return;
    }
    const hostNonce = randomCode(16);
    let authed = false;
    let checking = false;
    let closed = false;
    const authTimer = setTimeout(() => {
      if (!authed) conn.close();
    }, 10_000);

    const sendChallenge = () => {
      if (disposed || authed) return;
      sendJson(conn, { type: "challenge", nonce: hostNonce, hostName: invite!.hostName });
    };

    conn.on("open", sendChallenge);
    if (conn.open) sendChallenge();

    conn.on("data", (raw: unknown) => {
      if (disposed || !invite) return;
      let msg: Record<string, unknown>;
      try {
        msg = asObject(raw);
      } catch {
        conn.close();
        return;
      }
      if (!authed) {
        if (msg.type !== "auth" || typeof msg.nonce !== "string" || typeof msg.proof !== "string") {
          conn.close();
          return;
        }
        if (checking) return; // one proof per connection; its answer is on the way
        const expired = Date.now() >= invite.expiresAt;
        const resuming = resumeKeys;
        const resume = typeof msg.resume === "string" ? msg.resume : null;
        const closeSoon = () => setTimeout(() => { try { conn.close(); } catch { /* ignore */ } }, 50);
        if (expired && (!resuming.length || resume === null)) {
          sendJson(conn, { type: "reject", reason: "expired" });
          closeSoon();
          return;
        }
        const phoneNonce = msg.nonce;
        const phoneName = typeof msg.deviceName === "string" && msg.deviceName.trim() ? msg.deviceName.trim().slice(0, 60) : "Phone";
        const currentInvite = invite;
        checking = true;
        const gone = () => disposed || closed || invite !== currentInvite;
        void (async () => {
          try {
            const expected = await hmacProof(currentInvite.secret, `${REMOTE_MIC_PROTOCOL}:phone:${hostNonce}:${phoneNonce}`);
            let known: string | undefined;
            if (resume !== null) for (const key of resuming) if (equalStrings(await hmacProof(key, `${REMOTE_MIC_PROTOCOL}:resume:${hostNonce}:${phoneNonce}`), resume)) known = key;
            if (gone()) { conn.close(); return; }
            if (expired && known === undefined) {
              sendJson(conn, { type: "reject", reason: "expired" });
              closeSoon();
              return;
            }
            if (!equalStrings(expected, msg.proof as string)) {
              sendJson(conn, { type: "reject", reason: "unauthorized" });
              closeSoon();
              return;
            }
            const callToken = randomCode(16);
            const hostProof = await hmacProof(currentInvite.secret, `${REMOTE_MIC_PROTOCOL}:host:${phoneNonce}:${hostNonce}:${callToken}`);
            const nextResume = await resumeKeyFor(currentInvite.secret, hostNonce, phoneNonce);
            if (gone()) { conn.close(); return; }
            clearTimeout(authTimer);
            authed = true;
            resumeKeys = [...(known === undefined ? resumeKeys : [known]), nextResume].slice(-2);
            intentionalDisconnect = false;
            // Replace any stale phone connection cleanly (supports seamless reconnect from the same phone).
            if (activeControl && activeControl !== conn) {
              dropActivePhone(false, false, "");
            }
            activeControl = conn;
            pendingCall = { peerId: conn.peer, callToken, phoneName };
            sendJson(conn, { type: "accept", hostProof, callToken });
          } catch {
            conn.close();
          }
        })();
        return;
      }

      if (conn !== activeControl) return;
      if (msg.type === "pong" && typeof msg.t === "number" && Number.isFinite(msg.t)) {
        lastPongAt = Date.now();
        lastPingRttMs = Math.max(0, Math.round(performance.now() - msg.t));
      } else if (msg.type === "mute" && typeof msg.muted === "boolean") {
        lastPongAt = Date.now();
        callbacks.onPhoneMute?.(msg.muted);
      } else if (msg.type === "looper" && isLooperAction(msg.action)) {
        lastPongAt = Date.now();
        callbacks.onLooperCommand?.(msg.action);
      } else if (msg.type === "placement" && typeof msg.onGuitar === "boolean") {
        lastPongAt = Date.now();
        callbacks.onPlacement?.(msg.onGuitar);
      } else if (msg.type === "calibrate") {
        lastPongAt = Date.now();
        callbacks.onCalibrate?.(Boolean(msg.cancel));
      } else if (msg.type === "bye") {
        intentionalDisconnect = true;
        dropActivePhone(true, true, "Phone microphone disconnected.");
      }
    });

    conn.on("close", () => {
      closed = true;
      clearTimeout(authTimer);
      if (activeControl === conn && !disposed) {
        const wasIntentional = intentionalDisconnect;
        dropActivePhone(
          true,
          wasIntentional,
          wasIntentional ? "Phone microphone disconnected." : "Phone microphone disconnected. Tap Reconnect on your phone or choose another input.",
        );
      }
    });

    conn.on("error", () => {
      closed = true;
      clearTimeout(authTimer);
      if (activeControl === conn && !disposed) {
        dropActivePhone(true, false, "Lost connection to phone microphone.");
      }
    });
  };

  const handleCall = (call: MediaConnection) => {
    const meta = call.metadata && typeof call.metadata === "object" ? (call.metadata as Record<string, unknown>) : null;
    if (
      disposed ||
      !pendingCall ||
      meta?.protocol !== REMOTE_MIC_PROTOCOL ||
      call.peer !== pendingCall.peerId ||
      typeof meta?.callToken !== "string" ||
      !equalStrings(meta.callToken, pendingCall.callToken)
    ) {
      call.close();
      return;
    }
    const phoneName = pendingCall.phoneName;
    pendingCall = undefined;
    resumeKeys = resumeKeys.slice(-1);
    activeCall = call;

    call.on("stream", (stream) => {
      if (disposed || activeCall !== call) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      activeStream = stream;
      applyLowLatencyReceiverHints(call.peerConnection);
      callbacks.onPhoneMute?.(false);
      callbacks.onStream(stream, { phoneName });
      if (activeControl) {
        startHeartbeat(activeControl, call);
        if (lastLooperState) sendJson(activeControl, { type: "looper-state", state: lastLooperState });
        if (lastCalibState) sendJson(activeControl, { type: "calib-state", state: lastCalibState });
      }
    });

    call.on("close", () => {
      if (activeCall === call && !disposed) {
        const wasIntentional = intentionalDisconnect;
        dropActivePhone(
          true,
          wasIntentional,
          wasIntentional ? "Phone microphone disconnected." : "Phone microphone audio stream ended.",
        );
      }
    });

    call.on("error", () => {
      if (activeCall === call && !disposed) {
        dropActivePhone(true, false, "Phone microphone audio connection failed.");
      }
    });

    // Receive-only answer: laptop does not need local microphone permission to hear the phone.
    call.answer(undefined, { sdpTransform: optimizeGuitarOpusSdp });
    applyLowLatencyReceiverHints(call.peerConnection);
  };

  let lastLooperState: RemoteLooperState | null = null;
  let lastCalibState: RemoteCalibState | null = null;
  return {
    async start(appUrl: string) {
      if (disposed) throw new Error("Phone mic session was closed.");
      if (!globalThis.crypto?.subtle || !globalThis.RTCPeerConnection) {
        throw new Error("Wireless phone mic needs a modern browser with WebRTC and Web Crypto support.");
      }
      const network = resolveNetwork(callbacks.network);
      const nextInvite: RemoteMicInvite = {
        v: 1,
        peerId: `piekey-mic-${randomCode(12)}`,
        secret: randomCode(32),
        expiresAt: Date.now() + REMOTE_MIC_INVITE_LIFETIME_MS,
        hostName: callbacks.hostName.trim().slice(0, 60) || "Computer",
      };
      const url = buildRemoteMicUrl(appUrl, nextInvite);
      abortStart?.();
      dropActivePhone(false, false, "");
      const previous = peer;
      peer = undefined;
      try { previous?.destroy(); } catch { /* already gone */ }
      invite = nextInvite;
      resumeKeys = [];

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          finish(new Error("Could not reach the pairing broker. Check your internet connection and try again."));
        }, timeoutMs);
        let own: Peer | undefined;
        const abort = () => finish(new Error("Phone mic session was closed."));
        abortStart = abort;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (abortStart === abort) abortStart = undefined;
          if (err) {
            try { own?.destroy(); } catch { /* already gone */ }
            if (peer === own) peer = undefined;
            reject(err);
          } else {
            resolve();
          }
        };

        try {
          const current = new Peer(nextInvite.peerId, {
            ...network.signaling,
            config: { iceServers: network.iceServers },
          });
          peer = own = current;
          current.on("open", () => {
            if (peer === current && !disposed) {
              callbacks.onWaiting?.(nextInvite);
              finish();
            }
          });
          current.on("connection", (conn) => {
            if (peer === current && !disposed) handleControl(conn);
            else conn.close();
          });
          current.on("call", (call) => {
            if (peer === current && !disposed) handleCall(call);
            else call.close();
          });
          current.on("error", (err) => {
            if (peer !== current || disposed) return;
            if (!settled) finish(errorFrom(err));
            else if (!activeStream) callbacks.onError?.(errorFrom(err));
          });
          current.on("disconnected", () => {
            if (peer === current) rejoin();
          });
        } catch (err) {
          finish(errorFrom(err));
        }
      });

      return { invite: nextInvite, url };
    },
    sendLooperState(state: RemoteLooperState | null) {
      lastLooperState = state;
      if (activeControl?.open) sendJson(activeControl, { type: "looper-state", state });
    },
    sendCalibState(state: RemoteCalibState) {
      lastCalibState = state;
      if (activeControl?.open) sendJson(activeControl, { type: "calib-state", state });
    },
    close() {
      disposed = true;
      clearTimeout(rejoinTimer);
      abortStart?.();
      const hadOpenControl = Boolean(activeControl?.open);
      const currentPeer = peer;
      peer = undefined;
      invite = undefined;
      dropActivePhone(false, true, "");
      if (hadOpenControl) {
        setTimeout(() => {
          try { currentPeer?.destroy(); } catch { /* ignore */ }
        }, 50);
      } else {
        try { currentPeer?.destroy(); } catch { /* ignore */ }
      }
    },
  };
}

/** The phone's last pairing, for reconnecting after the QR code has expired. Kept in memory only. */
let phonePairing: { invite: string; key: string } | undefined;

/**
 * Phone-side sender: connects to the laptop host, mutually authenticates with the QR secret,
 * streams the phone's raw microphone via low-latency Opus WebRTC, and reports live mute/RTT.
 */
export function createRemoteMicSender(callbacks: RemoteMicSenderCallbacks): RemoteMicSenderSession {
  const timeoutMs = callbacks.connectionTimeoutMs ?? 20_000;
  let peer: Peer | undefined;
  let control: DataConnection | undefined;
  let call: MediaConnection | undefined;
  let stream: MediaStream | undefined;
  let disposed = false;
  let statsTimer: ReturnType<typeof setInterval> | undefined;
  let intentionalDisconnect = false;
  let attempt = 0;

  const stopTimers = () => {
    if (statsTimer !== undefined) {
      clearInterval(statsTimer);
      statsTimer = undefined;
    }
  };

  const cleanup = (notify: boolean, intentional: boolean, message: string) => {
    stopTimers();
    const had = Boolean(control || call || peer);
    const activeConn = control;
    control = undefined;
    const activeCall = call;
    call = undefined;
    const activePeer = peer;
    peer = undefined;
    if (intentional && activeConn?.open) {
      sendJson(activeConn, { type: "bye" });
      setTimeout(() => {
        try { activeCall?.close(); } catch { /* ignore */ }
        try { activeConn?.close(); } catch { /* ignore */ }
        try { activePeer?.destroy(); } catch { /* ignore */ }
      }, 50);
    } else {
      try { activeCall?.close(); } catch { /* ignore */ }
      try { activeConn?.close(); } catch { /* ignore */ }
      try { activePeer?.destroy(); } catch { /* ignore */ }
    }
    if (notify && had && !disposed) {
      callbacks.onDisconnect?.({ intentional, message });
    }
  };

  return {
    async connect(rawInvite, micStream, opts) {
      if (disposed) throw new Error("Microphone session was closed.");
      if (!globalThis.crypto?.subtle || !globalThis.RTCPeerConnection) {
        throw new Error("This browser does not support WebRTC microphone streaming.");
      }
      const allowExpired = Boolean(opts?.allowExpiredReconnect);
      const invite =
        typeof rawInvite === "string"
          ? decodeRemoteMicInvite(rawInvite)
          : parseInvite(rawInvite, Date.now(), allowExpired);
      const network = resolveNetwork(callbacks.network);
      cleanup(false, false, "");
      const mine = ++attempt;
      intentionalDisconnect = false;
      stream = micStream;

      return await new Promise<{ hostName: string }>((resolve, reject) => {
        let settled = false;
        let accepted = false;
        const timer = setTimeout(() => {
          fail(new Error("Could not reach your computer. Keep the QR dialog open on your laptop and try again."));
        }, timeoutMs);

        const finish = (err?: Error, hostName?: string) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (err) {
            if (mine === attempt) cleanup(false, false, ""); // a newer attempt keeps its own connection
            reject(err);
          } else {
            resolve({ hostName: hostName ?? invite.hostName });
          }
        };

        const fail = (err: Error) => {
          if (!settled) finish(err);
          else if (!disposed && mine === attempt) {
            callbacks.onError?.(err);
            cleanup(true, false, err.message);
          }
        };

        try {
          const currentPeer = new Peer(`piekey-phone-${randomCode(10)}`, {
            ...network.signaling,
            config: { iceServers: network.iceServers },
          });
          peer = currentPeer;

          currentPeer.on("open", () => {
            if (peer !== currentPeer || disposed) return;
            const conn = currentPeer.connect(invite.peerId, {
              reliable: true,
              serialization: "json",
              metadata: { protocol: REMOTE_MIC_PROTOCOL },
            });
            control = conn;
            const phoneNonce = randomCode(16);
            let hostNonce = "";

            conn.on("data", (raw: unknown) => {
              if (disposed || control !== conn) return;
              let msg: Record<string, unknown>;
              try {
                msg = asObject(raw);
              } catch {
                fail(new Error("Received an invalid message from your computer."));
                return;
              }
              if (msg.type === "challenge" && typeof msg.nonce === "string" && !hostNonce) {
                hostNonce = msg.nonce;
                const known = phonePairing?.invite === invite.secret ? phonePairing.key : undefined;
                void Promise.all([
                  hmacProof(invite.secret, `${REMOTE_MIC_PROTOCOL}:phone:${hostNonce}:${phoneNonce}`),
                  known ? hmacProof(known, `${REMOTE_MIC_PROTOCOL}:resume:${hostNonce}:${phoneNonce}`) : undefined,
                ])
                  .then(([proof, resume]) => {
                    if (disposed || control !== conn) return;
                    sendJson(conn, {
                      type: "auth",
                      nonce: phoneNonce,
                      proof,
                      ...(resume ? { resume } : {}),
                      deviceName: callbacks.deviceName.trim().slice(0, 60) || "Phone",
                    });
                  })
                  .catch((err: unknown) => fail(errorFrom(err)));
                return;
              }
              if (msg.type === "reject") {
                const reason = msg.reason === "expired"
                  ? "This QR code expired. Generate a fresh one on your computer."
                  : "Your computer rejected this microphone link. Scan a new QR code.";
                fail(new Error(reason));
                return;
              }
              if (
                msg.type === "accept" &&
                !accepted &&
                hostNonce &&
                typeof msg.hostProof === "string" &&
                typeof msg.callToken === "string"
              ) {
                const callToken = msg.callToken;
                accepted = true; // one call per connection, however often it is answered
                void Promise.all([
                  hmacProof(invite.secret, `${REMOTE_MIC_PROTOCOL}:host:${phoneNonce}:${hostNonce}:${callToken}`),
                  resumeKeyFor(invite.secret, hostNonce, phoneNonce),
                ])
                  .then(([expectedHostProof, key]) => {
                    if (disposed || control !== conn) return;
                    if (!equalStrings(expectedHostProof, msg.hostProof as string)) {
                      fail(new Error("Could not verify your computer. Scan a fresh QR code."));
                      return;
                    }
                    phonePairing = { invite: invite.secret, key };
                    const mediaCall = currentPeer.call(invite.peerId, micStream, {
                      metadata: { protocol: REMOTE_MIC_PROTOCOL, callToken },
                      sdpTransform: optimizeGuitarOpusSdp,
                    });
                    if (!mediaCall) {
                      fail(new Error("Could not start audio stream to your computer."));
                      return;
                    }
                    call = mediaCall;
                    let ended = false;
                    mediaCall.on("close", () => {
                      ended = true;
                      if (call === mediaCall && !disposed) {
                        const wasIntentional = intentionalDisconnect;
                        cleanup(true, wasIntentional, wasIntentional ? "Disconnected." : "Audio stream closed by your computer.");
                      }
                    });
                    mediaCall.on("error", (err) => {
                      if (call === mediaCall && !disposed) fail(errorFrom(err));
                    });
                    stopTimers();
                    statsTimer = setInterval(() => {
                      if (disposed || call !== mediaCall) return;
                      void readIceMetrics(mediaCall.peerConnection).then((metrics) => {
                        if (!disposed && call === mediaCall) callbacks.onMetrics?.(metrics);
                      });
                    }, PING_INTERVAL_MS);
                    // Calling is not being heard: only once the two have found a way to each other
                    whenReached(mediaCall.peerConnection, () => ended || disposed || call !== mediaCall).then((reached) => {
                      if (!reached || ended || disposed || call !== mediaCall) return;
                      callbacks.onConnected?.({ hostName: invite.hostName });
                      finish(undefined, invite.hostName);
                    }, (err: unknown) => { if (call === mediaCall) fail(errorFrom(err)); });
                  })
                  .catch((err: unknown) => fail(errorFrom(err)));
                return;
              }
              if (msg.type === "ping" && typeof msg.t === "number") {
                sendJson(conn, { type: "pong", t: msg.t });
              } else if (msg.type === "looper-state") {
                callbacks.onLooperState?.(msg.state === null ? null : parseLooperState(msg.state));
              } else if (msg.type === "calib-state") {
                const parsed = parseCalibState(msg.state);
                if (parsed) callbacks.onCalibState?.(parsed);
              } else if (msg.type === "bye") {
                intentionalDisconnect = true;
                cleanup(true, true, "Disconnected by your computer.");
              }
            });

            conn.on("close", () => {
              if (control === conn && !disposed) {
                if (!settled) fail(new Error("Your computer closed the pairing before audio started."));
                else {
                  const wasIntentional = intentionalDisconnect;
                  cleanup(true, wasIntentional, wasIntentional ? "Disconnected." : "Connection to your computer dropped.");
                }
              }
            });

            conn.on("error", (err) => {
              if (control === conn && !disposed) {
                const errObj = errorFrom(err);
                const msg = /negotiation|ice|candidate|nat/i.test(errObj.message)
                  ? "Could not connect peer-to-peer (mobile data or strict Wi-Fi blocks direct STUN). Put your phone on the same Wi-Fi as your computer — or configure a TURN relay."
                  : errObj.message;
                fail(new Error(msg));
              }
            });
          });

          currentPeer.on("error", (err) => {
            if (peer !== currentPeer || disposed) return;
            const errObj = errorFrom(err);
            const msg = /peer-unavailable|Could not connect to peer/i.test(errObj.message)
              ? "Your computer is no longer waiting for this QR code. Open Phone mic on your laptop and scan again."
              : errObj.message;
            fail(new Error(msg));
          });
        } catch (err) {
          fail(errorFrom(err));
        }
      });
    },

    setMuted(muted: boolean) {
      stream?.getAudioTracks().forEach((track) => {
        track.enabled = !muted;
      });
      sendJson(control, { type: "mute", muted });
    },

    sendLooperCommand(action: RemoteLooperAction) {
      sendJson(control, { type: "looper", action });
    },

    sendPlacement(onGuitar: boolean) {
      sendJson(control, { type: "placement", onGuitar });
    },

    sendCalibrate(cancel = false) {
      sendJson(control, { type: "calibrate", cancel });
    },

    close(interrupted = false) {
      disposed = true;
      intentionalDisconnect = !interrupted;
      cleanup(false, !interrupted, "");
    },
  };
}
