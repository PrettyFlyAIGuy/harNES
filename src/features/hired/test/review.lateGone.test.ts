/** Its process died while harNES was closed, nothing written; the row is dismissed before the saved board is back; then the job is taken up again. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { Board } from './harness'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const KEY = 'claude-job:cj1'
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/perm-question/state-after.json'), 'utf8'))
for (const looks of [0, 1, 2, 3, 6]) it(`taken up again ${looks} looks after the saved board`, async () => {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }]); const start = b.now, iso = (t: number) => new Date(t).toISOString()
  const put = (o: object) => { const f = path.join(b.claude, 'jobs', 'cj1', 'state.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); const s: Record<string, unknown> = { ...fixture, createdAt: iso(start), needs: null, linkScanPath: path.join(b.claude, 'projects', 'job.jsonl'), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }; for (const k of ['lastTerminalAt', 'firstTerminalAt']) if (!(k in o)) delete s[k]; fs.writeFileSync(f, JSON.stringify(s)) }
  const proc = (pid: number | null, born = start, status = 'busy') => { const dir = path.join(b.claude, 'sessions'); fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); if (pid === null) { b.procs = []; return } const birth = Math.floor(born / 1000) * 1000; b.procs = [{ pid, ppid: 1, command: 'claude --bg', birth }]; fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify({ kind: 'bg', pid, jobId: 'cj1', status, procStart: new Date(birth).toString() })) }
  const look = async (n = 1) => { for (let i = 0; i < n; i++) { b.now += 10_000; await b.f.scanNow() } }
  const job = () => b.view()['p1']?.find((j) => j.id === KEY)
  const h = (re: RegExp) => { const m = new Map<string, (...a: unknown[]) => unknown>(); b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => m.set(k, f), on: () => {} } as never); return [...m].find(([k]) => re.test(k))![1] }
  put({ state: 'working', tempo: 'active', updatedAt: iso(b.now + 1_000) }); proc(700); await look()
  const saved = JSON.parse(JSON.stringify(b.f.persist!()))
  proc(null); b.now += 40 * 60_000
  b.saved = undefined; (b as unknown as { start(): void }).start(); await look()
  const shown = job()?.state
  await h(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: job()!.attempt }])
  const gone = !job()
  b.f.restore!(saved); await look(looks)
  const before = job()?.state ?? 'no row'
  b.now += 2_000; put({ state: 'working', tempo: 'active', updatedAt: iso(b.now) }); const born = b.now; proc(701, born); await look(3)
  const working = job()?.state ?? 'no row'
  put({ state: 'done', tempo: 'idle', updatedAt: iso(b.now), lastTerminalAt: iso(b.now), output: { result: 'second' } }); proc(701, born, 'idle'); await look(3)
  const end = job()?.state ?? 'no row'; b.dispose()
  expect([gone, working, end]).toEqual([true, 'working', 'done'])
})
