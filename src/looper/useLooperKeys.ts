// The looper from the keyboard.

import { type Dispatch, type SetStateAction, useRef, useEffect } from "react";
import { type FxRigTab } from "./EffectsPanel";
import { type LooperApi } from "./looperApi";
import { isTextEntryTarget, isSpaceKey, claimSpace } from "../components/keyboard";
import { PEDALBOARD_PRESETS } from "./pedalboard";
import { VOCAL_BOARD_PRESETS } from "./vocalboard";

export function useLooperKeys({ pad, syncOpen, pedalsOpen, libraryOpen, rigTab, onClose, looper, setPad, setLibraryOpen, setSyncOpen }: {
  pad: 0 | null;
  syncOpen: boolean;
  pedalsOpen: boolean;
  libraryOpen: boolean;
  rigTab: FxRigTab;
  onClose: () => void;
  looper: LooperApi;
  setPad: Dispatch<SetStateAction<0 | null>>;
  setLibraryOpen: Dispatch<SetStateAction<boolean>>;
  setSyncOpen: Dispatch<SetStateAction<boolean>>;
}) {
  const keyState = useRef({ pad, syncOpen, pedalsOpen, libraryOpen, rigTab, onClose, looper });
  keyState.current = { pad, syncOpen, pedalsOpen, libraryOpen, rigTab, onClose, looper };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      // A slider keeps focus after a drag; it must not swallow the shortcuts the way a text field does.
      const inField = target?.tagName === "SELECT" || isTextEntryTarget(target);
      if (event.key === "Escape") {
        event.stopPropagation();
        event.preventDefault();
        if (keyState.current.pad !== null) setPad(null);
        else if (keyState.current.libraryOpen) setLibraryOpen(false);
        else if (keyState.current.syncOpen) setSyncOpen(false);
        else if (keyState.current.looper.phase === "calibrating") keyState.current.looper.cancelCalibration();
        else keyState.current.onClose();
        return;
      }
      if (keyState.current.pad !== null) return;
      if (isSpaceKey(event)) {
        if (claimSpace(event)) keyState.current.looper.pedalPress();
        return;
      }
      if (inField || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "s" || event.key === "S") {
        event.preventDefault();
        keyState.current.looper.togglePlayStop();
      } else if (event.key === "d" || event.key === "D") {
        event.preventDefault();
        keyState.current.looper.toggleDrums();
      } else if (event.key === "n" || event.key === "N") {
        event.preventDefault();
        keyState.current.looper.startNewPart();
      } else if (event.key === "x" || event.key === "X") {
        const recorded = keyState.current.looper.parts.filter((pt) => pt.hasAudio).length;
        if (recorded >= 2) {
          event.preventDefault();
          keyState.current.looper.setPartPlayMode(keyState.current.looper.partPlayMode === "chain" ? "loop-part" : "chain");
        }
      } else if (event.key === "o" || event.key === "O") {
        event.preventDefault();
        keyState.current.looper.endTakeAtBar();
      } else if (event.key === "u" || event.key === "U") {
        event.preventDefault();
        keyState.current.looper.undoLayer();
      } else if (event.key === "r" || event.key === "R") {
        event.preventDefault();
        keyState.current.looper.restoreRemoved();
      } else if (event.key === "l" || event.key === "L") {
        event.preventDefault();
        setLibraryOpen((v) => !v);
      } else if (event.key === "a" || event.key === "A" || event.key === "b" || event.key === "B" || event.key === "c" || event.key === "C") {
        const letter = event.key.toUpperCase();
        const match = keyState.current.looper.parts.find((pt) => pt.label === letter);
        if (match) {
          event.preventDefault();
          keyState.current.looper.selectPart(match.id);
        }
      } else if (event.shiftKey && /^Digit[1-8]$/.test(event.code)) {
        // Shift+number: straight to that preset of the rig on show, whatever the keyboard layout types there
        const { looper: l, rigTab: rig, pedalsOpen: shown } = keyState.current;
        if (!shown) return; // with the rack folded away nothing would show that the sound just changed
        const preset = (rig === "guitar" ? PEDALBOARD_PRESETS : VOCAL_BOARD_PRESETS)[Number(event.code.slice(5)) - 1];
        if (preset) {
          event.preventDefault();
          if (rig === "guitar") l.applyPedalPreset(preset.id);
          else l.applyVocalPreset(preset.id);
        }
      } else if (event.key >= "1" && event.key <= "6") {
        const idx = Number(event.key) - 1;
        const layer = keyState.current.looper.layers[idx];
        if (layer) {
          event.preventDefault();
          keyState.current.looper.updateLayer(layer.id, { muted: !layer.muted });
        }
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [setLibraryOpen, setPad, setSyncOpen]);
}
