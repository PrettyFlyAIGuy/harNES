/**
 * ROUND 2, the watcher (2026-12-11 review, findings 6, 9 and 10).
 *
 *  - A cold parent transcript is read a page per pass (one can be hundreds of MB): until
 *    the last page, the read is partial and the helpers it has not reached
 *    are drawn from their saved records, saying when they were last checked.
 *  - A fresh reading is one that BEGAN after it was asked for and covered the
 *    whole session: a read in flight from before is not it.
 *  - A legacy file that cannot be read for now is not marked imported.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { PAGING, SessionWatcher } from '../src/main/watcher'
import { QuestStore, importMark } from '../src/main/quests'
import { newRecord } from '../src/core/quests'

const SESSION = '11111111-2222-3333-4444-555555555555'
const SLUG = '-home-fixture-proj'
const AGENT = 'a0123456789abcdef'

let root: string
let parent: string
let subagents: string
const page = PAGING.parentBytes

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-w2-'))
  parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  await fsp.mkdir(subagents, { recursive: true })
})
afterEach(async () => {
  PAGING.parentBytes = page
  await fsp.rm(root, { recursive: true, force: true })
})

const at = (ms: number) => new Date(Date.parse('2026-12-11T10:00:00Z') + ms).toISOString()
const launch = JSON.stringify({
  type: 'user', timestamp: at(0), uuid: 'l1',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_launch', content: '[text:10]' }] },
  toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Paged helper' },
})
const notice = JSON.stringify({
  type: 'queue-operation', operation: 'enqueue', timestamp: at(60_000),
  content: `<task-notification>\n<task-id>${AGENT}</task-id>\n<tool-use-id>toolu_launch</tool-use-id>\n<status>completed</status>\n<summary>[summary]</summary>\n</task-notification>`,
})
const pad = (n: number) => Array.from({ length: n }, (_, i) => JSON.stringify({ type: 'assistant', timestamp: at(1_000 + i), message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(900) }] } })).join('\n')

function writeChild(): void {
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'general-purpose', description: 'Paged helper' }))
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.jsonl`), [
    JSON.stringify({ type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } }),
    JSON.stringify({ type: 'assistant', timestamp: at(30_000), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } }),
  ].join('\n') + '\n')
}

describe('a cold parent is read a page at a time', () => {
  it('stays partial until its last page, then the notice far down settles the helper', async () => {
    PAGING.parentBytes = 96 * 1024
    // About 900 KB: the launch, padding, then the notice at the very end.
    fs.writeFileSync(parent, `${launch}\n${pad(900)}\n${notice}\n`)
    writeChild()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root)
    let r = await w.read()
    expect(w.helperCoverage()).toBe('partial')
    expect(r.mercs.find((m) => m.agentId === AGENT)?.state).toBe('working')
    let passes = 1
    while (w.helperCoverage() !== 'complete' && passes < 40) {
      r = await w.read()
      passes += 1
    }
    expect(passes).toBeGreaterThan(5)
    expect(w.helperCoverage()).toBe('complete')
    expect(r.mercs.find((m) => m.agentId === AGENT)?.state).toBe('paid')
    w.dispose()
  })

  it('draws a saved helper it has not reached yet, with when it was last checked', async () => {
    PAGING.parentBytes = 96 * 1024
    fs.writeFileSync(parent, `${launch}\n${pad(900)}\n`)
    const quests = new QuestStore()
    const checked = Date.parse('2026-12-11T09:41:00Z')
    quests.settle(SESSION, [newRecord('helper', 'afeedfacecafe0001', { sessionId: SESSION, paneId: 'p1', ownerProof: 'transcript', state: 'working', title: 'Saved helper', lastObservedAt: checked, attemptId: 'uuid:s' })], false)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
    const r = await w.read()
    const saved = r.mercs.find((m) => m.agentId === 'afeedfacecafe0001')
    expect(saved?.checkedAt).toBe(checked)
    expect(saved?.label).toBe('Saved helper')
    w.dispose()
  })
})

describe('a fresh reading began after it was asked for', () => {
  it('a read in flight from before the ask is not fresh; the next whole one is', async () => {
    fs.writeFileSync(parent, `${launch}\n`)
    writeChild()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root)
    const before = w.read()
    const ticket = w.requestFresh()
    await before
    expect(w.readSince(ticket)).toBe(false)
    await w.read()
    expect(w.readSince(ticket)).toBe(true)
    w.dispose()
  })

  it('a read that is not whole is never fresh', async () => {
    PAGING.parentBytes = 96 * 1024
    fs.writeFileSync(parent, `${launch}\n${pad(900)}\n`)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root)
    const ticket = w.requestFresh()
    await w.read()
    expect(w.helperCoverage()).toBe('partial')
    expect(w.readSince(ticket)).toBe(false)
    w.dispose()
  })
})

describe('the legacy file is imported only once it was read', () => {
  it('a file that cannot be read now is tried again, not marked imported', async () => {
    fs.writeFileSync(parent, `${launch}\n`)
    const index = path.join(root, 'cache', 'notices')
    const legacy = path.join(root, 'cache', 'mercs', `${SESSION}.json`)
    // A folder where the file should be: the read fails, and not with "no file".
    await fsp.mkdir(legacy, { recursive: true })
    const quests = new QuestStore()
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, index, quests)
    await w.read()
    expect(quests.data().imported).not.toContain(importMark(null, SESSION))
    await fsp.rm(legacy, { recursive: true })
    fs.writeFileSync(legacy, JSON.stringify({ v: 1, read: [AGENT], cleared: {} }))
    fs.appendFileSync(parent, `${notice}\n`)
    await w.read()
    expect(quests.data().imported).toContain(importMark(null, SESSION))
    w.dispose()
  })
})
