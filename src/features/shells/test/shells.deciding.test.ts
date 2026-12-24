/**
 * WHAT DECIDES IS READ FIRST, AND WHERE THE READING STOOD IS KEPT (2026-12-23). On real files: a session with a chat of
 * its own and many helpers', a command of one helper kept from before with nobody known to be told. One unreadable file
 * holds back nothing but itself, and harNES killed in the middle goes on from there, not from zero.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { MainHost } from '../../../main/host'
import { cleanShell, judge, shellQuestRecord } from '../core'
import { realDeps, startShells, type ShellsDeps } from '../main'

const SID = '11111111-2222-4333-8444-555555555555'
const T0 = Date.now() - 3_600_000
const iso = (s: number) => new Date(T0 + s * 1000).toISOString()
const row = (o: object) => `${JSON.stringify(o)}\n`
const pad = (n: number, who: object = {}) => row({ type: 'user', timestamp: iso(1), ...who, message: { role: 'user', content: 'x'.repeat(200) } }).repeat(n)
let dir: string, chat: string, subs: string
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shells-deciding-')))
  chat = path.join(dir, 'projects', '-w', `${SID}.jsonl`); subs = path.join(dir, 'projects', '-w', SID, 'subagents')
  fs.mkdirSync(subs, { recursive: true })
})
afterEach(() => { for (const f of fs.readdirSync(subs)) fs.chmodSync(path.join(subs, f), 0o600); fs.chmodSync(chat, 0o600); fs.rmSync(dir, { recursive: true, force: true }) })

const FERN = 'afern00000000001'
const envelope = '<task-notification>\n<task-id>bfern0001</task-id>\n<tool-use-id>t1</tool-use-id>\n<status>failed</status>\n<summary>Background command "Count ferns" failed with exit code 3</summary>\n</task-notification>'
const helperFile = (id: string) => path.join(subs, `agent-${id}.jsonl`)
/** The helper that ran the command, told in its own file; `others` helpers beside it; the session's chat with the notice queued. */
function write(others: number, big = 400): void {
  fs.writeFileSync(helperFile(FERN), [
    { type: 'assistant', isSidechain: true, timestamp: iso(2), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: './count.sh', description: 'Count ferns', run_in_background: true } }] } },
    { type: 'user', isSidechain: true, timestamp: iso(3), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }, toolUseResult: { backgroundTaskId: 'bfern0001', backgroundOutputPath: '/none/bfern0001.output' } },
    { type: 'attachment', isSidechain: true, timestamp: iso(60), attachment: { type: 'queued_command', commandMode: 'task-notification', origin: { kind: 'task-notification' }, prompt: envelope } },
  ].map(row).join(''))
  for (let i = 0; i < others; i++) fs.writeFileSync(helperFile(`amoss${String(i).padStart(11, '0')}`), pad(big, { isSidechain: true }))
  fs.writeFileSync(chat, pad(big * 2) + row({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(60), content: envelope }))
}
/** The command as the saved board has it: failed, and no word that its agent was told. */
const saved = () => {
  const s = cleanShell({ id: 'bfern0001', toolUseId: 't1', description: 'Count ferns', command: './count.sh', startedAt: T0 + 2000, helper: FERN, notice: { status: 'failed', exitCode: 3, at: T0 + 60_000, orphan: false, toolUseId: 't1' } })!
  const now = Date.now()
  return { records: [shellQuestRecord(s, judge(s, { now, paneStartedAt: null }), { paneId: 'p1', file: chat, sessionId: SID, ownerLabel: 'P1', now }, { cleared: false, seen: false })] }
}

