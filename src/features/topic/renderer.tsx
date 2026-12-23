/**
 * The focus line, drawn where the agent's own title would be: a card's bottom
 * row and the stage header. See core.ts.
 */

import type { FeatureUi, RendererFeature } from '../../renderer/feature'
import { TOPIC_KEY, type TopicView } from './core'

export const topicRenderer: RendererFeature = {
  key: TOPIC_KEY,
  label: 'AI PANE LABELS',
  useFeature({ snap }): FeatureUi {
    const view = (snap.features[TOPIC_KEY] ?? null) as TopicView | null
    if (!view) return {}
    return { paneTopic: (id) => view[id] ?? null }
  },
}
