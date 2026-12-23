/** The first look comes before the saved board (as restore does it), and the person deals with the row in between. */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { QuestRecord } from '@core/quests'
import { isSeen } from '@core/quests'
import { Board } from './harness'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const KEY = 'claude-job:cj1'
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/perm-question/state-after.json'), 'utf8'))
const make = async () => {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }]); const start = b.now, iso = (ms: number) => new Date(start + ms).toISOString()
  const put = (o: object) => { const f = path.join(b.claude, 'jobs', 'cj1', 'state.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); const s: Record<string, unknown> = { ...fixture, createdAt: iso(0), needs: null, linkScanPath: path.join(b.claude, 'projects', 'job.jsonl'), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }; for (const k of ['lastTerminalAt', 'firstTerminalAt']) if (!(k in o)) delete s[k]; fs.writeFileSync(f, JSON.stringify(s)) }
  const look = async (n = 1) => { for (let i = 0; i < n; i++) { b.now += 10_000; await b.f.scanNow() } }
  const job = () => b.view()['p1']?.find((j) => j.id === KEY)
  const rec = () => (b.f.persist!() as { records: QuestRecord[] }).records.find((r) => r.nativeId === KEY)!
  const h = (re: RegExp) => { const m = new Map<string, (...a: unknown[]) => unknown>(); b.f.ipc!({ handle: (k: string, f: (...a: unknown[]) => unknown) => m.set(k, f), on: () => {} } as never); return [...m].find(([k]) => re.test(k))![1] }
  return { b, put, look, job, rec, h, iso }
}
/** `was`: what the last run of harNES saved: the job at work, or already over. */
for (const was of ['at work', 'over'] as const) for (const act of ['dismissed', 'opened'] as const) it(`saved ${was}; now over and ${act} before the saved board comes back`, async () => {
  const { b, put, look, job, rec, h, iso } = await make()
  put({ state: 'working', tempo: 'active', updatedAt: iso(1_000) }); await look()
  const end = { state: 'done', tempo: 'idle', updatedAt: iso(20_000), lastTerminalAt: iso(20_000), output: { result: 'answer' } }
  if (was === 'over') { put(end); await look() }
  const saved = JSON.parse(JSON.stringify(b.f.persist!()))
  put(end)
  // harNES starts: a first look, the person's click, then the saved board.
  b.saved = undefined; (b as unknown as { start(): void }).start()
  const persisted = JSON.stringify(b.f.persist!())
  await look(2)
  const shown = job()
  if (!shown) { b.dispose(); return }
  if (act === 'dismissed') await h(/hiredClear/)(null, ['p1'], [{ pane: 'p1', id: KEY, attempt: shown.attempt }])
  else await h(/hiredSeen/)(null, [shown.key], [shown.attempt])
  const before = act === 'dismissed' ? !job() : isSeen(rec())
  const marked = b.f.ownerMarks!(saved)
  b.f.restore!(saved); await look(3)
  const after = act === 'dismissed' ? !job() : isSeen(rec())
  b.dispose()
  expect(after).toBe(before)
})
