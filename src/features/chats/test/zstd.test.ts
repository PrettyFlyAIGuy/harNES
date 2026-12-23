import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Worker } from 'node:worker_threads'
import { createChatSearch } from '../main'
import type { Hit, Query, Request } from '../ipc'
import { scan, type Progress } from '../scan'
import { zstdReader } from '../zstd'
import { bomb, longRows, longZst, zst } from './fixture'

let root: string
let codex: string
const folder = '/work/a-b'
const query: Query = { scope: 'project', text: 'blue bird', speaker: 'both', pane: 'p' }
const say = (message: string, type = 'user_message') => ({ type: 'event_msg', payload: { type, message } })
const meta = (cwd = folder, more = {}) => ({ type: 'session_meta', payload: { cwd, source: 'cli', ...more } })
const text = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
function put(name: string, data: Buffer | string, age = 0) {
  const file = path.join(codex, name)
  fs.writeFileSync(file, data)
  const at = Date.now() / 1000 - age
  fs.utimesSync(file, at, at)
}
const roots = () => ({ claude: path.join(root, 'claude'), codex: path.join(root, 'codex') })
async function run(changes: Partial<Query> = {}) {
  const state: Progress = { scanned: 0, skipped: 0, unread: 0 }
  const hits: Hit[] = []
  for await (const h of scan(roots(), { ...query, ...changes }, folder, state, () => true)) if (h) hits.push(h)
  return { hits, ...state }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'chats-zst-'))
  codex = path.join(root, 'codex', '2026', '01', '02')
  fs.mkdirSync(codex, { recursive: true })
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

