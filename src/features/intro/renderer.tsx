/**
 * THE INTRO on the board: a dark cover at once, and everything else of it in a
 * file of its own that is only read when it plays, so a normal start carries
 * none of it.
 */

import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { displayArchetype } from '@core/archetypes'
import type { AppSnapshot, HarnesApi } from '@shared/ipc'
import { asksNow, leaveTo } from '../../renderer/keyboard'
import type { FeatureUi, RendererFeature } from '../../renderer/feature'
import { INTRO_KEY, type IntroView } from './core'
import type { IntroApi } from './ipc'

function Intro({ snap, replay }: { snap: AppSnapshot; replay: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  const now = useRef(snap)
  now.current = snap
  useEffect(() => {
    const api = window.harnes as unknown as HarnesApi & IntroApi
    let stop: (() => void) | null = null
    let gone = false
    void import('./ui').then(({ playIntro }) => {
      if (gone || !root.current) return
      stop = playIntro({
        root: root.current,
        api,
        replay,
        board: document.getElementById('root')!,
        settings: () => now.current.settings,
        member: () => {
          const { sessions, stage, settings } = now.current
          const s = sessions.find((p) => p.id === stage.active)
          return s ? displayArchetype(s, { mode: settings.classMode, roster: settings.roster, families: settings.familyRoster }) : null
        },
        asks: () => now.current.stage.active !== null && asksNow(now.current.stage.active),
        panes: () => now.current.sessions.length + now.current.terminals.length,
        letGo: () => {
          const id = now.current.stage.active
          if (id === null || !root.current) return false
          leaveTo(id)
          // No dialog any more either, or the board would still count it as one that is open.
          root.current.removeAttribute('role')
          root.current.removeAttribute('aria-modal')
          root.current.dataset['leaving'] = ''
          return true
        },
        reached: () => void api.introReached(),
        ended: () => void api.introEnd(),
      })
      // It cannot be shown: harNES must not stay behind a dark cover.
    }).catch(() => void api.introEnd())
    return () => {
      gone = true
      stop?.()
    }
  }, [replay])
  // Dark from the first frame, before its own styles are read. Beside the board, not in it: at its end the board is shown small.
  return createPortal(<div ref={root} className="intro" role="dialog" aria-modal="true" aria-label="Welcome to harNES" tabIndex={-1} style={{ position: 'fixed', inset: 0, zIndex: 400, background: '#101010' }} />, document.body)
}

function useFeature({ snap }: { snap: AppSnapshot }): FeatureUi {
  const view = snap.features[INTRO_KEY] as IntroView | undefined
  if (!view?.play) return {}
  return {
    overlay: <Intro key={view.n} snap={snap} replay={view.play === 'replay'} />,
    // Main has to hear it, or it would go on playing.
    overlayStopped: () => void (window.harnes as unknown as IntroApi).introEnd(),
  }
}

export const introRenderer: RendererFeature = { key: INTRO_KEY, label: 'THE INTRO', useFeature }
