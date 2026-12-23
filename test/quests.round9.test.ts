/**
 * ROUND 9, items 3, 5 and the re-check disposition.
 *
 *  - CONFIRMED AT WORK IN THIS RUN: a row held from its saved record or a
 *    provisional first read (`checkedAt`), or held as not confirmed
 *    (`unconfirmed`), is in no busy count (card, HUD, party, eject guard,
 *    keep-alive, quit warning). The pane title's OUT still counts it (a parent hundreds of MiB
 *    long; its working helper showed busy during the read).
 *  - NO END TIME THAT NO RECORD PROVES: a helper answered, went idle two minutes later, and its
 *    host gone, read as ended at its last answer. Its last activity is kept as that; its end is
 *    unknown.
 *  - HELD OLDER SESSIONS ON AN ALL-AGENT BOARD are re-checked after restore.
 * Placeholders only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  activityFromAgentEntries, helperMerc, helperVerdict, isConfirmedAtWork, journalCounts, mercTally, mercWork, outcomeText,
  questJournal, runningMercCount, type HelperEvidence,
} from '@core/subagents'
import { hudWithTally } from '@core/hud'
import { newRecord, recordMerc } from '../src/core/quests'
import { QuestStore, setBoardQuests } from '../src/main/quests'
import { createReader, type ReaderDeps } from '../src/main/reading'
import { paneWork } from '../src/main/status'
import { log } from '../src/main/log'
import { endTitle } from '../src/renderer/components/QuestRail'
import type { Mercenary } from '@shared/types'
import { makePane } from './helpers/pane'

const T = Date.parse('2026-11-14T08:00:00Z')
const MIN = 60_000
const merc = (id: string, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: id, label: id, agentType: null, model: null, state: 'working', currentTool: 'Bash', tokens: 0, hasReport: false,
  finishedAt: null, startedAt: T, parentKey: null, ...over,
})

afterEach(() => {
  vi.restoreAllMocks()
  setBoardQuests(null)
})

describe('confirmed at work in this run: the one busy test', () => {
  const live = merc('a0000000000000001')
  const provisional = merc('a0000000000000002', { checkedAt: T })
  const heldNoTime = merc('a0000000000000003', { checkedAt: null })
  const unconfirmed = merc('a0000000000000004', { checkedAt: T, unconfirmed: true })

  it('true only for a running row neither held nor unconfirmed', () => {
    expect(isConfirmedAtWork(live)).toBe(true)
    for (const m of [provisional, heldNoTime, unconfirmed]) expect(isConfirmedAtWork(m)).toBe(false)
  })

  it('a pane during its first read: the provisional working helper is in AT WORK (OUT) but in no busy count', () => {
    const lists = [{ kind: 'own', mercs: [provisional] }]
    expect(journalCounts(questJournal(lists)).atWork).toBe(1)
    expect(mercWork(lists)).toMatchObject({ out: 0, busy: 0 })
    expect(mercTally(lists).out).toBe(0)
    expect(runningMercCount([provisional, heldNoTime, unconfirmed])).toBe(0)
    // The card and HUD (mercTally), and main's status, eject guard and keep-alive (paneWork).
    expect(hudWithTally({ mercs: 0 } as never, [{ id: 'p9' }] as never, () => mercTally(lists)).mercs).toBe(0)
    const pane = makePane({ id: 'p9' })
    pane.lastReading = { mercs: [provisional, live] } as never
    expect(paneWork(pane, [])).toMatchObject({ out: 1, busy: 1 })
  })

  it('a camp\'s held running row (a restored working job) counts nowhere busy, a command\'s neither', () => {
    expect(mercWork([{ kind: 'hired', mercs: [merc('job-1', { checkedAt: T })] }]).busy).toBe(0)
    expect(mercWork([{ kind: 'shells', counts: false, mercs: [merc('sh-1', { checkedAt: T })] }]).commands).toBe(0)
  })
})

describe('an idle teammate whose host went away', () => {
  const ANSWER = Date.parse('2026-11-14T08:03:00Z')
  const IDLE = Date.parse('2026-11-14T08:05:00Z')
  const activity = activityFromAgentEntries([
    { type: 'user', timestamp: new Date(T).toISOString(), uuid: 'w1', message: { role: 'user', content: '[text:20]' } },
    { type: 'assistant', timestamp: new Date(ANSWER).toISOString(), uuid: 'x1', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text]' }] } },
  ])
  const ev: HelperEvidence = {
    teammate: true, hasOutput: true, activity, notice: null, idle: { name: 'scout', kind: 'idle', at: IDLE, event: 'e1' }, shutdown: null,
    metaFinished: false, metaWrittenMs: null, lastWriteMs: ANSWER, agentSince: Number.POSITIVE_INFINITY,
  }

  it('the verdict: ended, outcome not on record, with no end time; its last activity kept as that', () => {
    expect(helperVerdict(ev)).toMatchObject({ state: 'ended-unknown', at: IDLE, noEnd: true })
  })

  it('line, hover, section and saved record agree: last active 08:05, no "Ended"', () => {
    const m = helperMerc({ agentId: 'a9ed94bea266bfd90', label: 'scout', meta: { agentType: 'teammate', model: null, parentAgentId: null } as never, verdict: helperVerdict(ev), activity, lastWriteMs: ANSWER, read: false })
    expect(m.finishedAt).toBeNull()
    expect(m.outcome).toEqual({ state: 'ended-unknown', at: null, after: IDLE })
    expect(outcomeText(m.outcome!)).toMatch(/^ended after \d\d:\d\d, outcome not on record$/)
    expect(endTitle(m)).toBe(`Last active ${new Date(IDLE).toLocaleString()}; how it ended is not on record`)
    expect(questJournal([{ kind: 'own', mercs: [m] }]).history).toHaveLength(1)
    // Saved as the watcher saves it (endedAt from finishedAt, endedAfter its last activity) and drawn back the same.
    const r = newRecord('helper', '9ed94bea266bfd90', { sessionId: 's7', paneId: 'p7', ownerProof: 'session-record', state: 'ended-unknown', cause: 'its process ended', endedAt: null, lastObservedAt: T + 600 * MIN, extra: { agentId: 'a9ed94bea266bfd90', endedAfter: IDLE } })
    const back = recordMerc(r)
    expect(back.finishedAt).toBeNull()
    expect(back.outcome).toEqual(m.outcome)
    expect(endTitle(back)).toBe(endTitle(m))
  })

  it('a helper cut off mid-turn, its host gone: its session ended after its last write, no end time saved', () => {
    const mid = activityFromAgentEntries([
      { type: 'user', timestamp: new Date(T).toISOString(), uuid: 'w1', message: { role: 'user', content: '[text:20]' } },
      { type: 'assistant', timestamp: new Date(ANSWER).toISOString(), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    ])
    const v = helperVerdict({ ...ev, teammate: false, idle: null, activity: mid })
    expect(v).toMatchObject({ state: 'session-ended', at: ANSWER, noEnd: true })
    const m = helperMerc({ agentId: 'a1', label: 'x', meta: { agentType: null, model: null, parentAgentId: null } as never, verdict: v, activity: mid, lastWriteMs: ANSWER, read: false })
    expect(m.finishedAt).toBeNull()
    expect(m.stopped).toEqual({ at: ANSWER, by: 'session' })
  })

  it('a saved end that is not known is never drawn as the time the record was last looked at', () => {
    const r = newRecord('helper', 'bbbb000000000001', { sessionId: 's7', paneId: 'p7', ownerProof: 'session-record', state: 'done', endedAt: null, lastObservedAt: T + 600 * MIN })
    expect(recordMerc(r).finishedAt).toBeNull()
  })
})

describe('held older sessions on an all-agent board (no terminal panes)', () => {
  it('are re-checked after restore: the session record\'s pid gone ends them', async () => {
    vi.spyOn(log, 'info').mockImplementation(() => {})
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r9-'))
    try {
      const OLD = '91919191-0000-4000-8000-000000000001'
      // The older session's transcript and its helper, mid-turn, under the account's folder.
      const proj = path.join(dir, 'projects', '-w-r9')
      const at = (ms: number) => new Date(Date.now() - 60 * MIN + ms).toISOString()
      fs.mkdirSync(path.join(proj, OLD, 'subagents'), { recursive: true })
      fs.writeFileSync(path.join(proj, `${OLD}.jsonl`), [
        JSON.stringify({ type: 'user', timestamp: at(0), uuid: 'u0', message: { role: 'user', content: '[text:10]' } }),
        JSON.stringify({ type: 'user', timestamp: at(10), uuid: 'l1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_c', content: '[text:10]' }] }, toolUseResult: { status: 'async_launched', agentId: 'acccc000000000001', description: 'Placeholder' } }),
      ].join('\n') + '\n')
      fs.writeFileSync(path.join(proj, OLD, 'subagents', 'agent-acccc000000000001.jsonl'), [
        JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
        JSON.stringify({ type: 'assistant', timestamp: at(200), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
      ].join('\n') + '\n')
      const quests = new QuestStore()
      quests.settle(OLD, [newRecord('helper', 'cccc000000000001', {
        profile: dir, sessionId: OLD, paneId: 'p1', generation: 0, ownerProof: 'session-record', state: 'working', lastObservedAt: Date.now() - 50 * MIN, extra: { agentId: 'acccc000000000001', slug: '-w-r9' },
      })], true, dir)
      // An agent pane now on a newer session: OLD is no longer read by any watcher.
      const pane = makePane({ id: 'p1', kind: 'agent', slot: 1, cwd: '/w/r9', configDir: dir })
      const deps = {
        panes: new Map([[pane.id, pane]]), ptyPid: () => null, foregroundCommands: async () => new Map(), shellCwds: async () => new Map(),
        readContextFile: async () => null, readBranch: async () => null, isVisible: () => false, changed: () => {}, quests, noticeDir: null,
        pidFiles: {
          home: () => dir,
          listDir: async (d: string) => (d === path.join(dir, 'sessions') ? ['4343.json'] : Promise.reject(new Error('ENOENT'))),
          readFile: async () => JSON.stringify({ pid: 4343, sessionId: OLD, kind: 'interactive', cwd: '/w/r9', procStart: 'Fri Dec 11 08:00:00 2026' }),
        },
        procSnapshot: async () => ({ wall: Date.now(), mono: 0, epoch: 0, seq: 1, rows: new Map([[1, { ppid: 0, birth: null, command: 'launchd' }]]) }),
      } as unknown as ReaderDeps
      expect(await createReader(deps).refreshShells()).toBe(true)
      expect(quests.all().find((r) => r.nativeId === 'cccc000000000001')).toMatchObject({ state: 'stopped', cause: 'its session ended' })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
