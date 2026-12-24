/** A Codex job in an ordinary call: the call's result is its receipt, whatever the result says. */
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('../../../main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))
import { Board, asked, bash, bashResult, complete, meta, started } from './harness'

const MIN = 60_000
const SITE = '/Users/me/projects/site'
const ID = '01a26900-0000-7000-8000-000000000001'
const SID = '22222222-2222-4222-8222-222222222222'
const boards: Board[] = []
afterEach(() => { for (const b of boards.splice(0)) b.dispose() })
async function receipt(result: (b: Board, end: number) => string[], o: { cmd?: string; end?: number | null } = {}) {
  const b = new Board([{ id: 'p1', slot: 1, cwd: SITE, sessionId: SID }])
  boards.push(b)
  const t = b.now - 30 * MIN, end = t + (o.end ?? MIN)
  b.procs = []
  const f = b.rollout(ID, t, [meta(ID, SITE, t), started('t1', t + 1), asked('Title: Count the ferns', 't1', t + 2), ...(o.end === null ? [] : [complete('t1', end, 'Twelve.')])])
  b.age(f, 20 * MIN)
  b.say('p1', [bash('toolu_w', t - 1000, o.cmd ?? `cd ${SITE} && codex exec "Title: Count the ferns" 2>/dev/null`), ...result(b, end)])
  await b.scan(3)
  const jobs = (b.f.snapshot!() as { jobs: Record<string, Array<{ id: string; receipt?: { state: string } }>> }).jobs
  return Object.values(jobs).flat().find((j) => j.id === ID)?.receipt?.state
}
it('its result came back and names neither Codex nor the session: its agent was told', async () => {
  expect(await receipt((_b, end) => [bashResult('toolu_w', end + 500, { printed: 'Twelve.' })])).toBe('delivered')
})
it('no result, another call\'s result, or one from before the job ended: nobody is known to have been told', async () => {
  expect(await receipt(() => [])).toBe('unconfirmed')
  expect(await receipt((_b, end) => [bashResult('toolu_other', end + 500, { printed: 'Twelve.' })])).toBe('unconfirmed')
  expect(await receipt((_b, end) => [bashResult('toolu_w', end - MIN / 2, { printed: '' })])).toBe('unconfirmed')
})
const OFF = `cd ${SITE} && nohup codex exec "Title: Count the ferns" > log 2>&1 &`
const started4242 = (b: Board) => bashResult('toolu_w', b.now - 30 * MIN + 200, { printed: '[1] 4242' })
it('sent off with &: that it was started is no word of how it ended, neither when it died without one nor when it ended at once', async () => {
  expect(await receipt((b) => [started4242(b)], { cmd: OFF, end: null })).toBe('unconfirmed')
  expect(await receipt((b) => [started4242(b)], { cmd: OFF, end: 1_000 })).toBe('unconfirmed')
})
it('sent off and waited for: the result came after its end', async () => {
  expect(await receipt((_b, end) => [bashResult('toolu_w', end + 500, { printed: 'Twelve.' })], { cmd: `cd ${SITE} && codex exec "Title: Count the ferns" & wait` })).toBe('delivered')
})
it('timed out, and Codex gone with it: its agent was told that', async () => {
  expect(await receipt((b) => [bashResult('toolu_w', b.now - 28 * MIN, { printed: 'Command timed out after 2m 0s' })], { end: null })).toBe('delivered')
})
