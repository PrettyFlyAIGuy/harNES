/** The finished row is dismissed before the saved board is back, and the job is asked again before the next look. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { Board } from './harness'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const KEY = 'claude-job:cj1'
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/perm-question/state-after.json'), 'utf8'))
for (const click of ['dismissed', 'none'] as const) it(`saved at work, over while harNES was closed, row ${click}, asked again, then the saved board`, async () => {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }]); const start = b.now, iso = (ms: number) => new Date(start + ms).toISOString()
  const put = (o: object) => { const f = path.join(b.claude, 'jobs', 'cj1', 'state.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); const s: Record<string, unknown> = { ...fixture, createdAt: iso(0), needs: null, linkScanPath: path.join(b.claude, 'projects', 'job.jsonl'), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }; for (const k of ['lastTerminalAt', 'firstTerminalAt']) if (!(k in o)) delete s[k]; fs.writeFileSync(f, JSON.stringify(s)) }
  const look = async (n = 1) => { for (let i = 0; i < n; i++) { b.now += 10_000; await b.f.scanNow() } }
  const job = () => b.view()['p1']?.find((j) => j.id === KEY)
  const h = (re: RegExp) => { const m = new Map<string, (...a: unknown[]) => unknown>(); b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => m.set(k, f), on: () => {} } as never); return [...m].find(([k]) => re.test(k))![1] }
  put({ state: 'working', tempo: 'active', updatedAt: iso(1_000) }); await look()
  const saved = JSON.parse(JSON.stringify(b.f.persist!()))
  put({ state: 'done', tempo: 'idle', updatedAt: iso(20_000), lastTerminalAt: iso(20_000), output: { result: 'first' } })
  b.saved = undefined; (b as unknown as { start(): void }).start(); await look()
  if (click === 'dismissed') await h(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: job()!.attempt }])
  put({ state: 'working', tempo: 'active', updatedAt: iso(40_000), lastTerminalAt: iso(20_000) })
  b.f.restore!(saved); await look(3)
  const working = job()?.state ?? 'no row'
  put({ state: 'done', tempo: 'idle', updatedAt: iso(90_000), lastTerminalAt: iso(90_000), output: { result: 'second' } }); await look(3)
  const end = job()?.state; b.dispose()
  expect([working, end]).toEqual(['working', 'done'])
})
