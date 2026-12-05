import { useState } from "react";
import type { InputApi } from "../listen/useInput";
import { EarView } from "./EarView";
import { FocusView } from "./FocusView";
import { PracticeWindowBoundary } from "../platform/PracticeWindowBoundary";

/**
 * Ear mode: echo cards (hear a phrase, play it back) from the current tune, with the off-guitar
 * interval & chord ear quiz one tap behind.
 */
export function EarHub({ input, onOpenTunes }: { input: InputApi; onOpenTunes?: () => void }) {
  const [quiz, setQuiz] = useState(false);
  if (!quiz) return <FocusView focus="ear" input={input} onOpenTunes={onOpenTunes} extra={{ label: "Ear quiz", onOpen: () => setQuiz(true) }} />;
  return (
    <PracticeWindowBoundary onExit={() => setQuiz(false)}>
      <div className="ear-hub-room">
        <button type="button" className="ear-back-pill" onClick={() => setQuiz(false)}>
          ← Echoes
        </button>
        <EarView input={input} />
      </div>
    </PracticeWindowBoundary>
  );
}
