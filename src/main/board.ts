/**
 * WHAT THE BOARD IS SHOWING, kept apart from the panes on it. Small on purpose:
 * it holds only what several modules write. Everything else stays with its
 * owner, so this does not grow into a bag of all the app's state.
 */

import { EMPTY_STAGE, type StageState } from '@core/stage'

export interface Board {
  stage: StageState
}

export function createBoard(): Board {
  return { stage: EMPTY_STAGE }
}
