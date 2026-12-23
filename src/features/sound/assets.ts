/**
 * The cue files, one per cue: assets/<cue>.ogg, carried into the renderer bundle
 * as base64 by files.generated.ts (about 46 KB), so the packaged app holds them
 * with no file paths to resolve. To replace one, run assets/encode.sh on the new
 * .wav with the cue's name: it overwrites assets/<cue>.ogg and regenerates that
 * file, and nothing here changes.
 */

import type { Cue } from './core'
import { CUE_OGG_BASE64 } from './files.generated'

export const CUE_FILES: Readonly<Record<Cue, string>> = Object.fromEntries(
  Object.entries(CUE_OGG_BASE64).map(([cue, b64]) => [cue, `data:audio/ogg;base64,${b64}`]),
) as Record<Cue, string>
