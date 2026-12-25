// The guitar as a remote control: the menu note, single held notes, and double taps. None of them may be a
// note the exercise itself uses at that moment.

import { useEffect, useRef, useState } from "react";
import type { InputApi } from "../../listen/useInput";
import { mod } from "../../musicTheory";
import { SUMMON_NOTE } from "../../song/notekeys";
import type { SessionApi } from "../../song/useSession";
import { drawerToneKeys, toneKeysFor, useNoteKeys, useSummon, useToneKeys } from "../GuitarPad";
import { pitchClassesOf } from "./shared";
import type { RoomPanels } from "./useRoomPanels";
import type { Shapes } from "./useShapes";

const RESULT_GUARD_MS = 1500; // a trailing note never advances past the result by mistake
const RESULT_HOLD_MS = 800;

/** The menu note is part of what is being played right now. */
function menuNoteInMusic({ card, active }: SessionApi): boolean {
  if (!card || active < 0) return false;
  const menuPc = mod(SUMMON_NOTE);
  return [active, active - 1].some((i) => {
    const target = card.tl.targets[i];
    if (!target) return false;
    if (target.chord) return [...target.chord.voicing, ...target.chord.required].some((m) => mod(m) === menuPc);
    if (target.any) return target.any.some((pc) => mod(pc) === menuPc);
    return card.exact ? target.midi === SUMMON_NOTE : mod(target.midi) === menuPc;
  });
}

function useResultArmed({ phase, outcome }: SessionApi): boolean {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    setArmed(false);
    if (phase !== "result") return;
    const id = window.setTimeout(() => setArmed(true), RESULT_GUARD_MS);
    return () => window.clearTimeout(id);
  }, [phase, outcome]);
  return armed;
}

interface GuitarKeysOptions {
  input: InputApi;
  session: SessionApi;
  panels: RoomPanels;
  shapes: Shapes;
  inExercise: boolean;
}

export function useGuitarKeys({ input, session, panels, shapes, inExercise }: GuitarKeysOptions) {
  const { card, keys, phase } = session;
  const uncovered = inExercise && !panels.covered;
  const blocked = useRef(false);
  blocked.current = menuNoteInMusic(session);
  const ring = useSummon(input, uncovered, panels.openPad, blocked);

  // A whole-tune run and improvisation reserve every played note for the music.
  const reserved = Boolean(card?.run || card?.step?.kind === "tune" || card?.kind === "improv");
  const onResult = phase === "result";
  const resultArmed = useResultArmed(session);
  const held = useNoteKeys(
    input,
    uncovered && !session.paused && !reserved && (!onResult || resultArmed),
    onResult
      ? [null, null, null, keys.next, null, null, null]
      : [keys.hear, keys.pace, keys.time, keys.next, shapes.keepKey, keys.prev ?? null, session.actKind ? keys.act ?? null : null],
    (key) => {
      if (key === 0) session.hear();
      else if (key === 1) session.go("pace");
      else if (key === 2) session.go("time");
      else if (key === 4) shapes.keep();
      else if (key === 5) session.prev?.();
      else if (key === 6) session.act();
      else session.next(); // Next stays dedicated and unconditional: leaving is always one note away
    },
    false,
    onResult ? RESULT_HOLD_MS : undefined,
  );

  // tone keys: the gear and the listening circle answer to a double tap of a note this card doesn't play
  const keyPcs = Object.values(keys).filter((m): m is number => m !== null).map((m) => mod(m));
  const usedPcs = card ? [...pitchClassesOf(card), ...keyPcs] : [];
  const roomTones = toneKeysFor(usedPcs, 2);
  // the drawer's switches: click, melody under me, spoken names. Full screen is left out because
  // browsers only grant it from a real click or key press, never from a note coming in.
  const switchTones = drawerToneKeys(usedPcs, 6, roomTones);
  // between exercises single notes are the keys, so double taps only work the open drawer there;
  // whole tunes and improvisation reserve every note for the music, and the pad has its own notes
  const { menu, pad, calib, free, choosingTune, tool } = panels;
  const tonesLive = !calib && !free && !choosingTune && !tool && pad === null && ((inExercise && !reserved) || menu);
  const tapped = useToneKeys(input, tonesLive, [...roomTones, ...switchTones], (key) => {
    if (key === 0) (menu ? panels.closeMenu : panels.openMenu)();
    else if (!menu) {
      if (key === 1) panels.openCalib();
    } else if (key === 2) session.setClick((c) => !c);
    else if (key === 3) session.updateSettings({ guide: !session.settings.guide });
    else if (key === 4) session.updateSettings({ voice: !session.settings.voice });
  });

  return {
    ring,
    held,
    tapped,
    switchTones,
    gearTone: tonesLive ? roomTones[0] : null,
    earTone: tonesLive && !menu ? roomTones[1] : null,
  };
}
