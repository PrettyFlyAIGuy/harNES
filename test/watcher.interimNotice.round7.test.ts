/**
 * AN INTERIM NOTICE KEEPS A HELPER AT WORK ONLY WHILE ITS PROCESS COULD WAKE
 * IT. Helpers read AT
 * WORK for days: each ended with a handback or an end of turn, Claude Code
 * posted "is waiting on its own background work", and the pane's agent was
 * restarted since, which ends anything a helper had in the background. Their
 * `.meta.json` says `"finished": true`, written at the end of that same turn:
 * a helper really waiting on live background work carries the same mark, so
 * the restart is what separates them. Scrubbed fixtures of three shapes on the board (handback,
 * then the hook's attachment, interim notice
 * naming no call; end of turn, interim notice naming no call; end of turn, interim notice naming
 * the launch call), and the
 * same shapes with the process still running.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { helperVerdict, mercWork } from '@core/subagents'
import { QuestStore } from '../src/main/quests'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '73737373-0000-4000-8000-000000000001'
const SLUG = '-work-r7-interim'
// An hour ago, never a fixed date: one quiet for more than a day, its host's start unknown, is over.
const T0 = Math.floor(Date.now() / 1000) * 1000 - 3_600_000
const at = (ms: number) => new Date(T0 + ms).toISOString()

let root: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r7int-'))
  await fsp.mkdir(path.join(root, SLUG, SESSION, 'subagents'), { recursive: true })
})
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

type Shape = 'handback' | 'end-turn' | 'end-turn-named'
const AGENT = 'a85a69df43e0ac8f6'

function write(shape: Shape) {
  const sub = (ext: string) => path.join(root, SLUG, SESSION, 'subagents', `agent-${AGENT}${ext}`)
  const parent = path.join(root, SLUG, `${SESSION}.jsonl`)
  // The meta as Claude Code leaves it at the end of the turn (scrubbed).
  fs.writeFileSync(sub('.meta.json'), JSON.stringify({ agentType: 'coder', isBuiltIn: false, description: 'Placeholder task', toolUseId: 'toolu_launch', requestShape: 'background', finished: true }))
  const rows: unknown[] = [
    { type: 'user', timestamp: at(0), uuid: 'w1', message: { role: 'user', content: '[text:20]' } },
    { type: 'assistant', timestamp: at(60_000), uuid: 'x1', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] } },
    { type: 'user', timestamp: at(61_000), uuid: 'r1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[text:5]' }] } },
  ]
  if (shape === 'handback') {
    rows.push(
      { type: 'assistant', timestamp: at(180_000), uuid: 'x2', message: { role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'h1', name: 'SubagentHandback', input: { message: '[text:40]' } }] } },
      { type: 'user', timestamp: at(181_000), uuid: 'r2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h1', content: 'ok' }] }, toolUseResult: { success: true } },
      { type: 'attachment', timestamp: at(181_000), uuid: 'att1', attachment: { type: 'hook_success' } },
    )
  } else {
    rows.push({ type: 'assistant', timestamp: at(180_000), uuid: 'x2', message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: '[text:40]' }] } })
  }
  fs.writeFileSync(sub('.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  const call = shape === 'end-turn-named' ? '<tool-use-id>toolu_launch</tool-use-id>\n' : ''
  fs.writeFileSync(parent, [
    { type: 'user', timestamp: at(-10_000), uuid: 'p0', message: { role: 'user', content: '[text:10]' } },
    {
      type: 'user', timestamp: at(-5_000), uuid: 'p1',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_launch', content: '[text:10]' }] },
      toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Placeholder task' },
    },
    {
      type: 'queue-operation', operation: 'enqueue', timestamp: at(182_000),
      content: `<task-notification>\n<task-id>${AGENT}</task-id>\n${call}<status>completed</status>\n<summary>Agent "Placeholder task" is waiting on its own background work</summary>\n<note>This agent stopped with background work of its own still running. It may resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.</note>\n<result>[text:30]</result>\n</task-notification>`,
    },
  ].map((r) => JSON.stringify(r)).join('\n') + '\n')
  // Written when its records say.
  const last = new Date(T0 + 182_000)
  for (const f of [sub('.jsonl'), sub('.meta.json'), parent]) fs.utimesSync(f, last, last)
}

/** The helper's row and its record's state, read with the pane's agent process started at `since`. */
async function readWith(shape: Shape, since: number) {
  write(shape)
  const quests = new QuestStore()
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, quests)
  w.setOwner({ paneId: 'p9', generation: 0, proof: 'launched', label: 'P9 FIXTURE', profile: null })
  w.setAgentRun(since)
  const m = (await w.read()).mercs.find((x) => x.agentId === AGENT)!
  const rec = quests.all().find((r) => r.kind === 'helper')!
  w.dispose()
  return { m, rec }
}

