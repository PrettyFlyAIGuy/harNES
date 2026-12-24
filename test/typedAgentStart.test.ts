/**
 * AN AGENT TYPED INTO A TERMINAL AND ASKED NOTHING IS IDLE (2026-12-23): the ENTER that ran it counted as a prompt, so its
 * banner read WORKING, then DONE. And no turn after that start may lose its DONE by it.
 */
import { describe, expect, it, vi } from 'vitest'
import { askedOnLine } from '@core/foreground'
import { CH } from '@shared/ipc'
import { registerPanesIpc } from '../src/main/ipc/panes'
import type { Pane } from '../src/main/panes'
import { createReader, type ReaderDeps } from '../src/main/reading'
import { evaluateStatuses } from '../src/main/status'
import { makePane } from './helpers/pane'

/** What happens in the terminal, in ms from the ENTER that runs the agent. */
interface Story {
  line?: string
  /** ENTERs in the shell before it. */
  before?: number[]
  /** Prompts sent to it: when, and how long the turn is. `first`: a turn the line itself asked for. */
  turns?: Array<[at: number, ms: number]>
  first?: number
  banner?: number
  /** harNES looks at the terminal this often, first so long after the ENTER. */
  every?: number
  offset?: number
  /** Ctrl-Z then, and back in front so much later. */
  away?: [at: number, ms: number]
}
/** Each story on a later day: harNES's own clock never goes back. */
let day = 1_800_000_000_000
/** The words its card had. `asBefore`: as e8ddcd3 judged it, every ENTER a prompt. */
async function play(agent: string, s: Story, asBefore = false): Promise<string[]> {
  vi.useFakeTimers({ toFake: ['Date'], now: day += 3_600_000 })
  try {
    const t0 = Date.now() + 60_000, p = makePane({ id: 'sh1', kind: 'shell', slot: 1, configDir: '/nowhere', startedAt: Date.now() }), words: string[] = []
    const on = new Map<string, (...a: unknown[]) => unknown>()
    const enter = () => { p.promptBefore = p.lastPromptAt; p.lastPromptAt = Date.now(); p.settle.submitted(Date.now()) }
    registerPanesIpc({ on: (k: string, f: never) => on.set(k, f), handle: (k: string, f: never) => on.set(k, f) } as never, { panes: new Map([[p.id, p]]), life: { markPrompt: enter }, writePty() {}, push() {} } as never)
    const key = (d: string) => on.get(CH.write)!(null, p.id, d)
    const [gone, back] = s.away ? [s.away[0], s.away[0] + s.away[1]] : [Infinity, Infinity]
    const up = (t: number) => t >= 0 && !(t >= gone && t < back)
    let at = 0
    const reader = createReader({
      panes: new Map([[p.id, p]]), ptyPid: () => 100, foregroundCommands: async () => new Map([[100, up(at) ? [s.line ?? agent] : ['-zsh']]]), shellCwds: async () => new Map(),
      readContextFile: async () => null, readBranch: async () => null, isVisible: () => false, changed: () => {}, noticeDir: null, processParents: async () => null, pidFiles: { listDir: async () => { throw Object.assign(new Error(''), { code: 'EACCES' }) } },
    } as unknown as ReaderDeps)
    const every = s.every ?? 1_000, turns = [...(s.first ? [[0, s.first] as [number, number]] : []), ...(s.turns ?? [])]
    const end = Math.max(20_000, ...turns.map(([a, ms]) => a + ms)) + 20_000
    for (at = -10_000; at <= end; at += 200) {
      vi.setSystemTime(t0 + at)
      const hit = (x: number) => x >= at && x < at + 200
      if ((s.before ?? []).some(hit) || hit(0) || (s.turns ?? []).some(([a]) => hit(a)) || hit(back)) { key('\r'); p.rhythm.onOutput(Date.now()) }
      if (hit(gone)) key('\u001a')
      if (up(at) && (at < (s.banner ?? 3_000) || turns.some(([a, ms]) => at >= a && at < a + ms))) { p.buffer = `line ${at}`; p.rhythm.onOutput(Date.now()) }
      if ((at - (s.offset ?? 0) + 100_000) % every < 200) { if (asBefore) p.promptBefore = Infinity; await reader.refreshShells() }
      evaluateStatuses({ panes: [p], isVisible: () => false, focused: () => false, alert: () => {} }, Date.now())
      if (!p.running) continue
      const word = p.triaged.needsReason ?? p.triaged.status
      if (words.at(-1) !== word) words.push(word)
    }
    return words
  } finally { vi.useRealTimers() }
}

