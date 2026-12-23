import { describe, expect, it } from 'vitest'
import { demoFiles, demoMac } from '../demo'

describe('the demo board', () => {
  it.each([undefined, 'busy', 'over', 'memory', 'files', 'files-over'])('says one thing everywhere: %s', (want) => {
    const f = demoFiles(want, 1e12)
    const v = demoMac(want).view(true, 'cpu', null)
    expect(v.state.word === 'files').toBe(f.level !== 'normal')
    // The files add up to the Mac's, the shares to the gauge, and each pane has as many processes in both.
    expect(Object.values(f.panes).reduce((n, p) => n + p.fds!, 0) + f.self!.fds! + f.rest!).toBe(f.open)
    expect(v.panel!.rows.reduce((n, r) => n + r.cpu, 0)).toBe(Math.round(v.panel!.share * 100))
    for (const [id, p] of Object.entries(f.panes)) expect(v.panel!.rows.find((r) => r.paneId === id)!.procs).toBe(p.procs)
    for (const g of f.leftovers) expect(g.fds).toBeLessThanOrEqual(f.panes[g.paneId]!.fds!)
  })
  it('is calm unless asked: OK, nothing flagged, nothing left running', () => {
    const f = demoFiles(undefined, 1e12)
    expect(demoMac(undefined).view(false, 'cpu', null).state).toEqual({ word: 'ok', tone: 'ok' })
    expect(Object.values(f.panes).some((p) => p.climbing)).toBe(false)
    expect(f.leftovers).toEqual([])
  })
})
