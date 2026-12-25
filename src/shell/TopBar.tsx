import { forwardRef, useEffect, useRef, useState, type ReactNode } from "react";
import { Glyph, type UtilityGlyphName } from "../components/Glyph";
import type { GlyphName } from "../overview/modes";
import { TABS, type ShellTool, type Tab } from "./route";

const TOOLS: { id: ShellTool; label: string; glyph: UtilityGlyphName; hint: string }[] = [
  { id: "sing", label: "Sing", glyph: "mic", hint: "Hit the notes with your voice" },
  { id: "looper", label: "Looper", glyph: "loop", hint: "Play over yourself" },
  { id: "studio", label: "Record", glyph: "record", hint: "Takes and overdubs to keep" },
  { id: "tuner", label: "Tuner", glyph: "tools", hint: "Every string, one at a time" },
  { id: "metronome", label: "Metronome", glyph: "clock", hint: "The beat and its divisions" },
];

const Ink = () => <i className="tab-ink" aria-hidden="true" />;

function TabButton({ on, label, glyph, className = "", onClick, children, ...rest }: {
  on: boolean; label: string; glyph: GlyphName | UtilityGlyphName; className?: string; onClick(): void; children?: ReactNode; title?: string; "aria-label"?: string;
}) {
  return (
    <button type="button" className={`${className} ${on ? "is-on" : ""}`.trim()} aria-current={on ? "page" : undefined} onClick={onClick} {...rest}>
      <Glyph name={glyph} size={20} /><span>{label}</span>{on ? <Ink /> : null}{children}
    </button>
  );
}

/** The five instruments behind one tab, which carries the name of the one that is open. */
function ToolMenu({ open: current, onOpen }: { open: ShellTool | null; onOpen(tool: ShellTool): void }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const items = () => [...root.current!.querySelectorAll<HTMLButtonElement>(".tool-menu button")];
    const onKey = (event: KeyboardEvent) => {
      const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (event.key !== "Escape" && !step) return;
      event.preventDefault();
      event.stopImmediatePropagation(); // the room below has these keys too
      if (step) {
        const all = items();
        const at = all.indexOf(document.activeElement as HTMLButtonElement);
        all[at < 0 ? (step > 0 ? 0 : all.length - 1) : (at + step + all.length) % all.length].focus();
        return;
      }
      setOpen(false);
      trigger.current?.focus({ preventScroll: true });
    };
    const outside = (event: Event) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside);
    };
  }, [open]);
  const shown = TOOLS.find((tool) => tool.id === current);
  return (
    <div className="tab-menu" ref={root}>
      <button ref={trigger} type="button" className={`tab-tool ${shown ? "is-on" : ""}`} aria-current={shown ? "page" : undefined} aria-expanded={open} aria-controls="tool-menu" aria-label={shown ? `Tools, ${shown.label} open` : "Tools"} title="Sing, Looper, Record, Tuner, Metronome" onClick={() => setOpen((now) => !now)}>
        <Glyph name={shown?.glyph ?? "tools"} size={20} /><span>{shown?.label ?? "Tools"}</span><i className="tab-caret" aria-hidden="true" />{shown ? <Ink /> : null}
      </button>
      {open ? (
        <div className="tool-menu" id="tool-menu" role="group" aria-label="Tools">
          {TOOLS.map((tool) => (
            <button key={tool.id} type="button" className={tool.id === current ? "is-on" : ""} aria-current={tool.id === current ? "page" : undefined} onClick={() => { setOpen(false); onOpen(tool.id); }}>
              <Glyph name={tool.glyph} size={18} /><strong>{tool.label}</strong><small>{tool.hint}</small>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export interface TopBarProps {
  /** The tab shown, or null with an instrument open over it. */
  tab: Tab | null;
  practice: "off" | "open" | "waiting";
  free: boolean;
  tool: ShellTool | null;
  canGoBack: boolean;
  onBack(): void;
  onTab(tab: Tab): void;
  onPractice(): void;
  onFree(): void;
  onTool(tool: ShellTool): void;
  children: ReactNode; // volume, settings, devices
}

export const TopBar = forwardRef<HTMLElement, TopBarProps>(function TopBar({ tab, practice, free, tool, canGoBack, onBack, onTab, onPractice, onFree, onTool, children }, ref) {
  const waiting = practice === "waiting";
  return (
    <header className="topbar" ref={ref}>
      <div className="shell-start">
        <button type="button" className="shell-back" onClick={onBack} disabled={!canGoBack} aria-label="Back" title="Back">
          <Glyph name="arrow" size={20} /><span>Back</span>
        </button>
        <div className="brand">
          <span className="brand-mark" aria-hidden="true"><Glyph name="melody" size={20} /></span>
          <h1>Piekey</h1>
        </div>
      </div>
      <nav className="tabs" aria-label="views">
        {TABS.map((t) => <TabButton key={t.id} on={tab === t.id} label={t.label} glyph={t.glyph} aria-label={t.label} onClick={() => onTab(t.id)} />)}
        <span className="tabs-rule" aria-hidden="true" />
        <TabButton on={practice === "open"} label="Practice" glyph="play" className={`tab-play ${waiting ? "is-live" : ""}`} title={waiting ? "Back to the session" : "Practice"} aria-label={waiting ? "Practice, session waiting" : "Practice"} onClick={onPractice}>
          {waiting ? <b className="tab-live" aria-hidden="true" /> : null}
        </TabButton>
        <span className="tabs-rule" aria-hidden="true" />
        <TabButton on={free} label="Free play" glyph="free" className="tab-tool" aria-label="Free play" title="Free play" onClick={onFree} />
        <ToolMenu open={tool} onOpen={onTool} />
      </nav>
      <div className="shell-end">{children}</div>
    </header>
  );
});
