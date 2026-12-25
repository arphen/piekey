// What the room can ask of a session.

import * as course from "./course";
import * as phases from "./phases";
import * as progress from "./progress";
import * as results from "./results";
import * as spots from "./spots";

export const ACTIONS = {
  start: course.start,
  begin: course.begin,
  resume: course.resume,
  resumeFrom: course.resumeFrom,
  snapshot: course.snapshot,
  finish: course.finish,
  finishAfterPass: course.finishAfterPass,
  continueWithoutScoring: course.continueWithoutScoring,
  keepGoing: course.keepGoing,
  exit: course.exit,
  skip: course.skip,
  prev: course.prev,
  next: course.next,
  swap: course.swap,
  act: phases.act,
  stayOn: phases.stayOn,
  togglePause: phases.togglePause,
  go: phases.go,
  again: phases.again,
  tempo: phases.tempo,
  updateSettings: progress.updateSettings,
  setMeta: progress.setMeta,
  setLoopMode: progress.setLoopMode,
  restoreExcluded: progress.restoreExcluded,
  accept: results.accept,
  acceptSpot: spots.acceptSpot,
  dismissSpot: spots.dismissSpot,
  spotAt: spots.spotAt,
  hear: phases.askHear,
};
