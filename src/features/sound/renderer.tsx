/**
 * Sound, in the window: play each cue main hands over, once, and give the
 * SOUND tab its TEST buttons. Main has already applied every rule (core.ts);
 * the window only plays, at the volume set.
 */

import { useEffect, useRef } from 'react'
import type { FeatureUi, RendererFeature } from '../../renderer/feature'
import { CUES, SOUND_KEY, cueKey, newCues, soundConfig, type SoundView } from './core'
import { playCue } from './player'

export const soundRenderer: RendererFeature = {
  key: SOUND_KEY,
  label: 'SOUNDS',
  useFeature({ snap }): FeatureUi {
    const view = (snap.features[SOUND_KEY] ?? null) as SoundView | null
    const volume = soundConfig(snap.settings).volume
    const seen = useRef<number | null>(null)
    useEffect(() => {
      const next = newCues(view, seen.current)
      seen.current = next.seen
      // One burst is one sound already (main's rule); a late snapshot carrying
      // two is played as its newest.
      const cue = next.play[next.play.length - 1]
      if (cue) playCue(cue, volume)
    }, [view, volume])
    return {
      configAction: (key) => {
        const cue = CUES.find((c) => cueKey(c) === key)
        return cue ? { label: 'PLAY', run: () => playCue(cue, volume) } : null
      },
    }
  },
}
