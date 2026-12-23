/** The process list unread for over a minute is said, once, in the window and the log; and taken back when it can be read. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createProcSnapshots } from '../src/main/liveness'
import { log } from '../src/main/log'
import { createProcHealth } from '../src/main/procHealth'
import { hushed } from '../src/renderer/components/ProcUnreadNotice'

const T = Date.UTC(2026, 11, 22, 8)
afterEach(() => { vi.restoreAllMocks() })
const make = () => {
  const c = { t: 0, changed: 0 }
  const h = createProcHealth({ wall: () => T + c.t, mono: () => c.t, changed: () => { c.changed += 1 } })
  const every = (ms: number, times: number, ok = false, reader: 'shared' | 'panes' = 'shared') => { for (let i = 0; i < times; i++) { c.t += ms; h.note(reader, ok) } }
  return { c, h, every }
}

describe('said', () => {
  it('after a minute of nothing but failures, with since when; once in the log; gone at the first read', () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {}), info = vi.spyOn(log, 'info').mockImplementation(() => {})
    const { c, h, every } = make()
    every(10_000, 6)
    expect(h.view()).toBeNull()
    every(10_000, 1)
    expect(h.view()).toMatchObject({ since: T + 10_000 })
    expect(h.view()!.message).toMatch(/since .*\d\d:\d\d\. Until it can/)
    every(10_000, 20)
    expect([warn.mock.calls.length, c.changed, h.view()!.since]).toEqual([1, 1, T + 10_000])
    every(10_000, 1, true)
    expect([h.view(), c.changed, info.mock.calls.at(-1)![0]]).toEqual([null, 2, 'process-list-read-again'])
  })
  it('by the panes\' reader alone, the shared one being fine', () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {})
    const { h, every } = make()
    for (let i = 0; i < 8; i++) { every(5_000, 1, true); every(5_000, 1, false, 'panes') }
    expect(h.view()).not.toBeNull()
  })
})
it('open files alone: its own words, and since the first look began', () => {
  vi.spyOn(log, 'warn').mockImplementation(() => {})
  const { c, h } = make()
  c.t = 45_000; h.note('files:writers', false, 45_000)
  c.t = 135_000; h.note('files:writers', false, 45_000)
  expect(h.view()).toMatchObject({ since: T, message: expect.stringContaining('see which programs hold which files open') })
  c.t = 140_000; h.note('files:writers', true)
  expect(h.view()).toBeNull()
})
describe('not said', () => {
  it('failures with a read between them', () => {
    const { h, every } = make()
    for (let i = 0; i < 10; i++) { every(10_000, 5); every(10_000, 1, true) }
    expect(h.view()).toBeNull()
  })
  it('two failures with the Mac asleep between them; and a run nobody asks after any more', () => {
    const { c, h, every } = make()
    every(10_000, 1); every(3_600_000, 1)
    expect(h.view()).toBeNull()
    vi.spyOn(log, 'warn').mockImplementation(() => {})
    every(10_000, 8)
    expect(h.view()).not.toBeNull()
    const pushes = c.changed
    c.t += 200_000
    expect(h.view()).toBeNull()
    expect(c.changed).toBe(pushes)
  })
})
it('the shared list tells of each read: failed, partial or whole; one spoiled by the clock is not told', async () => {
  const told: boolean[] = []
  let lines: string[] | null = null, wall = T, mono = 0, jump = 0
  const s = createProcSnapshots({ run: async () => { wall += jump; return lines }, wall: () => (wall += 10), mono: () => (mono += 10), selfPid: 5, told: (ok) => told.push(ok) })
  await s.take(0)
  lines = ['6 1 x']
  await s.take(0)
  lines = ['5 1 x', '6 5 y']
  await s.take(0)
  jump = 3_600_000
  await s.take(0)
  expect(told).toEqual([false, false, true])
})

describe('each kind of open-files look by itself', () => {
  it('one kind failing for ten minutes is said, though another answers all the while', () => {
    vi.spyOn(log, 'warn').mockImplementation(() => {})
    const { c, h } = make()
    for (let i = 0; i < 60; i++) { h.note('files:codex-records', false); c.t += 5_000; h.note('files:writers', true); c.t += 5_000 }
    expect(h.view()).toMatchObject({ list: false, message: expect.stringContaining('hold which files open') })
    h.note('files:codex-records', true)
    expect(h.view()).toBeNull()
  })
})
describe('when it gets worse, and better again', () => {
  const both = () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {})
    const { c, h } = make()
    const go = (n: number, list: boolean | null) => { for (let i = 0; i < n; i++) { h.note('files:writers', false); if (list !== null) h.note('shared', list); c.t += 10_000 } }
    go(8, true)
    const files = h.view()!
    go(9, false)
    return { c, h, go, files, worse: h.view()!, warn }
  }
  it('the words follow the worse of them, since that one began, and the log has both', () => {
    const { files, worse, h, go, warn, c } = both()
    expect(files.message).toContain('hold which files open')
    expect(worse).toMatchObject({ list: true, message: expect.stringContaining('list of running programs') })
    expect(worse.since).toBeGreaterThan(files.since)
    expect([warn.mock.calls.length, c.changed]).toEqual([2, 2])
    go(1, true)
    expect(h.view()).toMatchObject({ list: false, since: files.since, message: expect.stringContaining('hold which files open') })
  })
  it('dismissed, the worse one is said all the same; that dismissed, neither it nor the lesser one is; a new one is', () => {
    const { files, worse } = both()
    const at = files.since + 80_000
    expect([hushed(files, null), hushed(files, { at, list: false }), hushed({ ...worse, since: at - 1 }, { at, list: false })]).toEqual([false, true, false])
    const then = { at: worse.since + 60_000, list: true }
    expect([hushed(worse, then), hushed(files, then), hushed({ ...files, since: then.at + 1 }, then)]).toEqual([true, true, false])
  })
})
