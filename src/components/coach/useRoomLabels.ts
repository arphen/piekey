// What is written on the fretboard and in the score, remembered between visits.

import { useCallback, useState } from "react";
import type { LabelMode } from "../Fretboard";
import { readScoreLabels, saveScoreLabels, SCORE_LABEL_MODES, type ScoreLabelMode } from "./shared";

const FRET_LABELS_KEY = "guitar-fret-labels";

function readFretLabels(): LabelMode {
  try {
    return localStorage.getItem(FRET_LABELS_KEY) === "degrees" ? "degrees" : "names";
  } catch {
    return "names";
  }
}

export function useRoomLabels() {
  const [labels, setLabelsState] = useState(readFretLabels);
  const [scoreLabels, setScoreLabelsState] = useState<ScoreLabelMode>(readScoreLabels);
  const setLabels = useCallback((mode: LabelMode) => {
    try { localStorage.setItem(FRET_LABELS_KEY, mode); } catch { /* storage unavailable */ }
    setLabelsState(mode);
  }, []);
  const setScoreLabels = useCallback((mode: ScoreLabelMode) => {
    saveScoreLabels(mode);
    setScoreLabelsState(mode);
  }, []);
  return {
    labels,
    setLabels,
    toggleLabels: () => setLabels(labels === "names" ? "degrees" : "names"),
    scoreLabels,
    setScoreLabels,
    cycleScoreLabels: () => setScoreLabels(SCORE_LABEL_MODES[(SCORE_LABEL_MODES.indexOf(scoreLabels) + 1) % SCORE_LABEL_MODES.length]),
  };
}
