/** A job lost, looked at in the quest log long ago (filed, never opened or dismissed), then it goes on and ends. Does its end ask? */
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { MercList } from '@core/subagents'
import { AskBook, askPlace } from '../../../main/askBook'
import { askKey } from '@core/questView'
import { asMerc } from '../core'
import { Board } from './harness'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
const KEY = 'claude-job:cj1', DAY = 86_400_000
const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/perm-question/state-after.json'), 'utf8'))
for (const lookedAgo of [25 * 3_600_000, 23 * 3_600_000, 0]) for (const seenWorking of [true, false]) it(`looked at ${lookedAgo / 3_600_000} h ago; ${seenWorking ? 'seen at work again' : 'straight to its end'}`, async () => {
  const b = new Board([{ id: 'p1', slot: 1, cwd: '/w/site', sessionId: 's1', pid: 100 }]); const iso = (t: number) => new Date(t).toISOString(), start = b.now
  const put = (o: object) => { const f = path.join(b.claude, 'jobs', 'cj1', 'state.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); const s: Record<string, unknown> = { ...fixture, createdAt: iso(start), needs: null, linkScanPath: path.join(b.claude, 'projects', 'job.jsonl'), respawnFlags: ['--plugin-dir', '/x/summon-link/p1'], ...o }; for (const k of ['lastTerminalAt', 'firstTerminalAt']) if (!(k in o)) delete s[k]; fs.writeFileSync(f, JSON.stringify(s)) }
  const birth = Math.floor(start / 1000) * 1000
  const proc = (on: boolean) => { const f = path.join(b.claude, 'sessions', '700.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); if (!on) { fs.rmSync(f, { force: true }); b.procs = []; return } b.procs = [{ pid: 700, ppid: 1, command: 'claude --bg', birth }]; fs.writeFileSync(f, JSON.stringify({ kind: 'bg', pid: 700, jobId: 'cj1', status: 'busy', procStart: new Date(birth).toString() })) }
  const book = new AskBook(); const place = askPlace('p1', 's1')
  const row = () => { const j = b.view()['p1']?.find((x) => x.id === KEY); return j ? { ...asMerc(j, 'claude job'), attempt: j.attempt ?? null } : null }
  const list = (): MercList[] => { const m = row(); return [{ kind: 'hired-claude', mercs: m ? [m] : [], open: () => false } as never] }
  const look = async (n = 1) => { for (let i = 0; i < n; i++) { b.now += 10_000; await b.f.scanNow(); book.note(place, list(), false, b.now) } }
  put({ state: 'working', tempo: 'active', updatedAt: iso(start + 1_000) }); proc(true); await look()
  proc(false); b.now += 31 * 60_000; await look(12)
  const lost = row()!; const key = askKey('hired-claude', lost as never)
  const askedLost = typeof book.said(key) === 'number'
  if (lookedAgo) { book.looked([key], b.now); b.now += lookedAgo; await look(2) }
  const mid = book.said(key)
  if (seenWorking) { put({ state: 'working', tempo: 'active', updatedAt: iso(b.now) }); proc(true); await look(2) }
  b.now += 5_000; put({ state: 'done', tempo: 'idle', updatedAt: iso(b.now), lastTerminalAt: iso(b.now), output: { result: 'answer' } }); proc(false)
  await look(12)
  const now = row()!; const said = book.said(askKey('hired-claude', now as never))
  b.now += 2 * 3_600_000; await look(2)
  const later = row() ? book.said(askKey('hired-claude', row() as never)) : undefined
  b.dispose()
  expect(typeof later).toBe('number')
})
