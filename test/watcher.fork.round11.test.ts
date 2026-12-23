/**
 * ROUND 11.
 *
 * 1. A forked helper's launch rides in one row with the fork call's result.
 *    A real one: line 1 `fork-context-ref`, line 2 the fork call,
 *    line 3 ONE user row holding the call's result ("Fork started - that fork
 *    is you.") and the launch prompt (`<fork-boilerplate>`), then, much further on, a
 *    coordinator delivery. The cold scan dropped every row with a tool result,
 *    so that later row became the first delivery and its attempt took the launch
 *    call's name; a notice for the resume call then renamed it, and a CLEAR
 *    made in between stopped matching. Every fork seen on a real board opens this way. Now the
 *    fork's launch is a delivery whatever row it shares, a
 *    later delivery is named by its own uuid, and no notice names an attempt.
 * 2. A same-inode rewrite during the cold scan: the read-time print is taken
 *    before the scan and checked after it; the read is redone on a change,
 *    three times at most, and past that the helper's attempt is not known.
 * Shapes are the real records', text replaced by placeholders.
 */
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { vi } from 'vitest'

vi.mock('../src/main/pty', () => ({ ptyPid: () => null, processStarts: async () => new Map() }))

import { activityFromFacts, emptyAgentFacts, foldAgentEntries, helperVerdict, isWake } from '../src/core/subagents'
import { TAIL_BYTES } from '../src/core/transcript'
import { QuestStore } from '../src/main/quests'
import { diskFiles, type WatcherFiles } from '../src/main/recordFile'
import { SessionWatcher } from '../src/main/watcher'

const SESSION = '13131313-2222-4333-8444-555555555555'
const SLUG = '-home-fixture-r11'
const AGENT = 'a9a703cc888bed0a9'
const LAUNCH = 'toolu_01XosgQfzjxd472912869525'
const RESUME = 'toolu_01Resume00000000000000001'
const T0 = Date.parse('2026-11-20T10:00:00Z')
const at = (ms: number) => new Date(T0 + ms).toISOString()
const L = (o: unknown) => JSON.stringify(o)

let root: string
let subagents: string
let file: string
beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-r11f-'))
  subagents = path.join(root, SLUG, SESSION, 'subagents')
  file = path.join(subagents, `agent-${AGENT}.jsonl`)
  await fsp.mkdir(subagents, { recursive: true })
})
afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true })
})

/** The third line: the fork call's result and the launch prompt, in one row. */
const forkLaunch = (uuid: string) => L({
  parentUuid: 'p2', isSidechain: true, type: 'user', uuid, timestamp: at(100),
  message: { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'toolu_fork_call', content: [{ type: 'text', text: 'Fork started — that fork is you.' }] },
    { type: 'text', text: '<fork-boilerplate>\nYou are a worker fork. [placeholder]\n</fork-boilerplate>\nPlaceholder task' },
  ] },
})
const forkHead = () => [
  L({ type: 'fork-context-ref', agentId: AGENT.slice(1), parentSessionId: SESSION, parentLastUuid: 'p1', contextLength: 10 }),
  L({ type: 'assistant', uuid: 'p2', isSidechain: true, timestamp: at(50), message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_fork_call', name: 'Agent', input: {} }] } }),
]
/** The later row's shape: a coordinator's message, `isMeta` with an origin. */
const coordinator = (uuid: string, ms: number) => L({ type: 'user', uuid, timestamp: at(ms), isMeta: true, origin: { kind: 'coordinator' }, message: { role: 'user', content: 'The coordinator sent a message while you were working: [placeholder]' } })
const answer = (uuid: string, ms: number) => L({ type: 'assistant', uuid, timestamp: at(ms), message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${uuid}`, name: 'Read', input: {} }] } })
const done = (uuid: string, ms: number) => L({ type: 'assistant', uuid, timestamp: at(ms), message: { role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Placeholder answer' }] } })
const result = (uuid: string, ms: number) => L({ type: 'user', uuid, timestamp: at(ms), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t-${uuid}`, content: 'x'.repeat(100 * 1024) }] } })
const bulk = (from: number, n: number) => Array.from({ length: n }, (_, i) => [answer(`b${from + i}`, from + i * 10), result(`b${from + i}`, from + i * 10 + 5)]).flat()

function write(child: string[]) {
  fs.writeFileSync(path.join(root, SLUG, `${SESSION}.jsonl`), L({
    type: 'user', timestamp: at(0), uuid: 'l1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: LAUNCH, content: '[text:10]' }] },
    toolUseResult: { status: 'async_launched', agentId: AGENT, description: 'Fork' },
  }) + '\n')
  fs.writeFileSync(path.join(subagents, `agent-${AGENT}.meta.json`), L({ agentType: 'fork', description: 'Fork', toolUseId: LAUNCH }))
  fs.writeFileSync(file, child.join('\n') + '\n')
}
const whole = (child: string[]) => activityFromFacts(foldAgentEntries(emptyAgentFacts(true), child.map((l) => JSON.parse(l))))
async function read(files?: WatcherFiles) {
  const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, new QuestStore(), files)
  const r = await w.read()
  w.dispose()
  return r.mercs.find((m) => m.agentId === AGENT)
}

