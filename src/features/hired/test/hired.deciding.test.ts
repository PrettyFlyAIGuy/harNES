/** The chat that says whether a Codex job's agent was told is read before the others, and asked for one job at a time (main/deciding). */
import fs from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
import { Board, asked, bash, bashResult, complete, meta, said, started } from './harness'

const MIN = 60_000
const SITE = '/Users/me/projects/site'
const ID = '01a26900-0000-7000-8000-000000000001'
const S1 = '11111111-1111-4111-8111-111111111111', S2 = '22222222-2222-4222-8222-222222222222'
const boards: Board[] = []
afterEach(() => { for (const b of boards.splice(0)) b.dispose() })
const filler = (b: Board, n: number) => Array.from({ length: n }, (_, i) => said(b.now - 9 * MIN + i, 'x'.repeat(900)))
/** p2 ran a job that is over; p1, before it on the board, has a chat as long. Known from the saved board, its agent's word not. */
async function world(told: boolean) {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/Users/me/projects/other', sessionId: S1 }, { id: 'p2', slot: 2, cwd: SITE, sessionId: S2 }])
  boards.push(b)
  const t = b.now - 8 * MIN
  b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), asked('Title: Count the ferns', 't1', t + 2), complete('t1', t + MIN, 'Twelve.')])
  b.say('p2', [bash('toolu_w', t - 1000, `cd ${SITE} && codex exec "Title: Count the ferns"`), bashResult('toolu_w', t - 900, { task: 'bfern0001' })])
  await b.scan(3)
  const envelope = '<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>toolu_w</tool-use-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>'
  // Its agent's word stands deep in the chat: neither at its start nor in the tail that is read first.
  b.say('p1', filler(b, 60)); b.say('p2', filler(b, 50))
  if (told) b.say('p2', [JSON.stringify({ type: 'user', timestamp: new Date(b.now).toISOString(), origin: { kind: 'task-notification' }, message: { role: 'user', content: envelope } })])
  b.say('p2', filler(b, 10))
  // Another reading format: what was read before counts for nothing.
  fs.rmSync(b.cache, { recursive: true, force: true })
  b.restart()
  b.deps.limits = { tailFirst: 2048, backfill: 8192 }
  return b
}
const row = (b: Board) => Object.values((b.f.snapshot!() as { jobs: Record<string, Array<{ id: string; receipt?: { state: string } }>> }).jobs).flat().find((j) => j.id === ID)

it('undecided until the chat that launched it is read, which is read first; then its agent was told', async () => {
  const b = await world(true)
  expect(b.f.deciding!(ID)?.files?.state).toBe('reading')
  const most = { its: 0, other: 0 }
  const scan = b.deps.scan
  b.deps.scan = async (file, from, to, ...a) => { const end = await scan(file, from, to, ...a); const k = file.includes(S2) ? 'its' : 'other'; most[k] = Math.max(most[k], end - from); return end }
  let scans = 0
  while (b.f.deciding!(ID)?.files && scans++ < 40) await b.scan()
  expect(scans).toBeLessThan(40)
  expect(b.f.deciding!(ID)?.files ?? null).toBeNull()
  expect(row(b)?.receipt?.state).toBe('delivered')
  // Never more than a page and a line at once, though the pages are shared.
  expect(Math.max(most.its, most.other)).toBeLessThan(10_000)
  // The other pane's chat, first on the board, still waits.
  expect(b.f.reading!('p1')).toBe(true)
})
it('nobody was told: decided all the same, and it says so', async () => {
  const b = await world(false)
  for (let i = 0; i < 40 && b.f.deciding!(ID)?.files; i++) await b.scan()
  expect([b.f.deciding!(ID)?.files, row(b)?.receipt?.state]).toEqual([null, 'unconfirmed'])
})
it('that chat cannot be read: blocked; the other one is no reason', async () => {
  const b = await world(true)
  const chat = b.transcriptOf({ cwd: SITE, sessionId: S2 }), other = b.transcriptOf({ cwd: '/Users/me/projects/other', sessionId: S1 })
  fs.chmodSync(chat, 0)
  await b.scan(2)
  expect(b.f.deciding!(ID)?.files?.state).toBe('blocked')
  fs.chmodSync(chat, 0o600); fs.chmodSync(other, 0)
  for (let i = 0; i < 60 && b.f.deciding!(ID)?.files; i++) await b.scan()
  expect(b.f.deciding!(ID)?.files ?? null).toBeNull()
  fs.chmodSync(other, 0o600)
})
it('a job nobody knows, and a chat that is gone: nothing to wait for', async () => {
  const b = await world(true)
  fs.rmSync(b.transcriptOf({ cwd: SITE, sessionId: S2 }))
  await b.scan(2)
  expect([b.f.deciding!('none'), b.f.deciding!(ID)?.files ?? null]).toEqual([null, null])
})
it('launched in one pane and resumed in another: waited for until the chat that resumed it is read, where its last word was told', async () => {
  const S3 = '33333333-3333-4333-8333-333333333333'
  const c = new Board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: S1 }, { id: 'p2', slot: 2, cwd: SITE, sessionId: S3 }])
  boards.push(c)
  const t = c.now - 50 * MIN, t2 = c.now - 20 * MIN
  const told = (at: number, task: string, call: string) => JSON.stringify({ type: 'user', timestamp: new Date(at).toISOString(), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification>\n<task-id>${task}</task-id>\n<tool-use-id>${call}</tool-use-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>` } })
  c.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), asked('Title: Count the ferns', 't1', t + 2), complete('t1', t + MIN, 'Twelve.'), started('t2', t2 + 1), asked('Once more', 't2', t2 + 2), complete('t2', t2 + MIN, 'Thirteen.')])
  c.say('p1', [bash('toolu_w', t - 1000, `cd ${SITE} && codex exec "Title: Count the ferns"`), bashResult('toolu_w', t - 900, { task: 'bfern0001' }), told(t + MIN + 500, 'bfern0001', 'toolu_w')])
  c.say('p2', [bash('toolu_r', t2 - 1000, `cd ${SITE} && codex exec resume ${ID} "Once more"`), bashResult('toolu_r', t2 - 900, { task: 'bmoss0002' })])
  await c.scan(4)
  c.say('p2', filler(c, 60)); c.say('p2', [told(t2 + MIN + 500, 'bmoss0002', 'toolu_r')]); c.say('p2', filler(c, 60))
  fs.rmSync(c.cache, { recursive: true, force: true })
  c.restart()
  c.deps.limits = { tailFirst: 2048, backfill: 8192 }
  let scans = 0
  while ((c.f.deciding!(ID)?.files ?? null) !== null && scans++ < 40) await c.scan()
  expect(scans).toBeLessThan(40)
  expect(row(c)?.receipt?.state).toBe('delivered')
})
