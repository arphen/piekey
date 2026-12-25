// The rail on the left: hearing yourself, and which effects are on show.

import { type RefObject } from "react";
import { type LooperApi } from "./looperApi";
import { type FxRigTab } from "./EffectsPanel";
import { countActivePedals } from "./pedalboard";
import { countActiveVocalModules } from "./vocalboard";
import { PanelIcon, Knob, Pips } from "./panel";

export function MonitorRail({ looper, quickMeterRef, pedalsOpen, rigTab, selectRigTab }: {
  looper: LooperApi;
  quickMeterRef: RefObject<HTMLSpanElement>;
  pedalsOpen: boolean;
  rigTab: FxRigTab;
  selectRigTab: (tab: FxRigTab) => void;
}) {
  const guitarFxCount = countActivePedals(looper.pedalboard);
  const vocalFxCount = countActiveVocalModules(looper.vocalboard);
  return (
    <aside className="lp-io-rail" data-pool="calm" aria-label="Quick headphone monitor">
      <button
        type="button"
        className={`lp-key lp-rail-btn ${looper.monitorMode !== "off" ? (looper.switchInputKind === "mic" ? "is-amber" : "is-on") : ""}`}
        aria-pressed={looper.monitorMode !== "off"}
        aria-label={looper.monitorMode === "off" ? "Enable Live Monitor" : "Turn Off Monitor"}
        title={looper.monitorMode === "off" ? "Hear yourself: off" : looper.monitorMode === "rec" ? "Hear yourself: while recording" : "Hear yourself: on"}
        onClick={() => looper.setMonitorMode(looper.monitorMode === "off" ? "live" : "off")}
      >
        <PanelIcon name="phones" size={19} />
        <span className={`lp-mon-dot is-${looper.monitorRuntimeState}`} aria-hidden="true" />
      </button>

      {looper.monitorMode !== "off" ? (
        <div className="lp-rail-vol-box">
          <Knob
            ariaLabel="Quick monitor volume"
            title="Headphone volume"
            min={0}
            max={150}
            value={Math.round(looper.monitorSettings.level * 100)}
            readout={`${Math.round(looper.monitorSettings.level * 100)}%`}
            onChange={(v) => looper.updateMonitor({ level: v / 100 })}
            onReset={() => looper.updateMonitor({ level: 0.92 })}
          />
          <span className="lp-quick-vu" aria-hidden="true"><span ref={quickMeterRef} className="lp-quick-vu-fill" /></span>
        </div>
      ) : null}

      <div className="lp-rail-divider" aria-hidden="true" />

      <button
        type="button"
        className={`lp-key lp-rail-btn ${pedalsOpen && rigTab === "guitar" ? "is-amber" : ""}`}
        aria-expanded={pedalsOpen && rigTab === "guitar"}
        aria-label="Guitar effects"
        title="Guitar effects"
        onClick={() => selectRigTab("guitar")}
      >
        <PanelIcon name="guitar" size={19} />
        <Pips count={guitarFxCount} max={8} />
      </button>

      <button
        type="button"
        className={`lp-key lp-rail-btn ${pedalsOpen && rigTab === "vocal" ? "is-jade" : ""}`}
        aria-expanded={pedalsOpen && rigTab === "vocal"}
        aria-label="Vocal effects"
        title="Vocal effects"
        onClick={() => selectRigTab("vocal")}
      >
        <PanelIcon name="mic" size={19} />
        <Pips count={vocalFxCount} max={8} />
      </button>
    </aside>
  );
}
