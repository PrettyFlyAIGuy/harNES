/**
 * The one sign of a kept cache on the board: a line in the card's tooltip,
 * while the pane has been pinged since its last real turn. Not a mark of its
 * own; the pings are in the pane's conversation for anyone who looks. See core.ts.
 */

import type { FeatureUi, RendererFeature } from '../../renderer/feature'
import { WARM_KEY, warmNote, type WarmView } from './core'

export const warmRenderer: RendererFeature = {
  key: WARM_KEY,
  label: 'KEEP CACHE WARM',
  useFeature({ snap }): FeatureUi {
    const view = (snap.features[WARM_KEY] ?? null) as WarmView | null
    if (!view) return {}
    return { cardNote: (id) => warmNote(view[id]) }
  },
}