it('finds a chat in a compressed Codex log', async () => {
  put('rollout-a.jsonl.zst', zst(text([meta(), say('Before'), say('a BLUE\nbird', 'agent_message'), say('After')])))
  const got = await run()
  expect(got.hits).toMatchObject([{ text: 'a BLUE\nbird', before: { text: 'Before' }, after: { text: 'After' } }])
  expect(got).toMatchObject({ scanned: 1, skipped: 0, unread: 0 })
})
it('gives the same results from the plain and the compressed copy of a real frame', async () => {
  put('rollout-a.jsonl', text(longRows))
  const plain = await run({ text: 'LANTERN café' })
  fs.rmSync(path.join(codex, 'rollout-a.jsonl'))
  put('rollout-a.jsonl.zst', longZst())
  const packed = await run({ text: 'LANTERN café' })
  expect(plain.hits).toHaveLength(30)
  expect(packed).toEqual(plain)
})
it('keeps an answer written twice single, and the project, child and exec rules', async () => {
  const twice = [
    say('blue bird', 'agent_message'),
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'blue bird' }] } },
  ]
  put('rollout-a.jsonl.zst', zst(text([meta(), ...twice])))
  put('rollout-b.jsonl.zst', zst(text([meta('/work/other'), say('blue bird elsewhere')])))
  put('rollout-c.jsonl.zst', zst(text([meta(folder, { source: { subagent: {} } }), say('blue bird child')])))
  put('rollout-d.jsonl.zst', zst(text([meta(folder, { originator: 'codex_exec' }), say('blue bird job')])))
  put('rollout-e.jsonl.zst', zst(text([meta(folder, { base_instructions: 'y'.repeat(140000) }), say('blue bird long head')])))
  expect((await run()).hits.map((h) => h.text).sort()).toEqual(['blue bird', 'blue bird long head'])
  const all = await run({ scope: 'all' })
  expect(all.hits).toHaveLength(3)
  expect(all).toMatchObject({ scanned: 3, unread: 0 })
})
it('shows a session once when both forms exist', async () => {
  put('rollout-a.jsonl', text([meta(), say('blue bird')]))
  put('rollout-a.jsonl.zst', zst(text([meta(), say('blue bird')])))
  expect(await run()).toMatchObject({ hits: [{ text: 'blue bird' }], scanned: 1 })
})
it('orders plain and compressed logs together, newest first', async () => {
  for (const [name, age] of [['a.jsonl', 1], ['b.jsonl.zst', 8], ['c.jsonl', 9], ['d.jsonl.zst', 10]] as const) {
    const data = text([meta(), say('blue bird 1 ' + name), say('blue bird 2 ' + name)])
    put('rollout-' + name, name.endsWith('zst') ? zst(data) : data, age * 86400)
  }
  expect((await run()).hits.map((h) => h.text.slice(10))).toEqual([
    '2 a.jsonl', '1 a.jsonl', '2 b.jsonl.zst', '1 b.jsonl.zst', '2 c.jsonl', '1 c.jsonl', '2 d.jsonl.zst', '1 d.jsonl.zst',
  ])
})
it('counts damaged files as not searched and goes on to the next', async () => {
  const good = zst(text([meta(), say('blue bird')]))
  const real = longZst()
  put('rollout-1.jsonl.zst', real.subarray(0, real.length - 5000)) // cut inside a block
  put('rollout-2.jsonl.zst', good.subarray(0, 7)) // cut inside the header
  put('rollout-3.jsonl.zst', '')
  put('rollout-4.jsonl.zst', 'not zstd at all, just some words')
  const flipped = Buffer.from(real)
  flipped.fill(0xff, 30000, 30400)
  put('rollout-5.jsonl.zst', flipped)
  put('rollout-6.jsonl.zst', zst(text([meta(), say('blue bird')]), 999)) // says it holds more
  put('rollout-7.jsonl.zst', Buffer.concat([good, Buffer.from('tail')]))
  put('rollout-8.jsonl.zst', good, 60)
  const got = await run({ text: 'b' })
  expect(got.hits.map((h) => h.text)).toEqual(['blue bird'])
  expect(got).toMatchObject({ scanned: 1, unread: 7 })
})
it('skips an over-long record and still searches the rest of the file', async () => {
  put('rollout-a.jsonl.zst', zst(text([meta(), say('blue bird old'), say('x'.repeat(2_100_000)), say('blue bird new')])))
  const got = await run()
  expect(got.hits.map((h) => h.text)).toEqual(['blue bird new', 'blue bird old'])
  expect(got).toMatchObject({ scanned: 1, skipped: 1, unread: 0 })
})
it('refuses a small file that expands enormously, whatever size it declares', async () => {
  const before = process.memoryUsage().rss
  put('rollout-a.jsonl.zst', bomb(30_000)) // 120 KB that says it is 3.9 GB
  put('rollout-b.jsonl.zst', bomb(30_000, 1000)) // and one that lies
  put('rollout-c.jsonl.zst', zst(text([meta(), say('blue bird')])), 60)
  const huge = zst(text([meta(), say('blue bird')]))
  huge[5] = 0xa8 // a 2 GB window
  put('rollout-d.jsonl.zst', huge)
  expect(await run()).toMatchObject({ hits: [{ text: 'blue bird' }], unread: 3 })
  expect(process.memoryUsage().rss - before).toBeLessThan(300e6)
})
it('leaves the thread free while it decodes, and stops in the middle of a file', async () => {
  // 130 MB of tool output, far more than one 40 ms poll can decode.
  const row = JSON.stringify({ type: 'response_item', payload: { output: 'z'.repeat(1000) } }) + '\n'
  put('rollout-a.jsonl.zst', zst(text([meta(), say('blue bird')]) + row.repeat(125_000)))
  const file = path.join(codex, 'rollout-a.jsonl.zst')
  const end = vi.spyOn(Worker.prototype, 'terminate')
  let on = true
  const reader = zstdReader(() => on)
  const state = { skipped: 0 }
  const heads = reader.heads([file])
  while (!(await heads.next()).done);
  const records = reader.records(file, state)
  // Null: still decoding, and this thread has the floor.
  expect(await records.next()).toEqual({ done: false, value: null })
  on = false
  expect(await records.next()).toEqual({ done: true, value: undefined })
  expect(end).not.toHaveBeenCalled()
  reader.stop()
  expect(end).toHaveBeenCalledTimes(1)
  await end.mock.results[0]!.value
  end.mockRestore()
})
it('carries on after the thread dies', async () => {
  const reader = zstdReader(() => true)
  put('rollout-a.jsonl.zst', zst(text([meta(), say('blue bird')])))
  const file = path.join(codex, 'rollout-a.jsonl.zst')
  const finish = async (files: unknown) => {
    const g = reader.heads(files as string[])
    for (;;) {
      const n = await g.next()
      if (n.done) return n.value
    }
  }
  expect(await finish(null)).toBeNull() // throws in the thread, which ends it
  expect(await finish([file])).toMatchObject([{ meta: { type: 'session_meta' } }])
  reader.stop()
})
it('ends the search when the window closes', async () => {
  put('rollout-a.jsonl.zst', zst(text([meta(), ...Array(30).fill(say('blue bird'))])))
  const sender = new EventEmitter()
  const event = { sender }
  const ask = createChatSearch((e) => e === event, () => ({ folder, roots: roots() }))
  let reply = await ask(event, { op: 'search', query })
  while (reply.ok && !reply.hits.length) reply = await ask(event, { op: 'more', ticket: reply.ticket })
  if (!reply.ok || reply.done) throw Error('Expected a paused search')
  const end = vi.spyOn(Worker.prototype, 'terminate')
  sender.emit('destroyed')
  await vi.waitFor(() => expect(end).toHaveBeenCalledTimes(1))
  end.mockRestore()
  expect(await ask(event, { op: 'more', ticket: reply.ticket })).toEqual({ ok: false, error: 'stale' })
  const next = await ask(event, { op: 'search', query })
  if (!next.ok) throw Error('Expected a search')
  await ask(event, { op: 'stop', ticket: next.ticket } as Request)
  expect(sender.listenerCount('destroyed')).toBe(0)
})
it('never opens Codex logs for a named login', async () => {
  put('rollout-a.jsonl.zst', zst(text([meta(), say('blue bird')])))
  const state: Progress = { scanned: 0, skipped: 0, unread: 0 }
  const hits = []
  for await (const h of scan({ claude: roots().claude }, { ...query, scope: 'all' }, folder, state, () => true)) if (h) hits.push(h)
  expect({ hits, ...state }).toEqual({ hits: [], scanned: 0, skipped: 0, unread: 0 })
})
it('opens an unwanted log once, and reads a changed one again', async () => {
  const child = zst(text([meta(folder, { source: { subagent: {} } }), say('blue bird')]))
  const at = 9 * 86400
  put('rollout-job.jsonl.zst', child, at)
  put('rollout-else.jsonl.zst', zst(text([meta('/work/other'), say('blue bird else')])), at)
  put('rollout-chat.jsonl.zst', zst(text([meta(), say('blue bird chat')])), at)
  const names = async (changes: Partial<Query> = {}) => (await run(changes)).hits.map((h) => h.text).sort()
  const asked = vi.spyOn(Worker.prototype, 'postMessage')
  const opened = () => {
    const files = asked.mock.calls.flatMap(([m]) => (m as { files?: string[] }).files ?? [])
    asked.mockClear()
    return [...new Set(files.map((f) => path.basename(f, '.jsonl.zst').slice(8)))].sort()
  }
  try {
    expect(await names()).toEqual(['blue bird chat'])
    expect(opened()).toEqual(['chat', 'else', 'job'])
    expect(await names()).toEqual(['blue bird chat'])
    expect(opened()).toEqual(['chat'])
    // What one scope learned serves the other.
    expect(await names({ scope: 'all' })).toEqual(['blue bird chat', 'blue bird else'])
    expect(opened()).toEqual(['chat', 'else'])
    // Same date, another size; then same size, another date.
    const file = path.join(codex, 'rollout-job.jsonl.zst')
    const { mtime } = fs.statSync(file)
    fs.writeFileSync(file, zst(text([meta(), say('blue bird now mine')])))
    fs.utimesSync(file, mtime, mtime)
    expect(await names()).toEqual(['blue bird chat', 'blue bird now mine'])
    expect(opened()).toContain('job')
    fs.writeFileSync(file, zst(text([meta('/work/a-c'), say('blue bird now mine')])))
    fs.utimesSync(file, 1e9, 1e9)
    expect(await names()).toEqual(['blue bird chat'])
    // A named login has no Codex root, whatever is remembered.
    const state: Progress = { scanned: 0, skipped: 0, unread: 0 }
    for await (const h of scan({ claude: roots().claude }, { ...query, scope: 'all' }, folder, state, () => true))
      expect(h).toBeNull()
    expect(state.scanned).toBe(0)
  } finally {
    asked.mockRestore()
  }
})
it('does not remember a log it could not read', async () => {
  const good = zst(text([meta(), say('blue bird')]))
  const bad = Buffer.from(good)
  bad[0] = 0
  put('rollout-a.jsonl.zst', bad, 9 * 86400)
  const file = path.join(codex, 'rollout-a.jsonl.zst')
  const { mtime } = fs.statSync(file)
  expect(await run()).toMatchObject({ hits: [], unread: 1 })
  expect(await run()).toMatchObject({ hits: [], unread: 1 })
  fs.writeFileSync(file, good)
  fs.utimesSync(file, mtime, mtime)
  expect(await run()).toMatchObject({ hits: [{ text: 'blue bird' }], unread: 0 })
})
