/** How far the chats are that decide a quest (main/deciding), asked of the pane's own reader and of the sessions no pane follows, on real files. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { projectSlug } from '@core/transcript'
import { createEventBus } from '../src/main/events'
import { createOwedReads } from '../src/main/owedReads'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher, projectsRootFor } from '../src/main/watcher'

const SID = '11111111-2222-4333-8444-555555555556', FERN = 'a00000000000000a1', MOSS = 'a00000000000000b2'
const slug = projectSlug('/w/ferns')
const row = (o: object) => `${JSON.stringify(o)}\n`
const iso = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let home: string, locked: string[]
beforeEach(() => { home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'deciding-'))); locked = [] })
afterEach(() => { for (const f of locked) { try { fs.chmodSync(f, 0o600) } catch { /* gone */ } } fs.rmSync(home, { recursive: true, force: true }) })
const lock = (f: string) => { fs.chmodSync(f, 0); locked.push(f) }
function write(root: string): { chat: string; helper: (id: string) => string } {
  const chat = path.join(root, slug, `${SID}.jsonl`), subs = path.join(root, slug, SID, 'subagents')
  fs.mkdirSync(subs, { recursive: true })
  const helper = (id: string) => path.join(subs, `agent-${id}.jsonl`)
  fs.writeFileSync(chat, row({ type: 'user', timestamp: iso(20), message: { role: 'user', content: 'Count the ferns' } }))
  for (const id of [FERN, MOSS]) fs.writeFileSync(helper(id), row({ type: 'user', uuid: `u-${id}`, timestamp: iso(19), message: { role: 'user', content: 'Count' } }) + row({ type: 'assistant', timestamp: iso(18), message: { id: 'm', model: 'claude-opus-5-6', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } } }))
  return { chat, helper }
}

describe('a pane\'s own reader', () => {
  const watch = () => new SessionWatcher(SID, slug, () => {}, home, null, new QuestStore())
  it('before its first look it is at it, then it is through', async () => {
    write(home)
    const w = watch()
    expect(w.deciding(FERN)?.state).toBe('reading')
    await w.read()
    expect([w.deciding(FERN), w.deciding(null)]).toEqual([null, null])
    w.dispose()
  })
  it('one helper\'s record nobody may read: only that one\'s quest cannot be decided', async () => {
    const f = write(home); lock(f.helper(FERN))
    const w = watch()
    await w.read()
    expect([w.deciding(FERN)?.state, w.deciding(MOSS), w.deciding(null)]).toEqual(['blocked', null, null])
    w.dispose()
  })
  it('the chat itself cannot be read: none of them can', async () => {
    const f = write(home); lock(f.chat)
    const w = watch()
    await w.read()
    expect([w.deciding(FERN)?.state, w.deciding(null)?.state]).toEqual(['blocked', 'blocked'])
    w.dispose()
  })
})

describe('sessions no pane follows', () => {
  class Stop extends Error {}
  const world = (locks: boolean) => {
    const profile = path.join(home, 'acct'), f = write(projectsRootFor(profile))
    if (locks) lock(f.chat)
    const q = new QuestStore()
    q.follow({ sessionId: SID, profile, slug, paneId: 'p1', label: 'P1', cwd: '/w/ferns', guessed: false })
    let sleeps = 0
    const seen: Array<string | undefined> = []
    const owed = createOwedReads({ quests: q, panes: new Map(), events: createEventBus(), noticeDir: null, sleep: async () => { const d = owed.deciding(SID); seen.push(`${d?.state} ${d?.at}`); if (++sleeps > 40) throw new Stop() } })
    return { owed, seen }
  }
  it('not begun, then read, and one it was never asked to follow decides nothing', async () => {
    const { owed } = world(false)
    expect([owed.deciding(SID)?.state, owed.deciding('other')?.state]).toEqual(['reading', 'reading'])
    await owed.start()
    expect([owed.deciding(SID), owed.deciding('other')]).toEqual([null, null])
  })
  it('one that cannot be read is blocked, and trying again is no progress', async () => {
    const { owed, seen } = world(true)
    await owed.start().catch((e) => { if (!(e instanceof Stop)) throw e })
    expect(new Set(seen)).toEqual(new Set(['blocked 0']))
  })
})