function start(page: number, over: Partial<ShellsDeps> = {}, layout: unknown = saved(), before: Array<{ id: string; file: string; sid: string }> = []) {
  const opened: string[] = []
  const real = realDeps(() => {}, path.join(dir, 'cache'))
  let now = Date.now()
  const deps = {
    ...real, now: () => now, pageBytes: page, procs: async () => new Map(), lastProcs: () => null, writers: async () => new Set<string>(), files: async () => [],
    linesFrom: async (f: string, ...a: [number, (l: string) => void, number?]) => { opened.push(path.basename(f)); return real.linesFrom(f, ...a) }, ...over,
  } as ShellsDeps
  const pane = (id: string, sid: string, file: string) => [id, { id, slot: 1, cwd: '/w', label: null, kind: 'agent', agentId: 'claude', startedAt: T0, watcher: { sessionId: sid, transcriptPath: file }, retired: [], ports: [] }] as const
  const f = startShells({ panes: new Map([...before.map((p) => pane(p.id, p.sid, p.file)), pane('p1', SID, chat)]), push: vi.fn(), settled: () => true, teardowns: () => [], on: () => () => {} } as unknown as MainHost, deps)
  f.restore?.(layout)
  const left = () => f.deciding!('bfern0001')
  return { f, opened, left, scan: async () => { now += 31_000; await f.scanNow() }, row: () => Object.values(f.snapshot!() as Record<string, Array<{ id: string; receipt?: { state: string } }>>).flat().find((x) => x.id === 'bfern0001') }
}

it('the helper that ran it, then the session\'s chat, then the other helpers; decided long before the rest is read', async () => {
  write(12)
  const w = start(60_000)
  expect(w.left()).toMatchObject({ files: { state: 'reading' } })
  let scans = 0
  while (w.left()?.files && scans++ < 50) await w.scan()
  expect(w.left()).toEqual({ files: null, lead: SID })
  expect(w.row()?.receipt?.state ?? 'filed').toMatch(/delivered|filed/)
  expect(w.opened.filter((x) => x.startsWith('agent-amoss')).length).toBeLessThan(3)
  expect(w.f.reading!('p1')).toBe(true)
})

it('killed in the middle: the next start goes on where it was saved, and never opens a file again from its first byte', async () => {
  write(6)
  const a = start(60_000)
  for (let i = 0; i < 4; i++) await a.scan()
  expect(a.f.reading!('p1')).toBe(true)
  // No quit, no save of its own: only what lies on the disk.
  const from: Array<[string, number]> = []
  const real = realDeps(() => {}, path.join(dir, 'cache'))
  const b = start(1e9, { linesFrom: async (f, at, visit, max) => { from.push([path.basename(f), at]); return real.linesFrom(f, at, visit, max) } })
  await b.scan()
  expect(b.f.reading!('p1')).toBe(false)
  const chats = from.filter(([f]) => f === `${SID}.jsonl`)
  expect(chats.every(([, at]) => at > 0)).toBe(true)
  expect(from.some(([f]) => f === `agent-${FERN}.jsonl`)).toBe(false)
  expect(b.left()).toEqual({ files: null, lead: SID })
})

it.each([
  ['cut short', () => fs.writeFileSync(chat, pad(10))],
  ['another file in its place', () => { const text = fs.readFileSync(chat, 'utf8'); fs.unlinkSync(chat); fs.writeFileSync(chat, `${pad(1, { cwd: '/other' })}${text}`) }],
  ['written over, as long as it was', () => { const n = fs.statSync(chat).size; fs.writeFileSync(chat, `${'{"type":"user","message":{"role":"user","content":"y"}}\n'.repeat(Math.floor(n / 56))}${' '.repeat(n % 56)}`) }],
])('killed in the middle and the chat %s meanwhile: read again from its start, nothing of the old reading believed', async (_n, change) => {
  write(3)
  const a = start(60_000)
  for (let i = 0; i < 3; i++) await a.scan()
  change()
  const from: number[] = []
  const real = realDeps(() => {}, path.join(dir, 'cache'))
  const b = start(1e9, { linesFrom: async (f, at, visit, max) => { if (f === chat) from.push(at); return real.linesFrom(f, at, visit, max) } })
  await b.scan(); await b.scan()
  expect(from[0]).toBe(0)
  expect(b.f.reading!('p1')).toBe(false)
})

