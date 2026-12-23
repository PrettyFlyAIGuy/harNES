/** NO SESSION IS LEFT HALF READ (main/owedReads): what a crash, a pane that does not come back or RESTORE PARTY off left unread is read at the next start. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { createEventBus } from '../src/main/events'
import { createOwedReads } from '../src/main/owedReads'
import type { Pane } from '../src/main/panes'
import { QuestStore, type FollowedSession } from '../src/main/quests'
import { projectSlug } from '@core/transcript'
import { projectsRootFor } from '../src/main/watcher'
import { makePane } from './helpers/pane'

const S = '11111111-2222-4333-8444-555555555555'
const KEY = '00000000000000a1'
const T = Date.now() - 20 * 60_000
const iso = (s: number) => new Date(T + s * 1_000).toISOString()
const L = (o: object) => `${JSON.stringify(o)}\n`
let home: string
let profile: string
beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owed-'))); profile = path.join(home, 'acct') })
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(home, { recursive: true, force: true }) })

/** A session on disk that launched one helper, cut off mid-turn; nothing of it is on record. */
function session(id = S, cwd = '/w/ferns'): FollowedSession {
  const slug = projectSlug(cwd)
  const dir = path.join(projectsRootFor(profile), slug)
  const sub = path.join(dir, id, 'subagents')
  fs.mkdirSync(sub, { recursive: true })
  fs.writeFileSync(path.join(dir, `${id}.jsonl`), L({ type: 'user', timestamp: iso(1), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'x' }] }, toolUseResult: { status: 'async_launched', agentId: `a${KEY}`, description: 'Count ferns' } }))
  fs.writeFileSync(path.join(sub, `agent-a${KEY}.meta.json`), JSON.stringify({ description: 'Count ferns' }))
  fs.writeFileSync(path.join(sub, `agent-a${KEY}.jsonl`), L({ type: 'user', uuid: 'u1', timestamp: iso(2), message: { role: 'user', content: 'Count.' } }) + L({ type: 'assistant', timestamp: iso(5), message: { id: 'm', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'x', name: 'Bash', input: {} }] } }))
  return { sessionId: id, profile, slug, paneId: 'p1', label: 'P1 FERNS', cwd, guessed: false }
}
const file = () => path.join(home, 'quests.json')
const run = (quests: QuestStore, panes = new Map<string, Pane>()) => {
  const told: Array<{ paneId: string; sessions: Array<{ transcript: string }> }> = []
  const events = createEventBus()
  events.on('pane-ejected', (e) => void told.push(e))
  return { told, owed: createOwedReads({ quests, panes, events, noticeDir: null, sleep: async () => {} }) }
}
const helper = (q: QuestStore): QuestRecord | undefined => q.all().find((r) => r.nativeId === KEY)

describe('at the start after a crash', () => {
  it('a session on the saved list, its pane not back, no quest of it on record: read, detached, and the features told', async () => {
    const one = new QuestStore({ file: file() })
    one.follow(session())
    one.saveSync(); one.dispose()
    const two = new QuestStore({ file: file() })
    const { owed, told } = run(two)
    await owed.start()
    expect(helper(two)).toMatchObject({ state: 'stopped', cause: 'its session ended', paneId: 'p1', ownerLabel: 'P1 FERNS', extra: { receipt: 'none' } })
    expect(helper(two)!.detachedAt).not.toBeNull()
    expect(told).toMatchObject([{ paneId: 'p1', by: 'itself', sessions: [{ transcript: expect.stringContaining(`${S}.jsonl`), owner: 'proved' }] }])
    two.dispose()
  })
  it('a board saved before the list was kept (and RESTORE PARTY off): its panes\' own sessions', async () => {
    session()
    const q = new QuestStore()
    const { owed } = run(q)
    vi.stubEnv('HARNES_HOME', home)
    owed.expect({ panes: [{ id: S, cwd: '/w/ferns', account: null, slot: 1, agentId: 'claude' }] } as never)
    expect(q.followedSessions()).toMatchObject([{ sessionId: S, paneId: S, guessed: false }])
    vi.unstubAllEnvs()
  })
  it('its pane is back on another conversation: the old one is the pane\'s, and is not detached', async () => {
    const q = new QuestStore()
    q.follow(session())
    const pane = makePane({ id: 'p1', slot: 1, cwd: '/w/ferns' })
    const { owed, told } = run(q, new Map([['p1', pane]]))
    await owed.start()
    expect(helper(q)).toMatchObject({ paneId: 'p1', detachedAt: null })
    expect(told).toEqual([])
    expect(pane.left).toMatchObject([{ transcript: expect.stringContaining(`${S}.jsonl`) }])
  })
  it('one its pane follows again is left to the pane', async () => {
    const q = new QuestStore()
    q.follow(session())
    const pane = makePane({ id: 'p1', slot: 1, cwd: '/w/ferns' })
    pane.watcher = { sessionId: S, profile } as never
    const { owed, told } = run(q, new Map([['p1', pane]]))
    await owed.start()
    expect([q.all(), told]).toEqual([[], []])
  })
  it('one that cannot be read stays on the list, and holds up no other', async () => {
    const q = new QuestStore({ file: file() })
    const bad = session()
    q.follow(bad)
    q.follow({ ...session('22222222-2222-4333-8444-555555555555', '/w/moss'), paneId: 'p2' })
    const locked = path.join(projectsRootFor(profile), bad.slug, `${S}.jsonl`)
    fs.chmodSync(locked, 0)
    let waits = 0
    const events = createEventBus()
    const owed = createOwedReads({ quests: q, panes: new Map(), events, noticeDir: null, sleep: async () => {
      waits += 1
      // The other is on record already; this one is still owed.
      expect(q.all().map((r) => r.paneId)).toContain('p2')
      expect(q.follows(S, profile)).toBe(true)
      fs.chmodSync(locked, 0o644)
      vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    } })
    await owed.start()
    expect(waits).toBeGreaterThan(0)
    expect(q.all().some((r) => r.sessionId === S)).toBe(true)
    q.dispose()
  })
})

it('a session is on the saved list the moment it is followed, and off it only once read and settled', async () => {
  const q = new QuestStore({ file: file() })
  q.follow(session())
  await vi.waitFor(() => expect(JSON.parse(fs.readFileSync(file(), 'utf8')).followed).toHaveLength(1))
  q.unfollowLater(S, profile, 20)
  q.follow({ ...session(), label: 'P1 RENAMED' })
  await new Promise((r) => setTimeout(r, 60))
  // Followed again meanwhile: it stays.
  expect(q.follows(S, profile)).toBe(true)
  q.unfollowLater(S, profile, 0)
  await vi.waitFor(() => expect(q.follows(S, profile)).toBe(false))
  q.dispose()
})