const RESTARTED = T0 + 86_400_000 // the pane's agent started a day after the helper's last write
const RUNNING = T0 - 3_600_000 // the agent that launched it is still the one running

describe('a helper whose last notice says it waits on its own background work', () => {
  it('handed back, its process since restarted: DONE by its handback', async () => {
    const { m, rec } = await readWith('handback', RESTARTED)
    expect(m.state).toBe('paid')
    expect(m.outcome).toBeUndefined()
    expect(rec.state).toBe('done')
  })

  it('ended its turn, its process since restarted: ENDED, outcome unknown', async () => {
    const { m, rec } = await readWith('end-turn', RESTARTED)
    expect(m.state).toBe('paid')
    expect(m.outcome?.state).toBe('ended-unknown')
    expect(rec.state).toBe('ended-unknown')
  })

  it('ended its turn, the notice naming its launch, its process since restarted: ENDED', async () => {
    const { m, rec } = await readWith('end-turn-named', RESTARTED)
    expect(m.outcome?.state).toBe('ended-unknown')
    expect(rec.state).toBe('ended-unknown')
  })

  it('no agent running in the pane at all: not waiting either', async () => {
    const { m } = await readWith('end-turn-named', Number.POSITIVE_INFINITY)
    expect(m.state).not.toBe('working')
  })

  it.each(['handback', 'end-turn', 'end-turn-named'] as const)('%s, the process that could wake it still running: AT WORK, waiting on its work, meta "finished" or not', async (shape) => {
    const { m, rec } = await readWith(shape, RUNNING)
    expect(m.state).toBe('working')
    expect(m.outcome?.state).toBe('waiting')
    expect(rec.state).toBe('working')
  })

  it.each(['handback', 'end-turn', 'end-turn-named'] as const)('%s, the process start unknown (a terminal harNES did not launch): held, not confirmed, never AT WORK and in no busy count (round 8)', async (shape) => {
    // An old interim notice kept such a helper AT WORK and busy.
    write(shape)
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, new QuestStore())
    w.setAgentRun(null)
    const m = (await w.read()).mercs[0]!
    expect(m.outcome?.state).toBe('waiting')
    expect(m.unconfirmed).toBe(true)
    expect(m.checkedAt).toBe(T0 + 182_000)
    expect(mercWork([{ kind: 'own', mercs: [m] }]).busy).toBe(0)
    w.dispose()
  })

  it('the process running, born before its last write: AT WORK and busy, confirmed', async () => {
    const { m } = await readWith('end-turn', RUNNING)
    expect(m.unconfirmed).toBeUndefined()
    expect(m.checkedAt).toBeUndefined()
    expect(mercWork([{ kind: 'own', mercs: [m] }]).busy).toBe(1)
  })

  it('no agent running and no record of its own to time it by: not waiting (round 8)', () => {
    const n = { event: 'e', at: T0, status: 'completed', toolUseId: null, interim: true } as never
    const v = helperVerdict({ teammate: false, hasOutput: true, activity: null, notice: n, notices: [n], metaFinished: false, metaWrittenMs: null, lastWriteMs: null, agentSince: Number.POSITIVE_INFINITY })
    expect(v.state).not.toBe('waiting')
  })
})
