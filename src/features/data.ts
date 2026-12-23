/**
 * WHAT FEATURES KEEP, read by both processes, so nothing here may reach Electron,
 * React or the host. Settings the window shows and main stores, and saved board data.
 */

import type { QuestRecord } from '@core/quests'
import { questSettings } from '@core/questWords'
import type { SettingContribution } from '@core/settings'
import type { LayoutSlice } from '@core/slices'
import { collectionsSlice } from './collections/core'
import { HIRED_KEY, legacyHiredRecords } from './hired/core'
import { SHELLS_KEY, legacyShellRecords } from './shells/core'
import { soundSettings } from './sound/core'
import { summonSettings, summonsSlice } from './summons/core'
import { topicSettings } from './topic/core'
import { warmSettings } from './warm/core'

export const FEATURE_SETTINGS: readonly SettingContribution[] = [
  ...summonSettings,
  ...topicSettings,
  ...warmSettings,
  ...soundSettings,
  // The host's own, here because every feature's row is placed from this list.
  ...questSettings,
]

export const FEATURE_SLICES: readonly LayoutSlice[] = [
  summonsSlice,
  collectionsSlice,
]

/**
 * WHAT EARLIER VERSIONS KEPT AS BARE LISTS (swept ids, seen ids), as quest
 * records: read once, when the quest database is new (main/questDb/legacy).
 */
export const FEATURE_SAVED_QUESTS: Readonly<Record<string, (saved: unknown) => QuestRecord[]>> = {
  [SHELLS_KEY]: legacyShellRecords,
  [HIRED_KEY]: legacyHiredRecords,
}

/** Which feature's saved data holds which kind of quest. */
export const FEATURE_QUEST_KIND: Readonly<Record<string, QuestRecord['kind']>> = {
  [SHELLS_KEY]: 'shell',
  [HIRED_KEY]: 'hired',
}
