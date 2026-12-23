/**
 * The quest liveness check's shared parts: counting misses (core/liveness),
 * the log line's shape, and the host's one process snapshot (main/liveness).
 * Each feature's own tests show that feature reading this snapshot; no test
 * here names a feature, so any one can be removed.
 */

import { describe, expect, it, vi } from 'vitest'

import { addMiss, correctionFields, discontinuous, opaqueId, type LivenessSample } from '@core/liveness'
import { cleanListing, createProcSnapshots, snapshotRowsIn } from '../src/main/liveness'

const at = (wall: number, mono = wall, epoch = 0): LivenessSample => ({ wall, mono, epoch })
const RULE = { need: 2, minGapMs: 60_000, maxGapMs: 10 * 60_000 }

describe('counting misses', () => {
  it('two misses at least the gap apart confirm; a sooner one does not count', () => {
    const a = addMiss(null, at(0), RULE)
    expect(a).toMatchObject({ confirmed: false, counted: true, misses: { count: 1 } })
    const soon = addMiss(a.misses, at(30_000), RULE)
    expect(soon).toMatchObject({ confirmed: false, counted: false, misses: { count: 1 } })
    const b = addMiss(soon.misses, at(60_000), RULE)
    expect(b).toMatchObject({ confirmed: true, counted: true, misses: { count: 2 } })
  })
  it('sleep, a clock jump, a long gap or time running back start the run again', () => {
    const first = addMiss(null, at(0), RULE).misses
    // Another epoch: the host saw the Mac sleep or wake.
    expect(addMiss(first, at(61_000, 61_000, 1), RULE).misses.count).toBe(1)
    // The wall clock moved an hour, the monotonic clock a minute.
    expect(addMiss(first, at(3_661_000, 61_000), RULE).misses.count).toBe(1)
    // Longer than any steady reading leaves.
    expect(addMiss(first, at(11 * 60_000), RULE).misses.count).toBe(1)
    expect(discontinuous(at(10_000, 10_000), at(20_000, 5_000))).toBe(true)
    expect(discontinuous(at(0), at(61_000))).toBe(false)
  })
})

describe('the correction log line', () => {
  const base = {
    at: Date.parse('2026-12-11T12:00:00Z'), pane: 'c11d2c18-a845-4adb-b642-30b78c9c0794', quest: 'bquiet001', attempt: 'toolu_01ABC',
    kind: 'shell' as const, from: 'running', evidence: 'no-writer' as const, samples: 2, to: 'lost-contact',
  }
  it('has exactly its fields', () => {
    expect(correctionFields(base)).toEqual({
      time: '2026-12-11T12:00:00.000Z', pane: base.pane, quest: 'bquiet001', attempt: 'toolu_01ABC',
      kind: 'shell', from: 'running', evidence: 'no-writer', samples: 2, to: 'lost-contact',
    })
  })
  it('hashes any id that could carry a path or text, and refuses free text anywhere else', () => {
    const f = correctionFields({ ...base, quest: '/Users/me/secret/rollout-x.jsonl', pane: 'My secret pane', attempt: 'ssh deploy@host' })!
    const text = JSON.stringify(f)
    for (const secret of ['/Users', 'secret', 'rollout', 'ssh', 'deploy', 'host']) expect(text).not.toContain(secret)
    expect(f['quest']).toMatch(/^h:[0-9a-f]{16}$/)
    // Same id, same hash: lines still line up.
    expect(opaqueId('/Users/me/secret/rollout-x.jsonl')).toBe(f['quest'])
    expect(correctionFields({ ...base, from: 'running; rm -rf /' })).toBeNull()
    expect(correctionFields({ ...base, to: 'running' })).toBeNull()
    expect(correctionFields({ ...base, kind: 'other' as never })).toBeNull()
    expect(correctionFields({ ...base, evidence: 'API_KEY=x' as never })).toBeNull()
  })
})

