/**
 * Sound, in main: hear the board's events, decide with core.ts, and hand the
 * window a numbered cue to play. Main decides because main knows what the window
 * cannot be trusted to: whether the board has settled, whether the window has
 * focus, and whether a banner is about to go up for the same event.
 *
 * HP changes are read on the reading pass, from what each pane last read;
 * status, spells and verdicts arrive on the host's events.
 */

import { steadyNow } from '@core/steadyClock'
import type { FeatureHandle, MainFeature, MainHost } from '../../main/host'
import { log } from '../../main/log'
import { tierForPct } from '@core/context'
import {
  SOUND_KEY, VIEW_KEEP, decide, freshMemory, hpFell, quietNow, soundConfig, statusCue,
  type Cue, type SoundView,
} from './core'

export interface SoundDeps {
  now(): number
  hour(): number
}

const realDeps: SoundDeps = { now: steadyNow, hour: () => new Date().getHours() }

/** A banner and a cue for one pane this close together are one event. */
const SAME_EVENT_MS = 2_000

export function startSound(host: MainHost, deps: SoundDeps = realDeps): FeatureHandle {
  const memory = freshMemory()
  const view: SoundView = { cues: [] }
  let n = 0
  let demo = false
  /** Per pane: the HP tier at the last look. */
  const looked = new Map<string, { tier: string | null }>()
  /** When a cue last played for a pane, so its banner can go up silent. */
  const playedFor = new Map<string, number>()

  const config = () => soundConfig(host.settings?.() ?? ({ features: {} } as never))

  const offer = (cue: Cue, paneId: string | null, seen?: boolean): void => {
    if (demo) return
    const at = deps.now()
    const verdict = decide(memory, { cue, paneId, at }, {
      config: config(),
      hour: deps.hour(),
      settled: host.settled?.() ?? true,
      focused: host.windowFocused?.() ?? true,
      seen: seen ?? (paneId !== null && (host.visible?.(paneId) ?? false) && (host.personHere?.() ?? host.windowFocused?.() ?? true)),
    })
    if (verdict !== 'play') return
    view.cues = [...view.cues, { n: ++n, cue }].slice(-VIEW_KEEP)
    if (paneId) playedFor.set(paneId, at)
    log.info('sound', { cue, pane: paneId })
    host.push()
  }

  // For the app's whole run: the bus goes when main does.
  host.on?.('status', (e) => {
      // Put away until tomorrow: a turn that ends there is not said aloud.
      if (e.later) return
      const cue = statusCue(e)
      if (cue) offer(cue, e.paneId, e.seen)
  })
  host.on?.('cast', (e) => offer('spell', e.paneId, true))
  host.on?.('verdict', () => offer('verdict', null, false))

  return {
    snapshot: () => view,
    demo: () => { demo = true },
    tick: () => {
      const settled = host.settled?.() ?? true
      for (const pane of host.panes.values()) {
        const reading = pane.lastReading
        if (!reading) continue
        // No tier for a window nobody measured: a guess must not sound an alarm.
        const tier = reading.contextUsed !== null && reading.contextWindow && !reading.contextWindowUnknown
          ? tierForPct(Math.round(((reading.contextWindow - Math.min(reading.contextUsed, reading.contextWindow)) / reading.contextWindow) * 100))
          : null
        const was = looked.get(pane.id)
        looked.set(pane.id, { tier })
        // A first look, or one taken while the board comes back, is the baseline.
        if (!was || !settled) continue
        if (hpFell(was.tier, tier)) offer('lowhp', pane.id)
      }
      for (const id of looked.keys()) if (!host.panes.has(id)) looked.delete(id)
    },
    notice: ({ paneId }) => {
      const cfg = config()
      // QUIET mutes the banners' sound too; the banner itself still goes up.
      if (quietNow(cfg, deps.hour())) return { show: true, silent: true }
      // One event, one sound: a cue just played for this pane, so the banner is silent.
      const at = playedFor.get(paneId)
      if (at !== undefined && deps.now() - at < SAME_EVENT_MS) return { show: true, silent: true }
      return null
    },
  }
}

export const soundMain: MainFeature = {
  key: SOUND_KEY,
  start: (host) => startSound(host),
}