describe('a forked helper\'s launch', () => {
  it('is a delivery, in the row it shares with the fork call\'s result', () => {
    expect(isWake(JSON.parse(forkLaunch('f3')))).toBe(true)
    // A plain tool result is still not one.
    expect(isWake(JSON.parse(result('r1', 1)))).toBe(false)
  })

  it('read cold from its tail, the coordinator\'s delivery is a later attempt, named by its own uuid, as a whole read names it', async () => {
    const child = [...forkHead(), forkLaunch('24115ff7'), answer('a4', 200), done('d1', 300), coordinator('6c35c40c', 1_000), ...bulk(2_000, 4), done('z', 9_000)]
    write(child)
    expect(fs.statSync(file).size).toBeGreaterThan(TAIL_BYTES)
    expect(whole(child).firstWakeId).toBe('24115ff7')
    expect(whole(child).laterWakeId).toBe('6c35c40c')
    expect((await read())?.attempt).toBe('uuid:6c35c40c')
  })

  it('on its first attempt it is named by its launch row (round 12: never its launch call)', async () => {
    write([...forkHead(), forkLaunch('24115ff7'), ...bulk(1_000, 4), done('z', 9_000)])
    expect((await read())?.attempt).toBe('uuid:24115ff7')
  })
})

describe('no notice names an attempt', () => {
  const ev = (a: ReturnType<typeof whole>, noticeCall: string) => helperVerdict({
    teammate: false, hasOutput: true, activity: a, lastWriteMs: T0 + 9_000, agentSince: T0 - 1, launchToolUseId: LAUNCH, launchAt: T0,
    linkedToolUseIds: [RESUME],
    notices: [{ event: 'e1', status: 'completed', toolUseId: noticeCall, at: T0 + 10_000, interim: false, orphan: false }],
  } as never)

  it('a completion notice for the resume call leaves the first attempt its launch name', () => {
    const a = whole([...forkHead(), forkLaunch('24115ff7'), done('d1', 300)])
    expect(ev(a, RESUME).attempt).toBe('uuid:24115ff7')
    expect(ev(a, LAUNCH).attempt).toBe('uuid:24115ff7')
  })

  it('a later delivery keeps its uuid whichever call the notice names', () => {
    const a = whole([...forkHead(), forkLaunch('24115ff7'), done('d1', 300), coordinator('6c35c40c', 1_000), done('d2', 2_000)])
    expect(ev(a, RESUME).attempt).toBe('uuid:6c35c40c')
    expect(ev(a, LAUNCH).attempt).toBe('uuid:6c35c40c')
  })
})

describe('rewritten in place while the cold read scans what precedes the tail', () => {
  /** The record, and a twin of the same length whose head says another thing (another first delivery). */
  const record = (first: string) => [...forkHead(), forkLaunch(first), done('d1', 300), coordinator('w-later', 1_000), ...bulk(2_000, 4), done('z', 9_000)]
  /** A seam that rewrites the file in place (same inode) on the first `times` reads from its start. */
  const rewriting = (times: number): WatcherFiles => {
    let n = 0
    const a = record('aaaaaaaa').join('\n') + '\n'
    const b = record('bbbbbbbb').join('\n') + '\n'
    return {
      ...diskFiles,
      readRange: async (f, start, end) => {
        if (f === file && start === 0 && n < times) {
          n += 1
          const ino = fs.statSync(file).ino
          fs.writeFileSync(file, n % 2 ? b : a)
          expect(fs.statSync(file).ino).toBe(ino)
        }
        return diskFiles.readRange(f, start, end)
      },
    }
  }

  it('a rewrite during the scan is seen, the read redone, and the result is the file as it stands', async () => {
    write(record('aaaaaaaa'))
    const m = await read(rewriting(1))
    expect(m?.attempt).toBe('uuid:w-later')
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, new QuestStore(), rewriting(1)) as unknown as { recoverChild(f: string, s: unknown): Promise<{ facts: { firstWake: { uuid: string } | null } }> }
    write(record('aaaaaaaa'))
    const c = await w.recoverChild(file, null)
    // The first scan saw "bbbbbbbb"'s file mid-read; the redo reads one file throughout.
    expect(c.facts.firstWake?.uuid).toBe(fs.readFileSync(file, 'utf8').includes('"uuid":"bbbbbbbb"') ? 'bbbbbbbb' : 'aaaaaaaa')
  })

  it('rewritten under every try: an error, and the row\'s attempt is not known (no CLEAR, no RESULT)', async () => {
    write(record('aaaaaaaa'))
    const w = new SessionWatcher(SESSION, SLUG, () => {}, root, null, new QuestStore(), rewriting(1_000)) as unknown as { recoverChild(f: string, s: unknown): Promise<unknown> }
    await expect(w.recoverChild(file, null)).rejects.toMatchObject({ code: 'ECHANGED' })
    write(record('aaaaaaaa'))
    const m = await read(rewriting(1_000))
    expect(m).toBeDefined()
    expect(m!.attempt ?? null).toBeNull()
  })
})
