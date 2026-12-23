/** NOTIFY's three settings, the joined banner for finished panes, and what a pane left DONE in an empty room needs. */
import { cleanSettings, applySetting, DEFAULT_SETTINGS } from '@core/settings'
import { doneText } from '@core/hud'
import { createDoneBanners, JOIN_MS } from '../src/main/doneBanners'
import { evaluateStatuses } from '../src/main/status'
import { makePane } from './helpers/pane'

describe('NOTIFY', () => {
  it('is HELP AND FAILED by default, and an earlier choice is kept', () => {
    expect(DEFAULT_SETTINGS.notifyNeedsYou).toBe('urgent')
    expect(cleanSettings({ notifyNeedsYou: true }).notifyNeedsYou).toBe('urgent')
    expect(cleanSettings({ notifyNeedsYou: false }).notifyNeedsYou).toBe('off')
    expect(cleanSettings({ notifyNeedsYou: 'loud' }).notifyNeedsYou).toBe('urgent')
    expect(applySetting(DEFAULT_SETTINGS, 'notifyNeedsYou', 'done').notifyNeedsYou).toBe('done')
  })
})

describe('finished panes', () => {
  const make = () => {
    const shown: string[][] = []
    const done = new Set(['a', 'b', 'c'])
    let fire: (() => void) | null = null
    let ms = 0
    const b = createDoneBanners({ stillDone: (id) => done.has(id), show: (ids) => shown.push(ids), later: (fn, t) => { fire = fn; ms = t } })
    return { b, shown, done, run: () => { const f = fire; fire = null; f?.() }, ms: () => ms }
  }
  it('one alone is one banner; several close together are one between them; each pane once', () => {
    const h = make()
    h.b.finished('a')
    expect(h.ms()).toBe(JOIN_MS)
    h.run()
    h.b.finished('a'); h.b.finished('b'); h.b.finished('b'); h.b.finished('c')
    h.run()
    expect(h.shown).toEqual([['a'], ['a', 'b', 'c']])
  })
  it('one that moved on meanwhile is left out, and none is no banner', () => {
    const h = make()
    h.b.finished('a'); h.b.finished('b')
    h.done.delete('a')
    h.run()
    h.b.finished('a')
    h.run()
    expect(h.shown).toEqual([['b']])
  })
  it('says how many, or which', () => {
    expect(doneText([{ slot: 3, title: 'ferns' }])).toEqual({ title: 'P3 ferns', body: 'Done. Its reply is waiting for you.' })
    expect(doneText([{ slot: 3, title: 'ferns' }, { slot: 1, title: 'moss' }, { slot: 7, title: 'kelp' }])).toEqual({ title: '3 panes are done', body: 'P1 moss, P3 ferns, P7 kelp' })
  })
})

describe('a pane on the stage that finished', () => {
  const H = 3600_000
  const run = (p: ReturnType<typeof makePane>, now: number, hereSince: number | null, seenUpTo: number | null = hereSince === null ? null : now) =>
    evaluateStatuses({ panes: [p], isVisible: () => true, focused: () => hereSince !== null, hereSince: () => hereSince, seenUpTo: () => seenUpTo, alert: () => {} }, now)
  const working = () => makePane({ id: 'a', seenAt: 50, triaged: { status: 'working', needsReason: null } })

  it('with nobody there stays DONE when somebody comes back and touches the Mac, until they touch the pane', () => {
    const p = working()
    run(p, 10_000, null)
    run(p, 20_000, null)
    expect(p.triaged.needsReason).toBe('done')
    for (let t = 8 * H; t < 8 * H + 60_000; t += 1_000) run(p, t, 8 * H - 5_000)
    expect(p.triaged.needsReason).toBe('done')
    p.seenAt = 8 * H + 60_000 // a click, a key or a scroll in it, or switching to it
    run(p, 8 * H + 60_100, 8 * H - 5_000)
    expect(p.triaged.status).toBe('idle')
  })
  it('with somebody there is seen at their next touch, as before', () => {
    const p = working()
    run(p, 10_000, 1_000, 5_000)
    run(p, 20_000, 1_000, 5_000)
    expect(p.triaged.needsReason).toBe('done')
    run(p, 21_000, 1_000)
    expect(p.triaged.status).toBe('idle')
  })
  it('that somebody left before touching anything has become one nobody saw', () => {
    const p = working()
    run(p, 10_000, 1_000, 5_000)
    run(p, 20_000, 1_000, 5_000)
    run(p, 90_000, null)
    run(p, 8 * H, 8 * H - 5_000)
    expect(p.triaged.needsReason).toBe('done')
  })
})
