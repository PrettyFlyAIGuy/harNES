/**
 * THE PARTY CLICK AND RESULT CARRY THE WHOLE ROW. Two helpers of one pane can share an id (two
 * sessions, a resume). Clicking the second in the party opened the first
 * matching session's row, and RESULT dropped the attempt that was shown, so a
 * wake before the request completed marked the newer attempt seen. The focus
 * names key, session, account and attempt; RESULT marks seen only the attempt
 * the row showed. Transcripts are scrubbed placeholders.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CH } from '@shared/ipc'
import { questKey } from '@core/quests'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'
import { registerPanesIpc, type PanesIpcDeps } from '../src/main/ipc/panes'
import { createBoard } from '../src/main/board'
import { createPrefs } from '../src/main/prefs'
import type { Lifecycle } from '../src/main/lifecycle'
import type { IpcRouter } from '../src/main/ipc/router'
import { focusNames, whoOf } from '../src/renderer/components/QuestRail'
import type { Mercenary } from '@shared/types'
import { makePane } from './helpers/pane'

const OLD = '82828282-0000-4000-8000-000000000001'
const CUR = '82828282-0000-4000-8000-000000000002'
const ID = 'a82000000000000a1'
const row = (session: string, over: Partial<Mercenary> = {}): Mercenary => ({
  agentId: ID, label: 'Placeholder', agentType: null, model: null, state: 'paid', currentTool: null, tokens: 0,
  hasReport: true, finishedAt: 1, startedAt: 0, parentKey: null, session, profile: null, attempt: `tool:${session.slice(-1)}`, ...over,
} as Mercenary)

describe('the party focus names the row clicked', () => {
  const rows = [row(OLD), row(CUR)]
  it('the second of two helpers sharing an id: its session picks it, not the first', () => {
    const focus = { key: ID.slice(1), session: CUR, profile: null, attempt: 'tool:2' }
    expect(rows.find((m) => focusNames(focus, m, true))!.session).toBe(CUR)
    expect(rows.filter((m) => focusNames(focus, m, true))).toHaveLength(1)
  })
  it('woken since the click (a newer attempt): matched without the attempt, never as the exact row', () => {
    const woke = [row(OLD), row(CUR, { attempt: 'uuid:new', state: 'working' })]
    const focus = { key: ID.slice(1), session: CUR, profile: null, attempt: 'tool:2' }
    expect(woke.find((m) => focusNames(focus, m, true))).toBeUndefined()
    expect(woke.find((m) => focusNames(focus, m, false))!.session).toBe(CUR)
  })
  it('an older focus with no session still finds the first with the key', () => {
    expect(rows.find((m) => focusNames({ key: ID.slice(1) }, m, true))!.session).toBe(OLD)
  })
  it('RESULT sends the attempt the row showed', () => {
    expect(whoOf(rows[1]!)).toEqual({ session: CUR, profile: null, attempt: 'tool:2' })
  })
})

// --- RESULT marks only the attempt shown, through a real watcher -----------------

const SLUG = '-w-r8-ident'
let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-r8id-'))
  fs.mkdirSync(path.join(root, SLUG, CUR, 'subagents'), { recursive: true })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const T0 = Date.parse('2026-12-01T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()

/** A finished helper of CUR, notice and all. */
function finished() {
  const sub = (ext: string) => path.join(root, SLUG, CUR, 'subagents', `agent-${ID}${ext}`)
  fs.writeFileSync(path.join(root, SLUG, `${CUR}.jsonl`), [
    { type: 'user', timestamp: at(0), uuid: 'u0', message: { role: 'user', content: '[text:10]' } },
    { type: 'user', timestamp: at(10), uuid: 'l1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_l', content: '[text:10]' }] }, toolUseResult: { status: 'async_launched', agentId: ID, description: 'Placeholder' } },
    { type: 'queue-operation', operation: 'enqueue', timestamp: at(500), content: `<task-notification>\n<task-id>${ID}</task-id>\n<tool-use-id>toolu_l</tool-use-id>\n<status>completed</status>\n<summary>[summary]</summary>\n</task-notification>` },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n')
  fs.writeFileSync(sub('.meta.json'), JSON.stringify({ agentType: 'general-purpose', description: 'Placeholder' }))
  fs.writeFileSync(sub('.jsonl'), [
    { type: 'user', timestamp: at(100), uuid: 'w1', message: { role: 'user', content: '[text:20]' } },
    { type: 'assistant', timestamp: at(400), uuid: 'x2', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text:30]' }] } },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n')
}

function router() {
  const handlers = new Map<string, (e: unknown, ...a: unknown[]) => unknown>()
  const add = (c: string, fn: (e: unknown, ...a: unknown[]) => unknown) => void handlers.set(c, fn)
  const ipc: IpcRouter = { handle: add, on: add }
  return { ipc, call: (c: string, ...a: unknown[]) => handlers.get(c)!({}, ...a) as Promise<unknown> }
}

describe('RESULT marks seen only the attempt the row showed', () => {
  async function setup() {
    finished()
    const quests = new QuestStore()
    const w = new SessionWatcher(CUR, SLUG, () => {}, root, null, quests)
    w.setOwner({ paneId: 'p1', generation: 0, proof: 'launched', label: 'P1', profile: null })
    const m = (await w.read()).mercs.find((x) => x.agentId === ID)!
    const r = router()
    const pane = makePane({ id: 'p1', watcher: w as never })
    const deps: PanesIpcDeps = {
      panes: new Map([[pane.id, pane]]), board: createBoard(), prefs: createPrefs({}),
      life: { markPrompt: vi.fn() } as unknown as Lifecycle,
      writePty: vi.fn(), resizePty: vi.fn(), ackOutput: vi.fn(), outputReady: vi.fn(), paintDemo: vi.fn(), sendOutput: vi.fn(),
      groups: () => [], readTail: async () => '', revealPath: vi.fn(), push: vi.fn(), quests,
    }
    registerPanesIpc(r.ipc, deps)
    const rec = () => quests.all().find((x) => x.kind === 'helper')!
    return { w, m, call: r.call, rec, quests }
  }

  it('a wake before the request arrived made a newer attempt: it stays unread', async () => {
    const { w, m, call, rec } = await setup()
    expect(m.attempt).toBeTruthy()
    // The row drawn showed an attempt the helper has since left (it woke).
    await call(CH.openReport, 'p1', ID.slice(1), false, { ...whoOf(m), attempt: 'uuid:an-older-attempt' })
    expect(rec().seenAttempt).toBeNull()
    // The attempt actually shown now: seen.
    await call(CH.openReport, 'p1', ID.slice(1), false, whoOf(m))
    expect(rec().seenAttempt).toBe(m.attempt)
    expect(questKey(rec())).toBeTruthy()
    w.dispose()
  })

  it('an older renderer that sends no attempt marks the current one, as before', async () => {
    const { w, m, call, rec } = await setup()
    await call(CH.openReport, 'p1', ID.slice(1), false, { session: CUR, profile: null })
    expect(rec().seenAttempt).toBe(m.attempt)
    w.dispose()
  })
})