it('a helper file nobody may read holds back only what it decides: the chat and the others are read, their quests decided', async () => {
  write(3)
  fs.chmodSync(helperFile('amoss00000000001'), 0)
  const w = start(1e9)
  for (let i = 0; i < 4; i++) await w.scan()
  expect(w.left()).toEqual({ files: null, lead: SID })
  expect(w.opened).toContain('agent-amoss00000000002.jsonl')
})

it('the file that decides it cannot be read: said at once', async () => {
  write(2)
  fs.chmodSync(helperFile(FERN), 0)
  const w = start(1e9)
  await w.scan()
  expect(w.left()?.files?.state).toBe('blocked')
  fs.chmodSync(helperFile(FERN), 0o600)
  for (let i = 0; i < 4; i++) await w.scan()
  expect(w.left()).toEqual({ files: null, lead: SID })
})

it('the helpers\' folder cannot be listed: blocked for a helper\'s command', async () => {
  write(0)
  const w = start(1e9, { children: async () => null })
  await w.scan()
  expect(w.left()?.files?.state).toBe('blocked')
})

it('two panes: what decides in either is read before the rest of any', async () => {
  write(12)
  // p0, first on the board and with less left to read in its own chat, decides nothing and has as many helpers.
  const S0 = SID.replace('1111', '0000'), other = path.join(dir, 'projects', '-w', `${S0}.jsonl`), kids = path.join(dir, 'projects', '-w', S0, 'subagents')
  fs.mkdirSync(kids, { recursive: true }); fs.writeFileSync(other, pad(2))
  for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(kids, `agent-aother${String(i).padStart(10, '0')}.jsonl`), pad(400, { isSidechain: true }))
  const w = start(60_000, {}, saved(), [{ id: 'p0', file: other, sid: S0 }])
  let scans = 0
  while (w.left()?.files && scans++ < 60) await w.scan()
  expect(scans).toBeLessThan(6)
  expect(w.f.reading!('p0')).toBe(true)
  while ((w.f.reading!('p0') || w.f.reading!('p1')) && scans++ < 200) await w.scan()
  expect([w.f.reading!('p0'), w.f.reading!('p1')]).toEqual([false, false])
})

it('a chat that tells the ends of 3,000 commands before their helper\'s launches are read: not one of them is left without its end', async () => {
  write(0)
  const id = (i: number) => `b${String(i).padStart(8, '0')}`
  const n = Array.from({ length: 3000 }, (_, i) => i)
  const told = (i: number) => `<task-notification>\n<task-id>${id(i)}</task-id>\n<tool-use-id>m${i}</tool-use-id>\n<status>completed</status>\n<summary>Background command "x" completed (exit code 0)</summary>\n</task-notification>`
  fs.appendFileSync(chat, n.map((i) => row({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(100), content: told(i) })).join(''))
  fs.writeFileSync(helperFile('amoss00000000001'), n.map((i) => row({ type: 'assistant', isSidechain: true, timestamp: iso(90), message: { content: [{ type: 'tool_use', id: `m${i}`, name: 'Bash', input: { command: './sort.sh', run_in_background: true } }] } }) + row({ type: 'user', isSidechain: true, timestamp: iso(91), message: { content: [{ type: 'tool_result', tool_use_id: `m${i}`, content: 'ok' }] }, toolUseResult: { backgroundTaskId: id(i), backgroundOutputPath: `/none/${id(i)}.output` } })).join(''))
  const w = start(1e9)
  for (let i = 0; i < 4; i++) await w.scan()
  expect(w.f.reading!('p1')).toBe(false)
  expect(Object.values(w.f.snapshot!() as Record<string, Array<{ id: string }>>).flat().map((x) => x.id).filter((x) => x !== 'bfern0001')).toEqual([])
})