describe('the shared process snapshot', () => {
  const PS = [
    '    1     0 Thu Dec 10 08:00:00 2026 /sbin/launchd',
    '  500     1 Fri Dec 11 10:52:06 2026 node /opt/homebrew/bin/codex exec --ephemeral -o /tmp/a.md -',
    '  999     1 Fri Dec 11 09:00:00 2026 harNES',
  ]
  const make = (lines: string[] | null = PS) => {
    let wall = 1_000_000
    let mono = 5_000
    const run = vi.fn(async () => lines)
    const snaps = createProcSnapshots({ run, wall: () => wall, mono: () => mono, selfPid: 999 })
    return { snaps, run, move: (ms: number, wallMs = ms) => { wall += wallMs; mono += ms } }
  }

  it('reads the group, user and processor time beside them, and a start that does not read', () => {
    const rows = snapshotRowsIn([
      '  7     1     7   501  61:15.36 Fri Dec 11 10:52:06 2026     /Applications/Google Chrome.app/x --type=y 1:02.03',
      '  8     7     7     0   0:00.02 garbled start here',
      '  9     7     7     0 1234:56.78 Fri Dec 11 10:52:06 2026',
    ])
    expect(rows.get(7)).toEqual({ ppid: 1, pgid: 7, uid: 501, cpuMs: 3_675_360, birth: Date.UTC(2026, 11, 11, 10, 52, 6), command: '/Applications/Google Chrome.app/x --type=y 1:02.03' })
    expect(rows.get(8)).toMatchObject({ ppid: 7, uid: 0, cpuMs: 20, birth: null, command: 'garbled start here' })
    expect(rows.get(9)).toMatchObject({ cpuMs: 74_096_780, command: '' })
  })

  it('reads pid, parent, birth and command', () => {
    const rows = snapshotRowsIn(PS)
    expect(rows.get(500)).toEqual({ ppid: 1, birth: Date.UTC(2026, 11, 11, 10, 52, 6), command: 'node /opt/homebrew/bin/codex exec --ephemeral -o /tmp/a.md -' })
  })
  it('is shared while young enough, joined while a read is under way, and never doubled', async () => {
    const { snaps, run, move } = make()
    const [a, b] = await Promise.all([snaps.take(4_000), snaps.take(10_000)])
    expect(run).toHaveBeenCalledTimes(1)
    expect(a).toBe(b)
    move(3_000)
    expect(await snaps.take(10_000)).toBe(a)
    move(3_000)
    const c = await snaps.take(4_000)
    expect(run).toHaveBeenCalledTimes(2)
    expect(c!.seq).toBe(a!.seq + 1)
  })
  it('a failed or partial read is null, and nobody counts a miss on it', async () => {
    expect(await make(null).snaps.take(1_000)).toBeNull()
    // harNES itself missing from it: partial.
    expect(await make(PS.slice(0, 2)).snaps.take(1_000)).toBeNull()
  })
  it('a slow look is a look: 19 s long, it is stamped when it began, and joined rather than doubled', async () => {
    let t = 1_000_000
    let answer: (l: string[] | null) => void = () => {}
    const run = vi.fn(() => new Promise<string[] | null>((r) => { answer = r }))
    const snaps = createProcSnapshots({ run, wall: () => t, mono: () => t, selfPid: 999 })
    const first = snaps.take(1_000)
    t += 19_000
    const second = snaps.take(1_000)
    answer(PS)
    expect((await first)!.mono).toBe(1_000_000)
    expect(await second).toBe(await first)
    expect(run).toHaveBeenCalledTimes(1)
    // One given up on says nothing: null, not an empty list, and not the last one passed off as new.
    t += 5_000
    const third = snaps.take(1_000)
    t += 20_000
    answer(null)
    expect(await third).toBeNull()
    expect(snaps.latest()).toBe(await first)
  })
  it('a clock jump or sleep moves the epoch, and a snapshot from before is not reused', async () => {
    const { snaps, run, move } = make()
    const a = await snaps.take(60_000)
    move(1_000, 3_600_000)
    const b = await snaps.take(60_000)
    expect(b!.epoch).toBe(a!.epoch + 1)
    expect(run).toHaveBeenCalledTimes(2)
    snaps.discontinuity('resume')
    expect(snaps.clock().epoch).toBe(b!.epoch + 1)
  })

  it('is stamped when its read began, and a read that spans a sleep, wake or jump is no sample', async () => {
    let wall = 1_000_000
    let mono = 5_000
    let during: (() => void) | null = null
    // Each read takes 700 ms on both clocks.
    const run = vi.fn(async () => {
      mono += 700
      wall += 700
      during?.()
      return PS
    })
    const snaps = createProcSnapshots({ run, wall: () => wall, mono: () => mono, selfPid: 999 })
    const a = await snaps.take(1_000)
    expect([a!.mono, a!.wall]).toEqual([5_000, 1_000_000])
    // The Mac slept while ps ran.
    during = () => snaps.discontinuity('suspend')
    mono += 5_000
    expect(await snaps.take(1_000)).toBeNull()
    // The wall clock jumped an hour while ps ran.
    during = () => {
      wall += 3_600_000
    }
    mono += 5_000
    expect(await snaps.take(1_000)).toBeNull()
    during = null
    mono += 5_000
    expect(await snaps.take(1_000)).not.toBeNull()
  })

  it('one that may be partial is null: harNES’s parent missing, a live child missing, or half the rows gone unconfirmed', async () => {
    const SELF = ['  998     1 Fri Dec 11 08:59:00 2026 launcher', '  999   998 Fri Dec 11 09:00:00 2026 harNES']
    const KID = '  600   999 Fri Dec 11 09:30:00 2026 /bin/zsh -l'
    const others = (n: number) => Array.from({ length: n }, (_, i) => `  ${2000 + i}     1 Fri Dec 11 10:00:00 2026 other`)
    let lines: string[] = [...SELF, KID, ...others(20)]
    const alive = new Set([600])
    let mono = 0
    const snaps = createProcSnapshots({ run: async () => lines, wall: () => 1_000_000 + mono, mono: () => mono, selfPid: 999, exists: (pid) => alive.has(pid) })
    const next = async () => {
      mono += 10_000
      return snaps.take(1_000)
    }
    expect(await next()).not.toBeNull()
    // harNES's own parent left out.
    lines = [SELF[1]!, KID, ...others(20)]
    expect(await next()).toBeNull()
    // A child of harNES the last snapshot listed, still alive by a direct look, left out.
    lines = [...SELF, ...others(20)]
    expect(await next()).toBeNull()
    // Gone by the direct look too: the table is believed.
    alive.delete(600)
    expect(await next()).not.toBeNull()
    // Under half the rows, the read before it not agreeing: partial. The same size again: the machine is quieter.
    lines = [...SELF, ...others(5)]
    expect(await next()).toBeNull()
    expect(await next()).not.toBeNull()
  })

  it('a listing is only one that exited cleanly with its last line whole', () => {
    expect(cleanListing(null, 'a\nb\n')).toEqual(['a', 'b'])
    expect(cleanListing({ code: 1 }, 'a\nb\n')).toBeNull()
    expect(cleanListing(null, 'a\nb')).toBeNull()
    expect(cleanListing(null, '')).toBeNull()
  })
})
