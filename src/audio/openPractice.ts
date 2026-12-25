import * as Tone from "tone";
import type { InputApi } from "../listen/useInput";
import { ensureAudio } from "./context";

/** Sound and input for a practice about to open. Call it inside the tap: browsers open sound only there. */
export function openPractice(input: InputApi) {
  ensureAudio();
  void Tone.start().catch(() => undefined);
  if (input.status === "idle" || input.status === "error") input.autoStart();
}
