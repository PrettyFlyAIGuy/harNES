/**
 * THE WINDOW'S FEATURES, one line each.
 */

import type { RendererFeature } from '../renderer/feature'
import { chatsRenderer } from './chats/renderer'
import { collectionsRenderer } from './collections/renderer'
import { hiredRenderer } from './hired/renderer'
import { filesRenderer } from './load/files-renderer'
import { introRenderer } from './intro/renderer'
import { loadRenderer } from './load/renderer'
import { shellsRenderer } from './shells/renderer'
import { soundRenderer } from './sound/renderer'
import { summonsRenderer } from './summons/renderer'
import { topicRenderer } from './topic/renderer'
import { warmRenderer } from './warm/renderer'

export const RENDERER_FEATURES: readonly RendererFeature[] = [
  summonsRenderer,
  chatsRenderer,
  collectionsRenderer,
  loadRenderer,
  filesRenderer,
  topicRenderer,
  hiredRenderer,
  shellsRenderer,
  warmRenderer,
  soundRenderer,
  introRenderer,
]
