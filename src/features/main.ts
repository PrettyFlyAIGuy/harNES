/**
 * THE MAIN PROCESS'S FEATURES, one line each. Removing a feature means deleting its
 * folder and its lines here and in data.ts, renderer.ts and preload.ts.
 */

import type { MainFeature } from '../main/host'
import { chatsMain } from './chats/main'
import { collectionsMain } from './collections/main'
import { hiredMain } from './hired/main'
import { filesMain } from './load/files-main'
import { introMain } from './intro/main'
import { loadMain } from './load/main'
import { shellsMain } from './shells/main'
import { soundMain } from './sound/main'
import { summonsMain } from './summons/main'
import { topicMain } from './topic/main'
import { warmMain } from './warm/main'

export const MAIN_FEATURES: readonly MainFeature[] = [
  summonsMain,
  chatsMain,
  collectionsMain,
  loadMain,
  filesMain,
  topicMain,
  hiredMain,
  shellsMain,
  warmMain,
  soundMain,
  introMain,
]
