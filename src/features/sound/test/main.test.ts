import { describe, it, expect, vi } from 'vitest'
import { DEFAULT_SETTINGS, applySetting } from '@core/settings'
import { createEventBus } from '../../../main/events'
import type { MainHost } from '../../../main/host'
import { startSound } from '../main'
import { soundSettings, type SoundView } from '../core'

function harness(over: { settled?: boolean; focused?: boolean; visible?: string[]; person?: boolean } = {}) {
  const bus = createEventBus()
  let settings = DEFAULT_SETTINGS
  let now = 1_000_000
  let hour = 12
  const state = { settled: over.settled ?? true, focused: over.focused ?? true, visible: new Set(over.visible ?? []) }
  const panes = new Map<string, { id: string; lastReading: unknown }>()
  const push = vi.fn()
  const host = {
    panes, push,
    settings: () => settings,
    on: bus.on, emit: bus.emit,
    settled: () => state.settled,
    windowFocused: () => state.focused,
    visible: (id: string) => state.visible.has(id),
    ...(over.person === undefined ? {} : { personHere: () => over.person }),
  } as unknown as MainHost
  const f = startSound(host, { now: () => now, hour: () => hour })
  const cues = () => ((f.snapshot!() as SoundView).cues.map((c) => c.cue))
  const status = (paneId: string, needsReason: 'asked' | 'failed' | 'done', seen = false) =>
    bus.emit('status', { paneId, status: 'needs-you', needsReason, wasStatus: 'working', wasReason: null, seen, alert: !seen })
  return {
    f, bus, push, cues, status, state, panes,
    set: (key: string, v: unknown) => { settings = applySetting(settings, key, v, soundSettings) },
    later: (ms: number) => { now += ms },
    at: (h: number) => { hour = h },
  }
}

const reading = (mercs: Array<{ agentId: string; state: string }>, contextUsed: number | null = 10_000) =>
  ({ mercs, contextUsed, contextWindow: 200_000 })

describe('sound in main', () => {
  it('a HELP from a pane you cannot see is one cue for the window', () => {
    const h = harness()
    h.status('a', 'asked')
    expect(h.cues()).toEqual(['asked'])
    expect(h.push).toHaveBeenCalled()
  })
  it('DONE is off by default; on, it plays', () => {
    const h = harness()
    h.status('a', 'done')
    expect(h.cues()).toEqual([])
    h.set('soundDone', true)
    h.status('b', 'done')
    expect(h.cues()).toEqual(['done'])
  })
  it('nothing for the pane on screen, in the background, or while restoring', () => {
    expect((() => { const h = harness(); h.status('a', 'asked', true); return h.cues() })()).toEqual([])
    expect((() => { const h = harness({ focused: false }); h.status('a', 'asked'); return h.cues() })()).toEqual([])
    expect((() => { const h = harness({ settled: false }); h.status('a', 'asked'); return h.cues() })()).toEqual([])
  })
  it('low HP on the stage is heard when nobody is looking, and not when somebody is', () => {
    const fall = (person: boolean) => {
      const h = harness({ visible: ['a'], person })
      h.set('soundLowhp', true)
      h.panes.set('a', { id: 'a', lastReading: reading([]) })
      h.f.tick!()
      h.panes.set('a', { id: 'a', lastReading: reading([], 195_000) })
      h.f.tick!()
      return h.cues()
    }
    expect(fall(false)).toEqual(['lowhp'])
    expect(fall(true)).toEqual([])
  })
  it('a spell cast plays when SPELL CAST is on, though the pane is on screen', () => {
    const h = harness({ visible: ['a'] })
    h.bus.emit('cast', { paneId: 'a', spellId: 's' })
    expect(h.cues()).toEqual([])
    h.set('soundSpell', true)
    h.bus.emit('cast', { paneId: 'a', spellId: 's' })
    expect(h.cues()).toEqual(['spell'])
  })
  it('a verdict, when on', () => {
    const h = harness()
    h.set('soundVerdict', true)
    h.bus.emit('verdict', { partyId: 'p', verdict: 'approve' })
    expect(h.cues()).toEqual(['verdict'])
  })
  it('a merc or Codex job reporting back makes no sound: MERC DONE is gone, even with its old switch saved on', () => {
    const h = harness()
    h.set('soundMerc', true)
    h.bus.emit('job-done', { paneId: 'a', jobId: 'j' })
    h.panes.set('a', { id: 'a', lastReading: reading([{ agentId: 'm1', state: 'working' }]) })
    h.f.tick!()
    h.later(5_000)
    h.panes.set('a', { id: 'a', lastReading: reading([{ agentId: 'm1', state: 'paid' }]) })
    h.f.tick!()
    expect(h.cues()).toEqual([])
  })
  it('low HP is read on the reading pass, a first look being the baseline', () => {
    const h = harness()
    h.set('soundLowhp', true)
    h.panes.set('a', { id: 'a', lastReading: reading([]) })
    h.f.tick!()
    expect(h.cues()).toEqual([])
    h.later(5_000)
    h.panes.set('a', { id: 'a', lastReading: reading([], 190_000) })
    h.f.tick!()
    expect(h.cues()).toEqual(['lowhp'])
  })
  it('a pane already low when first read makes no sound', () => {
    const h = harness()
    h.set('soundLowhp', true)
    h.panes.set('a', { id: 'a', lastReading: reading([], 190_000) })
    h.f.tick!()
    h.f.tick!()
    expect(h.cues()).toEqual([])
  })
  it('the snapshot keeps only the last few cues, numbered', () => {
    const h = harness()
    for (let i = 0; i < 6; i++) { h.later(20_000); h.status(`p${i}`, 'asked') }
    const v = h.f.snapshot!() as SoundView
    expect(v.cues).toHaveLength(4)
    expect(v.cues.map((c) => c.n)).toEqual([3, 4, 5, 6])
  })
})

describe('the banner', () => {
  it('is left alone normally', () => {
    expect(harness().f.notice!({ paneId: 'a', reason: 'asked' })).toBeNull()
  })
  it('goes up silent right after a cue for the same pane: one event, one sound', () => {
    const h = harness()
    h.status('a', 'asked')
    expect(h.f.notice!({ paneId: 'a', reason: 'asked' })).toEqual({ show: true, silent: true })
    expect(h.f.notice!({ paneId: 'b', reason: 'asked' })).toBeNull()
  })
  it('goes up silent under QUIET, on or by schedule', () => {
    const h = harness()
    h.set('soundQuiet', 'on')
    expect(h.f.notice!({ paneId: 'a', reason: 'asked' })).toEqual({ show: true, silent: true })
    h.set('soundQuiet', 'schedule')
    h.at(23)
    expect(h.f.notice!({ paneId: 'a', reason: 'asked' })).toEqual({ show: true, silent: true })
    h.at(12)
    expect(h.f.notice!({ paneId: 'a', reason: 'asked' })).toBeNull()
  })
})
