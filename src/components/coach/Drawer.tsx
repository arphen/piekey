// The room's settings drawer and its controls.
import { useMemo, useRef, type ReactNode } from "react";
import { useDialogFocus } from "../../nav/useDialogFocus";
import { useOutputs } from "../../audio/output";
import type { InputApi } from "../../listen/useInput";
import { type Deck } from "../../song/deck";
import { pretty } from "../../song/harmony";
import { boxCounts, isExcluded, type LoopMode } from "../../song/leitner";
import { type SessionApi } from "../../song/useSession";
import { clampTargetAccuracy, MAX_TARGET_ACCURACY, MIN_TARGET_ACCURACY } from "../../song/visit";
import { Ear } from "../Ear";
import { ToneTag } from "../GuitarPad";
import { type LabelMode } from "../Fretboard";
import { RecordingRecovery } from "../RecordingStatus";
import { useFlowingWater } from "../abyssal/preference";
import { ROOM_MODES, useRoomRender, type RoomMode } from "../../pool/mode";
import { ZOOM_NAMES, useScoreZoom } from "../../song/scoreZoom";
import { MAX_NAV_SILENCE_S, MIN_NAV_SILENCE_S, useNavSilence } from "../../nav/silence";
import { VolumePanel } from "../VolumeControl";
import { RemoteMicControl } from "../RemoteMicControl";
import { SCORE_LABEL_MODES, type ScoreLabelMode } from "./shared";

export function Gear() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="3.2" />
      <path d="M12 2.8 v2.6 M12 18.6 v2.6 M2.8 12 h2.6 M18.6 12 h2.6 M5.5 5.5 l1.9 1.9 M16.6 16.6 l1.9 1.9 M18.5 5.5 l-1.9 1.9 M7.4 16.6 l-1.9 1.9" />
    </svg>
  );
}

// ---------- behind the gear: everything that isn't the exercise ----------

function Switch({ on, onChange, children, tone, lit }: { on: boolean; onChange(on: boolean): void; children: ReactNode; tone?: number | null; lit?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="ss-switch" onClick={() => onChange(!on)}>
      <span>{children}</span>
      <span className="ss-switch-end">
        <ToneTag pc={tone} lit={lit ?? false} />
        <i />
      </span>
    </button>
  );
}

