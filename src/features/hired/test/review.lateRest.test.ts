/** Told No just before harNES closed, so the saved record says at work. The first looks find it at rest, the person dismisses it before the saved board is back, and then tells it to go on. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { Board } from './harness'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const KEY = 'claude-job:cj1'
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/perm-question/state-after.json'), 'utf8'))
for (const [when, looks] of [['before the saved board', -1], ['0 looks after it', 0], ['1 look after it', 1], ['8 looks after it', 8]] as const) it(`goes on ${when}`, async () => {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }]); const start = b.now, iso = (t: number) => new Date(t).toISOString()
  const tr = path.join(b.claude, 'projects', 'job.jsonl'); fs.mkdirSync(path.dirname(tr), { recursive: true })
  const say = (text: string) => fs.appendFileSync(tr, JSON.stringify({ type: 'user', timestamp: iso(b.now), message: { role: 'user', content: text } }) + '\n')
  const put = (o: object) => { const f = path.join(b.claude, 'jobs', 'cj1', 'state.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); const s: Record<string, unknown> = { ...fixture, state: 'working', createdAt: iso(start), needs: null, fan: null, inFlight: { tasks: 0, queued: 0, kinds: [], drainableMonitors: 0 }, linkScanPath: tr, respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }; for (const k of ['lastTerminalAt', 'firstTerminalAt']) if (!(k in o)) delete s[k]; fs.writeFileSync(f, JSON.stringify(s)) }
  const birth = Math.floor(start / 1000) * 1000
  const proc = (status: string) => { const f = path.join(b.claude, 'sessions', '700.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth }]; fs.writeFileSync(f, JSON.stringify({ kind: 'bg', pid: 700, jobId: 'cj1', status, procStart: new Date(birth).toString() })) }
  const look = async (n = 1) => { for (let i = 0; i < n; i++) { b.now += 10_000; await b.f.scanNow() } }
  const job = () => b.view()['p1']?.find((j) => j.id === KEY)
  const h = (re: RegExp) => { const m = new Map<string, (...a: unknown[]) => unknown>(); b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => m.set(k, f), on: () => {} } as never); return [...m].find(([k]) => re.test(k))![1] }
  say('count'); say('[Request interrupted by user]'); put({ tempo: 'idle', updatedAt: iso(b.now) }); proc('idle'); await look()
  const saved = JSON.parse(JSON.stringify(b.f.persist!())), was = job()?.state
  b.saved = undefined; (b as unknown as { start(): void }).start(); await look(10)
  const shown = job()?.state
  await h(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: job()!.attempt }])
  const gone = !job()
  const goOn = () => { b.now += 2_000; say('go on'); put({ tempo: 'active', updatedAt: iso(b.now) }); proc('busy') }
  if (looks < 0) goOn()
  b.f.restore!(saved)
  const back: string[] = []
  if (looks >= 0) { for (let i = 0; i < looks; i++) { await look(); if (job()) back.push(`${i + 1}: ${job()!.state}`) } goOn() }
  await look(3); const working = job()?.state ?? 'no row'
  put({ state: 'done', tempo: 'idle', updatedAt: iso(b.now), lastTerminalAt: iso(b.now), output: { result: 'x' } }); proc('idle'); await look(3)
  const end = job()?.state ?? 'no row'; b.dispose()
  expect([gone, back, working, end]).toEqual([true, [], 'working', 'done'])
})
