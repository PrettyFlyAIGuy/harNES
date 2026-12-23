/**
 * What features save in layout.json, under `features.<key>`.
 *
 * A BUILD THAT DOES NOT KNOW A FEATURE KEEPS ITS DATA. Removing a feature, or
 * opening a board in a build without it, must not cost anyone what they saved:
 * one launch of a build with Summons deleted once rewrote the file without four
 * saved duos. So an unknown key passes through every read, save and prune
 * unchanged, and only a feature that is installed may clean its own.
 */

export type FeatureData = Record<string, unknown>

export interface LayoutSlice {
  key: string
  /** Make hand-edited or stale data safe. `paneIds` are the panes on the board. */
  clean(raw: unknown, paneIds: ReadonlySet<string>): unknown
}

/**
 * Top-level keys from before `features` existed, and where each one went. A
 * file format migration, so it is the host's and it runs with or without the
 * feature: a board must come through intact on a build that lacks it.
 */
const LEGACY_KEYS: Record<string, string> = { parties: 'summons' }

/** The feature data in a parsed layout file, in any state a person left it. */
export function readFeatureData(file: Record<string, unknown>): FeatureData {
  const raw = file['features']
  const out: FeatureData = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {}
  for (const [old, key] of Object.entries(LEGACY_KEYS)) {
    if (!(key in out) && file[old] !== undefined) out[key] = file[old]
  }
  return out
}

/** Clean what installed features own, and leave everything else exactly as it is. */
export function cleanFeatureData(
  data: FeatureData,
  slices: readonly LayoutSlice[],
  paneIds: ReadonlySet<string>,
): FeatureData {
  const out = { ...data }
  for (const slice of slices) {
    if (slice.key in out) out[slice.key] = slice.clean(out[slice.key], paneIds)
  }
  return out
}

/** What goes to disk: everything that was loaded, updated by what is running. */
export function mergeFeatureData(saved: FeatureData, live: FeatureData): FeatureData {
  return { ...saved, ...live }
}