function Seg<T extends string | number | null>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string; title?: string }[]; onChange(v: T): void }) {
  return (
    <div className="ss-row">
      <span>{label}</span>
      <span className="ss-seg" role="group" aria-label={label}>
        {options.map((o) => (
          <button type="button" key={String(o.value)} className={o.value === value ? "is-on" : ""} title={o.title} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </span>
    </div>
  );
}

const ROOM_LABEL: Record<RoomMode, string> = { still: "still", water: "water", living: "living", "living-power": "living on power" };

export function Drawer({
  deck,
  session: s,
  input,
  outputs,
  plan,
  windowP,
  onWindow,
  labels,
  onLabels,
  scoreLabels,
  onScoreLabels,
  full,
  onFull,
  tones,
  tapped,
  onClose,
  onCalibrate,
  mix,
  onMix,
}: {
  deck: Deck;
  session: SessionApi;
  input: InputApi;
  outputs: ReturnType<typeof useOutputs>;
  plan: string[];
  windowP: number | null;
  onWindow(p: number | null): void;
  labels: LabelMode;
  onLabels(l: LabelMode): void;
  scoreLabels: ScoreLabelMode;
  onScoreLabels(m: ScoreLabelMode): void;
  full: boolean;
  onFull(): void;
  tones: number[];
  tapped: number | null;
  onClose(): void;
  onCalibrate(): void;
  mix: boolean | null; // null: there are no other tunes
  onMix(): void;
}) {
  const panel = useRef<HTMLElement>(null);
  useDialogFocus(panel); // the room itself listens for Escape
  const byId = useMemo(() => new Map(deck.cards.map((c) => [c.id, c])), [deck]);
  const { settings, updateSettings, store } = s;
  const targetAcc = clampTargetAccuracy(settings.targetAccuracy);
  const accMode = targetAcc >= 0.94 ? "precision" : targetAcc <= 0.85 ? "stretch" : "balanced";
  const room = useRoomRender();
  const flowing = useFlowingWater();
  const scoreZoom = useScoreZoom(s.box);
  const navSilence = useNavSilence();
  const live = s.running && !s.finished;
  const list = s.running ? s.queue : plan;
  const counts = boxCounts(deck, store);
  const max = Math.max(1, ...counts.boxes, counts.fresh);
  const listening = input.status === "listening";
  return (
    <>
      <div className="ss-scrim" onClick={onClose} />
      <aside className="ss-drawer" ref={panel} tabIndex={-1} aria-label="settings">
        <header>
          <h2>Settings</h2>
          <button type="button" className="ss-icon" onClick={onClose} aria-label="close settings">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6 L18 18 M18 6 L6 18" />
            </svg>
          </button>
        </header>

        <RecordingRecovery input={input} tones={tones.slice(3)} />

        <section>
          <h3>Listening</h3>
          <div className="ss-listen">
            <Ear input={input} size="small" />
            <div>
              <b>{input.status === "starting" ? "Opening input…" : listening ? (input.paused ? "Audio suspended" : "Guitar listening") : "Input off"}</b>
              <span>{input.error ?? (input.paused ? "Click the circle to resume audio. The session waits here." : listening ? "Play a note. The circle names what it hears." : "Connect your guitar, then click the circle to enable listening.")}</span>
            </div>
          </div>
          {input.devices.length > 0 ? (
            <label className="ss-select">
              <span>Guitar input</span>
              <select value={input.deviceId ?? ""} onChange={(e) => input.setDeviceId(e.target.value)} aria-label="audio input">
                {input.deviceId && !input.devices.some((d) => d.id === input.deviceId) ? <option value={input.deviceId}>Default input</option> : null}
                {input.devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className="ss-actions">
            <button type="button" onClick={onCalibrate} title="Play each open string once: tuning, string detection and timing for this input">
              Calibrate guitar
            </button>
          </div>
          <RemoteMicControl input={input} variant="drawer" />
          {outputs.supported ? (
            <label className="ss-select">
              <span>Sound output</span>
              <select value={outputs.id} onChange={(e) => void outputs.choose(e.target.value)} aria-label="audio output">
                {outputs.devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p className="ss-note">The app's sound follows the system's output: this browser can't send it elsewhere (Chrome and Edge can).</p>
          )}
          <VolumePanel compact />
          <div className="ss-row">
            <span title="Require silence before shell guitar navigation (D♯5) can arm">Nav after silence</span>
            <span className="ss-stepper">
              <button
                type="button"
                onClick={() => navSilence.set(navSilence.seconds - 1)}
                disabled={navSilence.seconds <= MIN_NAV_SILENCE_S}
                aria-label="less silence before guitar navigation"
              >
                −
              </button>
              <b>{navSilence.seconds === 0 ? "off" : `${navSilence.seconds}s`}</b>
              <button
                type="button"
                onClick={() => navSilence.set(navSilence.seconds + 1)}
                disabled={navSilence.seconds >= MAX_NAV_SILENCE_S}
                aria-label="more silence before guitar navigation"
              >
                +
              </button>
            </span>
          </div>
        </section>

        {live ? (
          <section>
            <h3>This exercise</h3>
            <div className="ss-row">
              <span>Tempo</span>
              <span className="ss-stepper">
                <button type="button" onClick={() => s.tempo(-4)} aria-label="slower">
                  −
                </button>
                <b>{s.bpm}</b>
                <button type="button" onClick={() => s.tempo(4)} aria-label="faster">
                  +
                </button>
              </span>
            </div>
            <div className="ss-actions">
              <button type="button" disabled={s.pos === 0} onClick={() => (s.prev?.(), onClose())}>
                Previous exercise
              </button>
              <button type="button" onClick={() => (s.again(), onClose())}>
                Start it again
              </button>
              <button type="button" onClick={() => (s.skip(), onClose())}>
                {s.phase === "time" || s.phase === "result" ? "Skip it" : "Next step"}
              </button>
              {!s.spot && s.card && !s.card.once ? (
                <button type="button" onClick={() => (s.accept?.(), onClose())} title="Mark accepted and exclude from future sessions">
                  Accept &amp; exclude
                </button>
              ) : null}
              <button type="button" onClick={() => (s.finish(), onClose())}>
                Stop now
              </button>
            </div>
          </section>
        ) : null}

        <section>
          <h3>Session</h3>
          <div className="ss-acc-control">
            <div className="ss-row">
              <span title="Accuracy floor that governs tempo climbs, hold confirmation, and easing back">Target accuracy</span>
              <span className="ss-acc-readout">
                <b>{Math.round(targetAcc * 100)}%</b>
                <em>{accMode}</em>
              </span>
            </div>
            <input
              type="range"
              className="ss-acc-slider"
              aria-label="Target accuracy"
              min={Math.round(MIN_TARGET_ACCURACY * 100)}
              max={Math.round(MAX_TARGET_ACCURACY * 100)}
              step={1}
              value={Math.round(targetAcc * 100)}
              onChange={(e) => updateSettings({ targetAccuracy: Number(e.target.value) / 100 })}
            />
            <div className="ss-acc-presets" role="group" aria-label="Target accuracy presets">
              {[
                { v: 0.82, label: "82% stretch" },
                { v: 0.9, label: "90% balanced" },
                { v: 0.95, label: "95% precision" },
              ].map((p) => (
                <button key={p.v} type="button" className={Math.abs(targetAcc - p.v) < 0.005 ? "is-on" : ""} onClick={() => updateSettings({ targetAccuracy: p.v })}>
                  {p.label}
                </button>
              ))}
            </div>
          </div>
          <Seg label="New exercises a day" value={settings.newPerSession} options={[2, 3, 4, 6].map((n) => ({ value: n, label: String(n) }))} onChange={(n) => updateSettings({ newPerSession: n })} />
          <Seg
            label="Position"
            value={windowP}
            options={[{ value: null as number | null, label: "auto" }, ...[1, 2, 3, 4, 5, 6].map((p) => ({ value: p as number | null, label: String(p), title: `frets ${p}–${p + 3}` }))]}
            onChange={onWindow}
          />
          <Seg
            label="Note labels"
            value={labels}
            options={[
              { value: "names" as LabelMode, label: "names" },
              { value: "degrees" as LabelMode, label: "degrees" },
            ]}
            onChange={onLabels}
          />
          <Seg
            label="Score labels"
            value={scoreLabels}
            options={SCORE_LABEL_MODES.map((value) => ({
              value,
              label: value,
              title:
                value === "degrees"
                  ? "Chord tones when chords exist, scale degrees from the key tonic when no chords"
                  : value === "intervals"
                    ? "Directed melodic intervals between consecutive notes (↑m3, ↓M2, P4…)"
                    : value === "names"
                      ? "Printed note names under the staff"
                      : "Hide note annotations under the staff",
            }))}
            onChange={onScoreLabels}
          />
          <Seg
            label="Score size"
            value={scoreZoom.level}
            options={ZOOM_NAMES.map((label, value) => ({ value, label }))}
            onChange={scoreZoom.set}
          />
          <Seg
            label="Loop wrap"
            value={s.loopMode}
            options={[
              { value: "adaptive" as LoopMode, label: "adaptive", title: "Continuous circle on short phrases; live-band turnaround on longer sections while learning" },
              { value: "turnaround" as LoopMode, label: "turnaround", title: "Always play a live-band turnaround bar between passes" },
              { value: "continuous" as LoopMode, label: "continuous", title: "Loop continuously with no turnaround bar" },
            ]}
            onChange={s.setLoopMode}
          />
          <Switch on={Boolean(settings.shuffle)} onChange={(v) => updateSettings({ shuffle: v })}>
            Shuffle the session
          </Switch>
          {mix !== null && !live ? (
            <Switch on={mix} onChange={onMix}>
              Mix in my other tunes
            </Switch>
          ) : null}
          <Switch on={s.click} onChange={(v) => s.setClick(v)} tone={tones[0]} lit={tapped === 2}>
            Click with the band
          </Switch>
          <Switch on={Boolean(settings.gapClick)} onChange={(v) => updateSettings({ gapClick: v })}>
            Band dropouts on scales
          </Switch>
          <Switch on={settings.guide} onChange={(v) => updateSettings({ guide: v })} tone={tones[1]} lit={tapped === 3}>
            Always play the melody under me
          </Switch>
          <Switch on={settings.voice} onChange={(v) => updateSettings({ voice: v })} tone={tones[2]} lit={tapped === 4}>
            Say each exercise's name
          </Switch>
          <Switch on={full} onChange={onFull}>
            Full screen
          </Switch>
          <Seg label="Room" value={room.mode} options={ROOM_MODES.map((mode): { value: RoomMode; label: string; title?: string } => ({ value: mode, label: ROOM_LABEL[mode], title: mode === room.mode ? room.value : undefined }))} onChange={room.set} />
          <Switch on={flowing.on} onChange={flowing.set}>
            Flowing water
          </Switch>
        </section>

        <section>
          <h3>{s.running ? "This session" : "Today"}</h3>
          <ol className="ss-plan">
            {list.map((id, i) => {
              const c = byId.get(id);
              const st = store.cards[id];
              return (
                <li key={i} className={`fam-${c?.family ?? "melody"} ${live && i === s.pos ? "is-now" : ""} ${live && i < s.pos ? "is-done" : ""}`}>
                  <i />
                  <span>{c?.title ?? id}</span>
                  <em>{st ? `box ${st.box}` : "new"}</em>
                </li>
              );
            })}
          </ol>
        </section>

        <section>
          <h3>Card box</h3>
          <div className="ss-boxes" role="img" aria-label="exercises per box">
            <div className="ss-box is-new">
              <i style={{ height: `${(counts.fresh / max) * 100}%` }} />
              <b>{counts.fresh}</b>
              <span>new</span>
            </div>
            {counts.boxes.map((n, i) => (
              <div key={i} className="ss-box">
                <i style={{ height: `${(n / max) * 100}%` }} />
                <b>{n}</b>
                <span>{i + 1}</span>
              </div>
            ))}
          </div>
          <p className="ss-note">Clean: climbs tempo and moves up a box (graduating to 7–21 day spacing near goal tempo). Missed: steps back gently.</p>
        </section>

        {Object.entries(store.cards).some(([id, st]) => isExcluded(st) && byId.has(id)) ? (
          <section>
            <h3>Accepted &amp; excluded</h3>
            <ul className="ss-excluded-list">
              {Object.entries(store.cards)
                .filter(([id, st]) => isExcluded(st) && byId.has(id))
                .map(([id]) => (
                  <li key={id}>
                    <span>{byId.get(id)?.title ?? id}</span>
                    <button type="button" onClick={() => s.restoreExcluded?.(id)}>
                      Restore
                    </button>
                  </li>
                ))}
            </ul>
          </section>
        ) : null}

        <section>
          <h3>The tune</h3>
          <ul className="ss-map">
            {deck.harmony.centres.map((c) => (
              <li key={c.key.id}>
                <b>{c.key.name}</b>
                <span>
                  {c.scales
                    .filter((x) => x.scale.root === c.key.tonic)
                    .map((x) => x.scale.name)
                    .join(" · ")}
                </span>
              </li>
            ))}
            {deck.harmony.cadences.map((c) => (
              <li key={c.id}>
                <b>{c.label}</b>
                <span>{c.chords.map((x) => pretty(x.symbol)).join(" → ")}</span>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h3>Keys and pedal</h3>
          <p className="ss-keys">
            <kbd>Space</kbd> pause <kbd>→</kbd> skip <kbd>←</kbd> again <kbd>H</kbd> hear it <kbd>B</kbd> this bar alone <kbd>P</kbd> previous <kbd>N</kbd> next <kbd>−</kbd> <kbd>+</kbd> tempo <kbd>C</kbd> click <kbd>G</kbd> melody <kbd>L</kbd> labels <kbd>F</kbd> free play <kbd>S</kbd> settings <kbd>Esc</kbd> leave
          </p>
        </section>
      </aside>
    </>
  );
}