describe.each(['claude', 'codex'])('%s typed into a terminal', (agent) => {
  it.each<[string, Story]>([
    ['nothing asked', {}],
    ['with flags', { line: `/opt/homebrew/bin/${agent} --dangerously-skip-permissions --model opus` }],
    ['through node, as npm installs it', { line: `node /usr/local/bin/${agent}` }],
    ['a command a few seconds before', { before: [-6_000] }],
    ['a long banner, looked at late', { banner: 6_000, offset: 900 }],
  ])('%s: IDLE and never DONE, where it said DONE before', async (_n, s) => {
    expect(await play(agent, s)).toEqual(['idle'])
    expect(await play(agent, s, true)).toContain('done')
  })
  it.each<[string, Story]>([
    ['asked at once, before harNES noticed it', { turns: [[1_500, 2_000]], every: 5_000, offset: 4_800 }],
    ['asked in the first seconds', { turns: [[4_000, 2_000]] }],
    ['a question on the line', { line: `${agent} fix the test`, first: 4_000 }],
    ['the same after a flag', { line: `${agent} --dangerously-skip-permissions hi`, first: 4_000 }],
    ['Ctrl-Z in the middle of a turn, and back', { turns: [[12_000, 14_000]], away: [16_000, 4_000] }],
  ])('%s: WORKING, then DONE, as before', async (_n, s) => {
    const now = await play(agent, s)
    expect(now.slice(-2)).toEqual(['working', 'done'])
    expect((await play(agent, s, true)).slice(-2)).toEqual(['working', 'done'])
  })
})

it('300 stories: whatever was asked says DONE in the end wherever it did before', async () => {
  let r = 11
  const rnd = (n: number) => { r = (r + 0x6d2b79f5) | 0; let t = Math.imul(r ^ (r >>> 15), 1 | r); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n }
  const lost: string[] = []
  let done = 0
  for (let i = 0; i < 300; i++) {
    const first = rnd(4) === 0 ? 1_000 + rnd(9_000) : undefined
    let at = 200 + rnd(8_000)
    const turns = Array.from({ length: first ? rnd(2) : 1 + rnd(2) }, (): [number, number] => { const t: [number, number] = [at, 1_000 + rnd(12_000)]; at += t[1] + 8_000 + rnd(9_000); return t })
    const away = rnd(5) === 0 && turns.length ? [turns[0]![0] + 500, 500 + rnd(3_000)] as [number, number] : undefined
    const s: Story = { turns, every: [1_000, 2_000, 5_000][rnd(3)]!, offset: rnd(5_000), banner: 500 + rnd(4_000), before: rnd(2) ? [-rnd(9_000)] : [], ...(first ? { first, line: 'claude fix the test' } : {}), ...(away ? { away } : {}) }
    const [now, was] = [await play('claude', s), await play('claude', s, true)]
    if (was.at(-1) !== 'done') continue
    done++
    if (now.at(-1) !== 'done') lost.push(JSON.stringify(s))
  }
  expect(done).toBeGreaterThan(200)
  expect(lost).toEqual([])
}, 60_000)

it('a question on the line: any word that could be one', () => {
  expect(['claude', 'claude --continue', 'claude --model opus', 'claude --model=opus', 'node /x/claude --resume 1234', '/bin/zsh -c x', 'codex -m gpt-5'].map((l) => askedOnLine([l], l.includes('codex') ? 'codex' : 'claude'))).toEqual([false, false, false, false, false, false, false])
  expect(['claude hi', 'claude --yolo hi', 'node /x/claude fix it', 'claude --model opus fix', 'codex resume --last'].map((l) => askedOnLine([l], l.includes('codex') ? 'codex' : 'claude'))).toEqual([true, true, true, true, true])
})
