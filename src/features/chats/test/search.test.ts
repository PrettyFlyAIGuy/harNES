import { afterEach, beforeEach, expect, it } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { chatReader, codexProject, phrase } from '../core'
import { createChatSearch, searchContext } from '../main'
import type { Hit, Query, Request } from '../ipc'
import type { MainHost } from '../../../main/host'

let root: string
let claude: string
let codex: string
let active: boolean
const query: Query = { scope: 'project', text: 'blue bird', speaker: 'both', pane: 'p' }
const folder = '/work/a-b'
const c = (content: unknown, cwd = folder) => ({ type: 'user', cwd, message: { content } })
const ask = (message: string) => ({ type: 'event_msg', payload: { type: 'user_message', message } })
const meta = (cwd = folder, source: unknown = 'cli') => ({ type: 'session_meta', payload: { cwd, source } })
const log = (file: string, rows: unknown[]) =>
  fs.writeFileSync(file, rows.map((x) => JSON.stringify(x)).join('\n') + '\n')
function handler() {
  return createChatSearch(
    (e) => e === true,
    (id) =>
      id === 'p' && active
        ? {
            folder,
            roots: { claude: path.join(root, 'claude'), codex: path.join(root, 'codex') },
          }
        : null,
  )
}
async function search(changes: Partial<Query> = {}) {
  const run = handler()
  let req: Request = { op: 'search', query: { ...query, ...changes } }
  const hits: Hit[] = []
  for (let i = 0; i < 20; i++) {
    const page = await run(true, req)
    if (!page.ok) throw Error(page.error)
    hits.push(...page.hits)
    if (page.done) return hits
    req = { op: 'more', ticket: page.ticket }
  }
  throw Error('Did not terminate')
}
beforeEach(() => {
  active = true
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'chats-'))
  claude = path.join(root, 'claude', '-work-a-b')
  codex = path.join(root, 'codex', '2026', '11', '12')
  fs.mkdirSync(claude, { recursive: true })
  fs.mkdirSync(codex, { recursive: true })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('searches literal punctuation, Unicode and line breaks', () => {
  expect(phrase('B.L$ [x] 🐦').test('b.l$\n[x] 🐦')).toBe(true)
  expect(phrase('B.L$').test('BxL$')).toBe(false)
})
it('does not show tool payloads, injected prompts, summaries or child turns', () => {
  const read = chatReader('claude')
  for (const row of [
    c('[PARTY MESSAGE] blue bird'),
    c('harNES keep-alive: ping'),
    { ...c('a'), isMeta: true },
    { ...c('a'), isSidechain: true },
    { ...c('a'), isCompactSummary: true },
    c([{ type: 'tool_result', content: 'a' }]),
    {
      type: 'assistant',
      message: {
        content: [
          { type: 'thinking', thinking: 'a' },
          { type: 'tool_use', input: 'a' },
        ],
      },
    },
  ]) {
    expect(read(row)).toBeNull()
  }
  expect(read(c([{ type: 'image' }, { type: 'text', text: 'shown' }]))?.text).toEqual('shown')
})
it('shows an assistant answer once and never reads raw Codex developer instructions', async () => {
  log(path.join(codex, 'rollout-session.jsonl'), [
    meta(),
    ask('Previous question'),
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: 'blue bird' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'a BLUE bird' } },
    {
      type: 'response_item',
      payload: { role: 'assistant', type: 'message', content: [{ type: 'output_text', text: 'a BLUE bird' }] },
    },
    ask('Next question'),
  ])
  expect(await search()).toMatchObject([
    { text: 'a BLUE bird', before: { text: 'Previous question' }, after: { text: 'Next question' } },
  ])
  expect(await search({ speaker: 'user' })).toEqual([])
})
it('uses exact folders even when Claude slugs collide and limits cross-project search to explicit requests', async () => {
  log(path.join(claude, 'a.jsonl'), [c('blue bird a'), c('blue bird b', '/work/a.b')])
  log(path.join(codex, 'rollout-other.jsonl'), [meta('/else'), ask('blue bird other')])
  expect(await search()).toMatchObject([{ text: 'blue bird a' }])
  expect(await search({ scope: 'all' })).toHaveLength(3)
})
it('rejects symlinks, children and internal jobs', async () => {
  const file = path.join(root, 'external.jsonl')
  log(file, [c('blue bird')])
  fs.symlinkSync(file, path.join(claude, 'linked.jsonl'))
  for (const source of ['exec', { subagent: { parent_thread_id: 'parent' } }, { internal: 'summary' }])
    expect(codexProject(meta(folder, source))).toBeNull()
  log(path.join(codex, 'rollout-subagent.jsonl'), [meta(folder, { subagent: {} }), ask('blue bird')])
  expect(await search({ scope: 'all' })).toEqual([])
})
it('matches beyond a chunk boundary, skips oversized records and tolerates a half write', async () => {
  const file = path.join(claude, 'a.jsonl')
  log(file, [c('old blue bird'), c('x'.repeat(2100000)), c('🐦'.repeat(80000) + 'blue bird in flight')])
  fs.appendFileSync(file, '{"type":')
  const hits = await search()
  expect(hits).toHaveLength(2)
  expect(hits[0]!.snippet).toContain('blue bird in flight')
  expect(hits[0]!.text.length).toBeLessThan(8200)
  expect(hits[1]!.text).toBe('old blue bird')
})
it('preserves newest-first pagination without duplicates', async () => {
  log(
    path.join(claude, 'a.jsonl'),
    Array.from({ length: 63 }, (_, i) => c('blue bird ' + i)),
  )
  expect((await search()).map((h) => h.text)).toEqual(
    Array.from({ length: 63 }, (_, i) => 'blue bird ' + (62 - i)),
  )
})
it('rejects foreign frames, wrong pane, empty searches and stale result cursors', async () => {
  const run = handler()
  const req = { op: 'search', query } as const
  expect((await run(false, req)).ok).toBe(false)
  for (const patch of [{ pane: 'other' }, { text: ' ' }, { text: 'a'.repeat(161) }])
    expect((await run(true, { op: 'search', query: { ...query, ...patch } })).ok).toBe(false)
  log(path.join(claude, 'a.jsonl'), Array(30).fill(c('blue bird')))
  const result = await run(true, req)
  if (!result.ok || result.done) throw Error('Expected cursor')
  active = false
  expect(await run(true, { op: 'more', ticket: result.ticket })).toEqual({ ok: false, error: 'stale' })
})
it('drops a superseded request and closes a paused scan on stop', async () => {
  const run = handler()
  const req = { op: 'search', query } as const
  log(path.join(claude, 'a.jsonl'), Array(30).fill(c('blue bird')))
  const [first, last] = await Promise.all([run(true, req), run(true, req)])
  expect(first).toEqual({ ok: false, error: 'stale' })
  if (!last.ok) throw Error('Expected live query')
  await run(true, { op: 'stop', ticket: last.ticket })
  expect((await run(true, { op: 'more', ticket: last.ticket })).ok).toBe(false)
})
it('never falls back to the global account when a named profile is missing', () => {
  const p = { id: 'p', account: 'other', configDir: null, cwd: folder }
  const host = { panes: new Map([['p', p]]), board: { stage: { active: 'p' } } } as unknown as MainHost
  expect(searchContext(host, 'p')).toBeNull()
})
it('checks the complete Codex header when instructions extend over the first read', async () => {
  const header = (cwd: string, source: unknown) => ({
    type: 'session_meta',
    payload: { cwd, base_instructions: 'x'.repeat(40000), source },
  })
  log(path.join(codex, 'rollout-parent.jsonl'), [header(folder, 'cli'), ask('blue bird in parent')])
  log(path.join(codex, 'rollout-other.jsonl'), [header('/work/different', 'cli'), ask('blue bird elsewhere')])
  log(path.join(codex, 'rollout-child.jsonl'), [header(folder, { subagent: {} }), ask('blue bird in child')])
  expect(await search()).toMatchObject([{ text: 'blue bird in parent' }])
})
it('limits a named account to its own Claude logs and excludes shared Codex sessions', () => {
  const configDir = path.join(os.homedir(), '.harnes', 'profiles', 'editing')
  const p = { id: 'p', account: 'editing', configDir, cwd: folder }
  const host = { panes: new Map([['p', p]]), board: { stage: { active: 'p' } } } as unknown as MainHost
  expect(searchContext(host, 'p')?.roots).toEqual({ claude: path.join(configDir, 'projects'), codex: undefined })
})
it('with no pane open, looks in the standard login, and only then', () => {
  const host = (active: string | null) => ({ panes: new Map(), board: { stage: { active } } }) as unknown as MainHost
  const ctx = searchContext(host(null), '')
  expect(ctx?.roots.claude).toBe(path.join(os.homedir(), '.claude', 'projects'))
  expect(ctx?.roots.codex).toBeTruthy()
  expect(searchContext(host('p'), '')).toBeNull()
})
it('with no pane open, every project is searched', async () => {
  const find = createChatSearch(() => true, (id) => (id === '' ? { folder: '', roots: { claude: path.join(root, 'claude'), codex: path.join(root, 'codex') } } : null))
  log(path.join(claude, 'one.jsonl'), [c('blue bird at home')])
  const all = await find(true, { op: 'search', query: { ...query, pane: '', scope: 'all' } })
  expect(all.ok && all.hits.length).toBeGreaterThan(0)
})
