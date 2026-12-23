/**
 * End-to-end test of the watcher against REAL files on disk.
 *
 * The unit tests prove each parser in isolation; this proves the assembled pipeline
 * - transcript + subagents dir -> the rows the rail actually renders. It writes a
 * genuine Claude-Code-shaped session tree into a temp dir, using entry shapes taken
 * verbatim from real transcripts.
 */

import { newRecord } from '@core/quests'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { MERC_RECONCILE_MS, SessionWatcher, readTail, readHead, discoverSessions, discoverProjects, projectsRoot, projectsRootFor, scanTaskNotices } from '../src/main/watcher'
const STRANDED_AFTER_MS = 60_000
const ABANDONED_TOOL_AFTER_MS = 30 * 60_000
import { TAIL_BYTES } from '../src/core/transcript'
import { isRunning, mercWord } from '../src/core/subagents'

const SESSION = '710af846-e0bf-4bca-87a7-98bb8ed693b4'
const SLUG = '-Users-test-projects-app'

let root: string
/**
 * A REAL directory on disk. Project discovery refuses a cwd that no longer exists -
 * you cannot start a session in a deleted folder - so the fixture has to be real.
 */
let CWD: string
let sessionDir: string
let subagentsDir: string

const line = (o: unknown) => JSON.stringify(o) + '\n'

function assistant(opts: { model?: string; ctx?: number; stop?: string; tool?: string; out?: number }) {
  const content: unknown[] = opts.tool
    ? [{ type: 'tool_use', name: opts.tool, id: 't1', input: {} }]
    : [{ type: 'text', text: 'ok' }]
  return line({
    type: 'assistant',
    cwd: CWD,
    message: {
      model: opts.model ?? 'claude-opus-5',
      stop_reason: opts.stop ?? 'end_turn',
      content,
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: opts.ctx ?? 0,
        output_tokens: opts.out ?? 100,
      },
    },
  })
}

beforeEach(async () => {
  root = await fsp.mkdtemp(path.join(os.tmpdir(), 'harnes-test-'))
  CWD = path.join(root, 'workspace')
  await fsp.mkdir(CWD, { recursive: true })
  const projectDir = path.join(root, SLUG)
  sessionDir = path.join(projectDir, SESSION)
  subagentsDir = path.join(sessionDir, 'subagents')
  await fsp.mkdir(projectDir, { recursive: true })
})

afterEach(async () => {
  await fsp.rm(root, { recursive: true, force: true }).catch(() => {})
})

async function writeTranscript(...lines: string[]): Promise<void> {
  await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), lines.join(''))
}

async function writeAgent(
  agentId: string,
  meta: Record<string, unknown>,
  transcriptLines: string[] = [],
): Promise<void> {
  await fsp.mkdir(subagentsDir, { recursive: true })
  await fsp.writeFile(path.join(subagentsDir, `agent-${agentId}.meta.json`), JSON.stringify(meta))
  if (transcriptLines.length > 0) {
    await fsp.writeFile(path.join(subagentsDir, `agent-${agentId}.jsonl`), transcriptLines.join(''))
  }
}

/** Backdate a subagent file, because silence is only silence with a clock behind it. */
async function age(name: string, byMs: number): Promise<void> {
  const file = path.join(subagentsDir, name)
  const when = new Date(Date.now() - byMs)
  await fsp.utimes(file, when, when)
}

function watcher(): SessionWatcher {
  return new SessionWatcher(SESSION, SLUG, () => {}, root)
}

describe('readTail / readHead against real files', () => {
  it('reads the tail and drops the partial leading line', async () => {
    const file = path.join(root, 'big.jsonl')
    await fsp.writeFile(file, 'AAAAAAAA\nBBBBBBBB\nCCCCCCCC\n')
    expect(await readTail(file, 12)).toBe('CCCCCCCC\n')
  })

  it('returns the whole file when it is smaller than the window', async () => {
    const file = path.join(root, 'small.jsonl')
    await fsp.writeFile(file, 'only\n')
    expect(await readTail(file, 1024)).toBe('only\n')
  })

  it('returns empty for a file that does not exist rather than throwing', async () => {
    expect(await readTail(path.join(root, 'nope.jsonl'))).toBe('')
    expect(await readHead(path.join(root, 'nope.jsonl'))).toBe('')
  })
})

describe('SessionWatcher.read - the assembled pipeline', () => {
  it('reads title, model and context off a real transcript', async () => {
    await writeTranscript(
      line({ type: 'ai-title', aiTitle: 'Port the party rail', sessionId: SESSION }),
      assistant({ ctx: 40_000 }),
      assistant({ ctx: 99_998 }),
    )

    const r = await watcher().read()
    expect(r.title).toBe('Port the party rail')
    expect(r.model).toBe('claude-opus-5')
    expect(r.contextUsed).toBe(100_000)
    expect(r.contextWindow).toBe(200_000)
    expect(r.contextInferred).toBe(true)
  })

  it('finds the title even when it is far above the tail window', async () => {
    // The exact reason a separate head read exists.
    const filler = Array.from({ length: 4000 }, () => assistant({ ctx: 1 })).join('')
    await writeTranscript(line({ type: 'ai-title', aiTitle: 'Buried title', sessionId: SESSION }), filler)
    expect((await watcher().read()).title).toBe('Buried title')
  })

  it('self-corrects the window when the session proves to be 1M', async () => {
    await writeTranscript(assistant({ ctx: 420_719 }))
    const r = await watcher().read()
    expect(r.contextWindow).toBe(1_000_000)
  })

  it('calibrates the window off an auto-compact boundary', async () => {
    await writeTranscript(
      line({
        type: 'system',
        subtype: 'compact_boundary',
        compactMetadata: { trigger: 'auto', preTokens: 156_773 },
      }),
      assistant({ ctx: 20_000 }),
    )
    const r = await watcher().read()
    expect(r.contextWindow).toBe(200_000)
    expect(r.contextInferred).toBe(false)
  })

  it('returns no mercs when the session has summoned nobody', async () => {
    await writeTranscript(assistant({ ctx: 1000 }))
    expect((await watcher().read()).mercs).toEqual([])
  })

  it('counts completed turns for the TASKS counter', async () => {
    await writeTranscript(
      assistant({ stop: 'end_turn' }),
      assistant({ stop: 'tool_use', tool: 'Read' }),
      assistant({ stop: 'end_turn' }),
    )
    expect((await watcher().read()).tasksCompleted).toBe(2)
  })
})

describe('SessionWatcher - mercenaries end to end', () => {
  it('shows a summoned agent that has produced nothing as JOINED', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('aretro-design-3be36b919b82d6db', {
      agentType: 'general-purpose',
      description: 'Research the NES UI language',
      spawnDepth: 1,
    })

    const mercs = (await watcher().read()).mercs
    expect(mercs).toHaveLength(1)
    expect(mercs[0]!.state).toBe('joined')
    expect(mercs[0]!.label).toBe('Research the NES UI language')
  })

  it('shows a producing agent as WORKING with its live tool call', async () => {
    await writeTranscript(assistant({}))
    await writeAgent(
      'aretro-design-3be36b919b82d6db',
      { agentType: 'general-purpose', description: 'Research the NES UI language' },
      [assistant({ stop: 'tool_use', tool: 'WebFetch', out: 500 })],
    )

    const m = (await watcher().read()).mercs[0]!
    expect(m.state).toBe('working')
    expect(m.currentTool).toBe('WebFetch')
    expect(m.tokens).toBeGreaterThan(0)
  })

  it('PAYS a spawn once the parent transcript announces it, and finds the report', async () => {
    const agentId = 'ac173709894572e30'
    await writeTranscript(
      assistant({}),
      line({
        type: 'queue-operation',
        operation: 'enqueue',
        timestamp: new Date().toISOString(),
        content:
          `<task-notification>\n<task-id>${agentId}</task-id>\n` +
          `<output-file>/tmp/tasks/${agentId}.output</output-file>\n<status>completed</status>\n</task-notification>`,
      }),
    )
    await writeAgent(agentId, { agentType: 'general-purpose', description: 'Map the old tool: keep / drop' }, [
      assistant({ stop: 'tool_use', tool: 'Grep' }),
    ])

    const m = (await watcher().read()).mercs[0]!
    expect(m.state).toBe('paid')
    expect(m.hasReport).toBe(true)
    // The live tool line is dropped once it is no longer working.
    expect(m.currentTool).toBeNull()
  })

  it('a TEAMMATE that came to rest is IDLE: between jobs, not busy, never DONE', async () => {
    // Teammates never announce themselves. Its end_turn means it waits for the
    // lead's next message, so it is IDLE, not finished work.
    await writeTranscript(assistant({}))
    await writeAgent(
      'anotion-vole-7ccf1ab0a93a6258',
      {
        agentType: 'notion-vole',
        description: 'Mine Notion for Quantum VRF',
        name: 'notion-vole',
        taskKind: 'in_process_teammate',
        teamName: 'session-x',
        color: 'yellow',
        model: 'claude-opus-5',
      },
      [assistant({ stop: 'end_turn' })],
    )

    const m = (await watcher().read()).mercs[0]!
    expect(m.state).toBe('working')
    expect(m.outcome?.state).toBe('idle')
    expect(isRunning(m)).toBe(false)
    expect(mercWord(m)).toBe('IDLE')
    // It has said something: its last words are its report so far.
    expect(m.hasReport).toBe(true)
  })

  it('is DONE the moment it hands its answer back, with no notice and no clock', async () => {
    // Half the mercs on a real board end with a SubagentHandback CALL. By the
    // stop-reason rule alone that is mid-tool, and it stayed WORKING for half an hour.
    await writeTranscript(assistant({}))
    const agentId = 'a0123456789abcdef'
    await writeAgent(agentId, { agentType: 'general-purpose', description: 'v04 editor' }, [
      line({ type: 'user', cwd: CWD, message: { role: 'user', content: 'Edit pages one to four in the house voice.' } }),
      line({
        type: 'assistant',
        cwd: CWD,
        message: {
          model: 'claude-opus-5',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', name: 'SubagentHandback', id: 'h1', input: { message: 'Edited all four pages.' } }],
          usage: { input_tokens: 2, output_tokens: 5 },
        },
      }),
    ])
    // THE CALL ALONE IS NOT A HANDBACK: still at work.
    expect((await watcher().read()).mercs[0]!.state).toBe('working')
    // Its successful result is.
    await fsp.appendFile(path.join(subagentsDir, `agent-${agentId}.jsonl`), line({
      type: 'user', cwd: CWD, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'h1', content: 'ok' }] }, toolUseResult: { success: true, message: 'Report delivered to your caller.' },
    }))
    const w = watcher()
    const m = (await w.read()).mercs[0]!
    expect(m.state).toBe('paid')
    expect(m.hasReport).toBe(true)
    const report = await w.readReport('0123456789abcdef')
    expect(report.text).toBe('Edited all four pages.')
    expect(report.asked).toBe('Edit pages one to four in the house voice.')
    expect(report.file).toMatch(/agent-a0123456789abcdef\.jsonl$/)
  })

  it('is DONE when its meta says finished', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('afedcba9876543210', { agentType: 'g', description: 'x', finished: true }, [assistant({ stop: 'tool_use', tool: 'Bash' })])
    expect((await watcher().read()).mercs[0]!.state).toBe('paid')
  })

  describe('a spawn the parent RESUMED after announcing it', () => {
    // Shapes from a real record: the merc hands back, the parent's notice is
    // enqueued a moment later, then the parent sends it more work and it runs
    // again in the same file. The old set-of-ever-announced kept it DONE.
    const agentId = 'a3000000000000001'
    const T0 = Date.now() - 10 * 60_000
    const iso = (ms: number) => new Date(ms).toISOString()
    const notice = (at: number, operation = 'enqueue') => line({
      type: 'queue-operation', operation, timestamp: iso(at),
      content: `<task-notification>\n<task-id>${agentId}</task-id>\n<output-file>/tmp/tasks/${agentId}.output</output-file>\n<status>completed</status>\n</task-notification>`,
    })
    const said = (at: number, content: unknown[], stop: string | null) => line({
      type: 'assistant', cwd: CWD, timestamp: iso(at),
      message: { model: 'claude-opus-5', stop_reason: stop, content, usage: { input_tokens: 1, output_tokens: 1 } },
    })
    const handback = (at: number, message: string) =>
      said(at, [{ type: 'tool_use', name: 'SubagentHandback', id: `h${at}`, input: { message } }], 'tool_use')
    const result = (at: number, of = 'x') => line({ type: 'user', timestamp: iso(at), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: of, content: 'ok' }] }, toolUseResult: { success: true } })
    const prompt = (at: number, text: string) => line({ type: 'user', timestamp: iso(at), message: { role: 'user', content: text } })
    const firstRun = [prompt(T0 - 60_000, 'Fix the tile.'), handback(T0 - 800, 'First run done.'), result(T0 + 30)]

    it('is WORKING again while the resumed run writes', async () => {
      await writeTranscript(assistant({}), notice(T0), notice(T0 + 4_000, 'remove'))
      await writeAgent(agentId, { agentType: 'coder', description: 'Fix the tile' }, [
        ...firstRun, prompt(T0 + 38_000, 'One regression found.'), said(T0 + 46_000, [{ type: 'tool_use', name: 'Bash', id: 'b', input: {} }], 'tool_use'),
      ])
      const m = (await watcher().read()).mercs[0]!
      expect(m.state).toBe('working')
      expect(m.currentTool).toBe('Bash')
      expect(m.finishedAt).toBeNull()
    })

    it('is WORKING from the resume message itself, before the first answer lands', async () => {
      // The newest assistant entry is still the first run's handback; it must
      // not read as this run's.
      await writeTranscript(assistant({}), notice(T0))
      await writeAgent(agentId, { agentType: 'coder', description: 'Fix the tile' }, [...firstRun, prompt(T0 + 38_000, 'One regression found.')])
      expect((await watcher().read()).mercs[0]!.state).toBe('working')
    })

    it('a remove written after the resume does not end it again', async () => {
      // The parent can take hours to consume a notice; its remove is not a new stop.
      await writeTranscript(assistant({}), notice(T0), notice(T0 + 120_000, 'remove'))
      await writeAgent(agentId, { agentType: 'coder', description: 'Fix the tile' }, [
        ...firstRun, prompt(T0 + 38_000, 'More.'), said(T0 + 46_000, [{ type: 'tool_use', name: 'Bash', id: 'b', input: {} }], 'tool_use'),
      ])
      expect((await watcher().read()).mercs[0]!.state).toBe('working')
    })

    it('a stale finished flag from the first run does not end it either', async () => {
      // No notice here, so the flag is the only thing that could end it.
      await writeTranscript(assistant({}))
      await writeAgent(agentId, { agentType: 'coder', description: 'Fix the tile', finished: true }, [
        ...firstRun, prompt(T0 + 38_000, 'More.'), said(T0 + 46_000, [{ type: 'tool_use', name: 'Bash', id: 'b', input: {} }], 'tool_use'),
      ])
      const meta = path.join(subagentsDir, `agent-${agentId}.meta.json`)
      await fsp.utimes(meta, new Date(T0 + 1_000), new Date(T0 + 1_000))
      expect((await watcher().read()).mercs[0]!.state).toBe('working')
    })

    it('is DONE again once the second run is announced, with the second report', async () => {
      const w = watcher()
      await writeTranscript(assistant({}), notice(T0))
      await writeAgent(agentId, { agentType: 'coder', description: 'Fix the tile' }, [
        ...firstRun, prompt(T0 + 38_000, 'More.'), said(T0 + 46_000, [{ type: 'tool_use', name: 'Bash', id: 'b', input: {} }], 'tool_use'),
      ])
      expect((await w.read()).mercs[0]!.state).toBe('working')

      await writeTranscript(assistant({}), notice(T0), notice(T0 + 200_000))
      await writeAgent(agentId, { agentType: 'coder', description: 'Fix the tile' }, [
        ...firstRun, prompt(T0 + 38_000, 'More.'), said(T0 + 46_000, [{ type: 'tool_use', name: 'Bash', id: 'b', input: {} }], 'tool_use'),
        result(T0 + 60_000), handback(T0 + 199_000, 'Second run done.'), result(T0 + 200_030, `h${T0 + 199_000}`),
      ])
      const m = (await w.read()).mercs[0]!
      expect(m.state).toBe('paid')
      expect(m.finishedAt).not.toBeNull()
      expect((await w.readReport(agentId.slice(1))).text).toBe('Second run done.')
    })

    it('one announced and never resumed stays DONE', async () => {
      await writeTranscript(assistant({}), notice(T0))
      await writeAgent(agentId, { agentType: 'coder', description: 'Fix the tile' }, firstRun)
      expect((await watcher().read()).mercs[0]!.state).toBe('paid')
    })
  })

  it('keeps a mid-turn teammate WORKING', async () => {
    await writeTranscript(assistant({}))
    await writeAgent(
      'anotion-vole-7ccf1ab0a93a6258',
      { agentType: 'x', description: 'Mine Notion', taskKind: 'in_process_teammate' },
      [assistant({ stop: 'tool_use', tool: 'Read' })],
    )
    expect((await watcher().read()).mercs[0]!.state).toBe('working')
  })

  it('orders live work ahead of finished work', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('adone-1111111111111111', { agentType: 'g', description: 'finished' }, [
      assistant({ stop: 'end_turn' }),
    ])
    await writeAgent('abusy-2222222222222222', { agentType: 'g', description: 'busy' }, [
      assistant({ stop: 'tool_use', tool: 'Bash' }),
    ])

    const mercs = (await watcher().read()).mercs
    expect(mercs.map((m) => m.label)).toEqual(['busy', 'finished'])
  })

  it('ignores stray files in the subagents dir', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('agood-3333333333333333', { agentType: 'g', description: 'real' })
    await fsp.writeFile(path.join(subagentsDir, '.DS_Store'), 'junk')
    await fsp.writeFile(path.join(subagentsDir, 'notes.txt'), 'junk')

    expect((await watcher().read()).mercs).toHaveLength(1)
  })

  it('survives a corrupt meta.json rather than losing the row', async () => {
    await writeTranscript(assistant({}))
    await fsp.mkdir(subagentsDir, { recursive: true })
    await fsp.writeFile(path.join(subagentsDir, 'agent-abad-4444444444444444.meta.json'), '{not json')

    const mercs = (await watcher().read()).mercs
    expect(mercs).toHaveLength(1)
    expect(mercs[0]!.label).toBe('bad') // falls back to the filename
  })

  it('still PAYS a merc whose notice scrolled out of the tail, and keeps its report', async () => {
    // The real case: a 109MB parent transcript, where every merc finished more
    // than 256KB ago lost its report link and read as still working.
    const agentId = 'ac173709894572e30'
    const filler = line({ type: 'user', message: { content: 'x'.repeat(4000) } })
    await writeTranscript(
      line({
        type: 'queue-operation',
        operation: 'enqueue',
        timestamp: new Date().toISOString(),
        content:
          `<task-notification>\n<task-id>${agentId}</task-id>\n` +
          `<output-file>/tmp/tasks/${agentId}.output</output-file>\n<status>completed</status>\n</task-notification>`,
      }),
      ...Array.from({ length: Math.ceil((TAIL_BYTES * 1.5) / filler.length) }, () => filler),
      assistant({}),
    )
    await writeAgent(agentId, { agentType: 'general-purpose', description: 'long ago' }, [
      assistant({ stop: 'tool_use', tool: 'Grep' }),
    ])

    const w = watcher()
    const m = (await w.read()).mercs[0]!
    expect(m.state).toBe('paid')
    expect(m.hasReport).toBe(true)
    expect(w.reportPathFor('c173709894572e30')).toBe(`/tmp/tasks/${agentId}.output`)
  })

  it('keeps a read merc DONE, marked read', async () => {
    const agentId = 'ac173709894572e30'
    await writeTranscript(
      assistant({}),
      line({ type: 'queue-operation', content: `<task-id>${agentId}</task-id>` }),
    )
    await writeAgent(agentId, { agentType: 'g', description: 'done thing' }, [assistant({ stop: 'end_turn' })])

    const w = watcher()
    expect((await w.read()).mercs[0]!.state).toBe('paid')
    w.markReportSeen('c173709894572e30')
    const m = (await w.read()).mercs[0]!
    expect(m.state).toBe('paid')
    expect(m.read).toBe(true)
  })

  it('remembers what was read and what was cleared across a restart', async () => {
    const agentId = 'ac173709894572e30'
    await writeTranscript(assistant({}), line({ type: 'queue-operation', content: `<task-id>${agentId}</task-id>` }))
    await writeAgent(agentId, { agentType: 'g', description: 'done thing' }, [assistant({ stop: 'end_turn' })])
    const cache = path.join(root, 'harnes-cache', 'notices')
    const first = new SessionWatcher(SESSION, SLUG, () => {}, root, cache)
    await first.read()
    first.markReportSeen('c173709894572e30')
    await new Promise((r) => setTimeout(r, 50))
    const again = new SessionWatcher(SESSION, SLUG, () => {}, root, cache)
    expect((await again.read()).mercs[0]!.read).toBe(true)
    expect(again.clearFinished()).toBe(1)
    await new Promise((r) => setTimeout(r, 50))
    const third = new SessionWatcher(SESSION, SLUG, () => {}, root, cache)
    expect((await third.read()).mercs).toEqual([])
  })
})

describe('discovery', () => {
  it('finds sessions on disk for the world map', async () => {
    await writeTranscript(assistant({}))
    const found = await discoverSessions(root)
    expect(found.map((f) => f.sessionId)).toContain(SESSION)
  })

  it('labels a level with its REAL title, not a raw session id', async () => {
    await writeTranscript(line({ type: 'ai-title', aiTitle: 'Port the party rail' }), assistant({}))
    const found = await discoverSessions(root)
    expect(found[0]!.title).toBe('Port the party rail')
  })

  it('gives a level the REAL project path, not the lossy slug decode', async () => {
    await writeTranscript(assistant({}))
    // The fixture root lives under the OS temp dir, which is normally filtered out -
    // this test is about path RECOVERY, so opt back in.
    const found = await discoverSessions(root, { includeNonProjects: true })
    expect(found[0]!.projectPath).toBe(CWD)
  })

  it('falls back to a session-id stub when there is no title', async () => {
    await writeTranscript(assistant({}))
    const found = await discoverSessions(root)
    expect(found[0]!.title).toBe(SESSION.slice(0, 8))
  })

  it('skips sessions older than the age cutoff', async () => {
    await writeTranscript(assistant({}))
    const found = await discoverSessions(root, { maxAgeMs: 1, now: Date.now() + 10_000 })
    expect(found).toHaveLength(0)
  })

  it('caps how many transcripts get a title read', async () => {
    await writeTranscript(line({ type: 'ai-title', aiTitle: 'Titled' }), assistant({}))
    const found = await discoverSessions(root, { maxTitled: 0 })
    // Past the cap the label degrades to the id stub rather than costing a read.
    expect(found[0]!.title).toBe(SESSION.slice(0, 8))
  })

  it('recovers a project real path from a transcript, since the slug is lossy', async () => {
    await writeTranscript(assistant({}))
    const projects = await discoverProjects(root, { includeNonProjects: true })
    expect(projects).toHaveLength(1)
    expect(projects[0]!.path).toBe(CWD)
    expect(projects[0]!.sessionCount).toBe(1)
  })

  it('skips OS temp roots and hidden infra dirs - nobody starts work there', async () => {
    // The picker led with a plugin's observer directory holding thousands of sessions.
    const infra = path.join(root, '.hidden-infra')
    await fsp.mkdir(infra, { recursive: true })
    const slug = '-hidden'
    await fsp.mkdir(path.join(root, slug), { recursive: true })
    await fsp.writeFile(
      path.join(root, slug, 'x.jsonl'),
      line({ type: 'assistant', cwd: infra, message: { model: 'm', usage: {} } }),
    )
    const projects = await discoverProjects(root)
    expect(projects.map((p) => p.path)).not.toContain(infra)
  })

  it('can be told to include them anyway', async () => {
    const infra = path.join(root, '.hidden-infra')
    await fsp.mkdir(infra, { recursive: true })
    const slug = '-hidden'
    await fsp.mkdir(path.join(root, slug), { recursive: true })
    await fsp.writeFile(
      path.join(root, slug, 'x.jsonl'),
      line({ type: 'assistant', cwd: infra, message: { model: 'm', usage: {} } }),
    )
    const projects = await discoverProjects(root, { includeNonProjects: true })
    expect(projects.map((p) => p.path)).toContain(infra)
  })

  it('skips a project whose directory has since been deleted', async () => {
    await writeTranscript(assistant({}))
    await fsp.rm(CWD, { recursive: true, force: true })
    expect(await discoverProjects(root, { includeNonProjects: true })).toHaveLength(0)
  })

  it('skips a project whose transcripts carry no cwd - it cannot be launched', async () => {
    await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), line({ type: 'user' }))
    expect(await discoverProjects(root, { includeNonProjects: true })).toHaveLength(0)
  })

  it('reads the next newest session when the newest names no folder in its head', async () => {
    // Older session: has the cwd. Newest: opening lines past 32KB, no cwd in reach.
    const older = path.join(root, SLUG, 'older.jsonl')
    await fsp.writeFile(older, assistant({}))
    const past = new Date(Date.now() - 60_000)
    await fsp.utimes(older, past, past)
    await fsp.writeFile(path.join(root, SLUG, `${SESSION}.jsonl`), line({ type: 'user', pad: 'x'.repeat(40 * 1024) }))
    const projects = await discoverProjects(root, { includeNonProjects: true })
    expect(projects.map((p) => p.path)).toEqual([CWD])
    // Last used is still the newest file's time.
    expect(projects[0]!.lastUsedMs).toBeGreaterThan(past.getTime())
  })

  it('returns empty for a missing root rather than throwing', async () => {
    expect(await discoverSessions(path.join(root, 'nope'))).toEqual([])
    expect(await discoverProjects(path.join(root, 'nope'))).toEqual([])
  })
})

describe('SessionWatcher lifecycle', () => {
  it('starts and disposes cleanly even when subagents/ never existed', async () => {
    await writeTranscript(assistant({}))
    const w = watcher()
    expect(() => w.start()).not.toThrow()
    expect(() => w.dispose()).not.toThrow()
    expect(() => w.dispose()).not.toThrow() // idempotent
  })

  it('picks up a subagents dir created AFTER the watcher started', async () => {
    // subagents/ is created lazily; the watcher must re-arm rather than stay blind.
    await writeTranscript(assistant({}))
    const w = watcher()
    w.start()
    expect((await w.read()).mercs).toEqual([])

    await writeAgent('alate-5555555555555555', { agentType: 'g', description: 'arrived late' })
    expect((await w.read()).mercs).toHaveLength(1)
    w.dispose()
  })

  it('lets a statusline reading override inference', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const w = watcher()
    await w.read()
    w.observeStatusline(25, 1_000_000)
    const r = await w.read()
    expect(r.contextWindow).toBe(1_000_000)
    expect(r.contextInferred).toBe(false)
  })
})

describe('the projects tree harNES actually reads', () => {
  it('uses a real Claude Code layout', () => {
    // Guards the path shape the whole watcher depends on.
    expect(fs.existsSync(path.join(root, SLUG))).toBe(true)
    expect(path.basename(subagentsDir)).toBe('subagents')
    expect(path.dirname(subagentsDir)).toBe(sessionDir)
  })
})


describe('projectsRoot', () => {
  /**
   * The regression this locks down cost a whole restore: the rail read
   * CLAUDE_CONFIG_DIR while core/env.ts strips it from every pane harNES spawns, so
   * launching from a shell that exports one (some tools set one for good) made
   * the rail look in a tree its own panes never wrote to. The party came up empty
   * and a saved layout could not be restored, because none of its sessions appeared
   * to exist.
   */
  it('ignores an inherited CLAUDE_CONFIG_DIR - the panes do too', () => {
    const before = process.env['CLAUDE_CONFIG_DIR']
    try {
      process.env['CLAUDE_CONFIG_DIR'] = '/somewhere/else/profile'
      expect(projectsRoot()).toBe(path.join(os.homedir(), '.claude', 'projects'))
    } finally {
      if (before === undefined) delete process.env['CLAUDE_CONFIG_DIR']
      else process.env['CLAUDE_CONFIG_DIR'] = before
    }
  })
})

describe('SessionWatcher.read - change gating', () => {
  it('returns the same reading object while nothing on disk has moved', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('aretro-design-3be36b919b82d6db', { agentType: 'general-purpose', description: 'x' }, [
      assistant({ stop: 'tool_use', tool: 'WebFetch', out: 500 }),
    ])
    const w = watcher()
    const a = await w.read()
    const b = await w.read()
    expect(b).toBe(a)
  })

  it('re-reads when the transcript grows', async () => {
    await writeTranscript(assistant({}))
    const w = watcher()
    const a = await w.read()
    await writeTranscript(assistant({}), assistant({ out: 999 }))
    const b = await w.read()
    expect(b).not.toBe(a)
    expect(b.tasksCompleted).toBeGreaterThan(a.tasksCompleted)
  })

  it('re-reads when a merc file changes, and only that merc is rebuilt', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('aretro-design-3be36b919b82d6db', { agentType: 'general-purpose', description: 'one' }, [
      assistant({ stop: 'tool_use', tool: 'WebFetch', out: 500 }),
    ])
    await writeAgent('bretro-design-cc499b04e8d629ee', { agentType: 'general-purpose', description: 'two' }, [
      assistant({ stop: 'tool_use', tool: 'Grep', out: 100 }),
    ])
    const w = watcher()
    const a = await w.read()
    const untouched = a.mercs.find((m) => m.label === 'two')!
    await writeAgent('aretro-design-3be36b919b82d6db', { agentType: 'general-purpose', description: 'one' }, [
      assistant({ stop: 'tool_use', tool: 'Read', out: 900 }),
    ])
    const b = await w.read()
    expect(b).not.toBe(a)
    expect(b.mercs.find((m) => m.label === 'one')!.currentTool).toBe('Read')
    expect(b.mercs.find((m) => m.label === 'two')).toBe(untouched)
  })

  it('re-reads after a report is marked seen, with no disk change', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('aretro-design-3be36b919b82d6db', { agentType: 'general-purpose', description: 'x' })
    const w = watcher()
    const a = await w.read()
    w.markReportSeen('3be36b919b82d6db')
    expect(await w.read()).not.toBe(a)
  })

  it('re-reads after the statusline reports exact context', async () => {
    await writeTranscript(assistant({}))
    const w = watcher()
    const a = await w.read()
    w.observeStatusline(40, 200_000)
    const b = await w.read()
    expect(b).not.toBe(a)
    expect(b.contextInferred).toBe(false)
  })
})

describe('SessionWatcher - a merc that can never finish itself', () => {
  /**
   * The bug this pins, from a real session: a subagent delivered its report on
   * the 7th, its last entry carried no stop_reason, and the quest log still
   * showed it WORKING four days later - with 42 DONE rows beneath it that it
   * was the only thing keeping company.
   */
  it('does NOT rest a merc whose final text never recorded a stop_reason: silence is not an end', async () => {
    // A quiet record proves nothing. A spawn ends by its notice, a
    // teammate by its idle message; until one comes, it is at work.
    await writeTranscript(assistant({}))
    await writeAgent('aref-web3-309ce7c618ee9f4d', { agentType: 'ref-web3', description: 'Find good web3 builder references' }, [
      assistant({ stop: 'tool_use', tool: 'WebFetch' }),
      line({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } }),
      // The report, written as text, with the end of the turn never appended.
      line({ type: 'assistant', cwd: CWD, message: { model: 'claude-opus-5', content: [{ type: 'text', text: 'Report written.' }], usage: { output_tokens: 3 } } }),
    ])
    await age(`agent-aref-web3-309ce7c618ee9f4d.jsonl`, 4 * 24 * 3600_000)
    expect((await watcher().read()).mercs[0]!.state).toBe('working')
  })

  /**
   * Seen live: a merc at work read STARTING, because the tail it was
   * read from held only a few oversized lines (a big tool result and the like)
   * and no assistant entry, which is how a merc that has not answered looks.
   */
  it('a merc whose tail is all oversized lines is WORKING, not STARTING', async () => {
    await writeTranscript(assistant({}))
    const big = (n: number) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: `t${n}`, content: 'x'.repeat(TAIL_BYTES / 2 + 1000) }] } })
    await writeAgent('abig-5555555555555555', { agentType: 'g', description: 'Machine concept' }, [
      line({ type: 'user', message: { content: 'Build the machine concept' } }),
      assistant({ stop: 'tool_use', tool: 'Read' }),
      big(1),
      big(2),
      big(3),
    ])
    const w = watcher()
    expect((await w.read()).mercs[0]!.state).toBe('working')
    // A merc that never answered is still STARTING.
    await writeAgent('anew-6666666666666666', { agentType: 'g', description: 'Fresh' }, [line({ type: 'user', message: { content: 'Go' } })])
    const m = (await w.read()).mercs.find((x) => x.agentId.includes('6666'))!
    expect(m.state).toBe('joined')
  })

  it('keeps a merc mid-tool WORKING while the tool could still be running', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('abusy-3333333333333333', { agentType: 'g', description: 'building' }, [
      assistant({ stop: 'tool_use', tool: 'Bash' }),
    ])
    await age('agent-abusy-3333333333333333.jsonl', 10 * STRANDED_AFTER_MS)
    expect((await watcher().read()).mercs[0]!.state).toBe('working')
  })

  it('keeps a merc whose tool call never came back at work, however long: only its process ending can stop it', async () => {
    await writeTranscript(assistant({}))
    await writeAgent('adead-4444444444444444', { agentType: 'g', description: 'killed mid-tool' }, [
      assistant({ stop: 'tool_use', tool: 'Bash' }),
    ])
    await age('agent-adead-4444444444444444.jsonl', ABANDONED_TOOL_AFTER_MS * 20)
    expect((await watcher().read()).mercs[0]!.state).toBe('working')
    // The pane's agent process started after it was last written: its process is gone.
    const w = watcher()
    w.setAgentRun(Date.now() - 1000)
    const m = (await w.read()).mercs[0]!
    expect(m.state).toBe('left')
    expect(m.stopped?.by).toBe('session')
  })
})

describe('SessionWatcher.clearFinished - sweeping the quest log', () => {
  /** One finished quest and one still running, as a long session always has. */
  async function twoQuests(): Promise<SessionWatcher> {
    await writeTranscript(assistant({}))
    await writeAgent('adone-1111111111111111', { agentType: 'g', description: 'finished' }, [
      assistant({ stop: 'end_turn' }),
    ])
    await writeAgent('abusy-2222222222222222', { agentType: 'g', description: 'running' }, [
      assistant({ stop: 'tool_use', tool: 'Read' }),
    ])
    const w = watcher()
    await w.read() // The sweep works off what the log currently holds.
    return w
  }

  it('takes the finished quests and leaves the running ones', async () => {
    const w = await twoQuests()
    expect(w.clearFinished()).toBe(1)
    const mercs = (await w.read()).mercs
    expect(mercs.map((m) => m.label)).toEqual(['running'])
  })

  it('has nothing left to take on a second sweep', async () => {
    const w = await twoQuests()
    expect(w.clearFinished()).toBe(1)
    await w.read()
    expect(w.clearFinished()).toBe(0)
  })

  it('leaves the files alone - clearing hides a quest, it does not delete it', async () => {
    const w = await twoQuests()
    w.clearFinished()
    await w.read()
    expect(fs.existsSync(path.join(subagentsDir, 'agent-adone-1111111111111111.meta.json'))).toBe(true)
  })

  it('brings a cleared agent back when it writes again - that is new work', async () => {
    const w = await twoQuests()
    w.clearFinished()
    expect((await w.read()).mercs.map((m) => m.label)).toEqual(['running'])

    await fsp.appendFile(
      path.join(subagentsDir, 'agent-adone-1111111111111111.jsonl'),
      assistant({ stop: 'tool_use', tool: 'Bash' }),
    )
    const mercs = (await w.read()).mercs
    expect(mercs.map((m) => m.label).sort()).toEqual(['finished', 'running'])
  })
})

/**
 * AN ACCOUNT PANE'S TRANSCRIPTS LIVE IN ITS PROFILE.
 *
 * A pane on a named account runs under its own CLAUDE_CONFIG_DIR, so Claude
 * writes `<profile>/projects/<slug>/<id>.jsonl` - and the watcher was built
 * against ~/.claude/projects regardless. Every account pane was therefore read
 * from a file that never exists: no turns, no mercenaries, no title, and a
 * Summons duo whose implementer finished and was never heard.
 */
describe('projectsRootFor', () => {
  it('is the default tree for a pane on the default login', () => {
    expect(projectsRootFor(null)).toBe(projectsRoot())
  })

  it('is inside the profile for a pane on a named account', () => {
    expect(projectsRootFor('/h/.harnes/profiles/test')).toBe('/h/.harnes/profiles/test/projects')
  })

  it('points a watcher at the file an account pane actually writes', () => {
    const w = new SessionWatcher('abc', '-w', () => {}, projectsRootFor('/h/.harnes/profiles/test'))
    expect(w.transcriptPath).toBe('/h/.harnes/profiles/test/projects/-w/abc.jsonl')
  })
})

describe('SessionWatcher - a context figure costs no re-read', () => {
  const opens = () => vi.spyOn(fsp, 'open')
  afterEach(() => vi.restoreAllMocks())

  it('the same figure again is the same reading, with no file opened', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const w = watcher()
    await w.read()
    w.observeScreenPercent(41)
    const a = await w.read()
    const open = opens()
    w.observeScreenPercent(41)
    expect(await w.read()).toBe(a)
    expect(open).not.toHaveBeenCalled()
  })

  it('a new figure shows at once, still with no file opened', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const w = watcher()
    await w.read()
    w.observeScreenPercent(41)
    const a = await w.read()
    const open = opens()
    w.observeScreenPercent(55)
    const b = await w.read()
    expect(b).not.toBe(a)
    expect(b.contextUsed).not.toBe(a.contextUsed)
    expect(b.title).toBe(a.title)
    expect(open).not.toHaveBeenCalled()
  })

  it('the statusline repeating costs nothing either', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const w = watcher()
    await w.read()
    w.observeStatusline(25, 1_000_000)
    const a = await w.read()
    const open = opens()
    w.observeStatusline(25, 1_000_000)
    expect(await w.read()).toBe(a)
    expect(open).not.toHaveBeenCalled()
  })

  it('the statusline outranks the transcript, even on the read after a write', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const w = watcher()
    await w.read()
    w.observeStatusline(25, 1_000_000)
    expect((await w.read()).contextUsed).toBe(250_000)
    await writeTranscript(assistant({ ctx: 100_000 }), assistant({ ctx: 110_000 }))
    expect((await w.read()).contextUsed).toBe(250_000)
  })

  it('a transcript that moved is still read', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const w = watcher()
    const a = await w.read()
    await writeTranscript(assistant({ ctx: 100_000 }), assistant({ ctx: 150_000 }))
    const b = await w.read()
    expect(b.contextUsed).toBeGreaterThan(a.contextUsed! + 40_000)
    expect(b).not.toBe(a)
  })

  it('a report read still forces a re-read, and tells the board', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const changed = vi.fn()
    const w = new SessionWatcher(SESSION, SLUG, changed, root)
    await w.read()
    // A helper on an attempt: a mark with no attempt to keep to is refused.
    w.quests.settle(SESSION, [newRecord('helper', 'k', { sessionId: SESSION, attemptId: 'a1', state: 'done', endedAt: 1 })], false)
    const open = opens()
    w.markReportSeen('k')
    expect(changed).toHaveBeenCalledTimes(1)
    await w.read()
    expect(open).toHaveBeenCalled()
  })
})

describe('SessionWatcher - a file event alone tells the board nothing', () => {
  it('does not push, since the reading has not been refreshed yet', async () => {
    await writeTranscript(assistant({ ctx: 100_000 }))
    const changed = vi.fn()
    const w = new SessionWatcher(SESSION, SLUG, changed, root)
    w.start()
    await new Promise((r) => setTimeout(r, 50))
    await writeTranscript(assistant({ ctx: 100_000 }), assistant({ ctx: 150_000 }))
    await new Promise((r) => setTimeout(r, 200))
    w.dispose()
    expect(changed).not.toHaveBeenCalled()
  })
})

describe('SessionWatcher - subagent files are not all statted every second', () => {
  afterEach(() => vi.restoreAllMocks())
  const statsOfMercs = () => {
    const spy = vi.spyOn(fsp, 'stat')
    return () => spy.mock.calls.filter(([p]) => String(p).includes('subagents/')).length
  }
  const writeOld = async (name: string, ageMs = 3_600_000) => {
    await fsp.mkdir(subagentsDir, { recursive: true })
    await fsp.writeFile(path.join(subagentsDir, name), '{}\n')
    await age(name, ageMs)
  }

  it('an old file is looked at once, not on every pass', async () => {
    await writeTranscript(assistant({}))
    await writeOld('agent-a.jsonl'); await writeOld('agent-b.jsonl')
    const w = watcher()
    await w.read()
    const count = statsOfMercs()
    await w.read(); await w.read()
    expect(count()).toBe(0)
  })
  it('a file written just now is looked at every pass', async () => {
    await writeTranscript(assistant({}))
    await fsp.mkdir(subagentsDir, { recursive: true })
    await fsp.writeFile(path.join(subagentsDir, 'agent-a.jsonl'), '{}\n')
    const w = watcher()
    await w.read()
    const count = statsOfMercs()
    await w.read(); await w.read()
    expect(count()).toBe(2)
  })
  it('an old file comes round again, in case a watch event was lost', async () => {
    await writeTranscript(assistant({}))
    await writeOld('agent-a.jsonl')
    const w = watcher()
    await w.read()
    const later = Date.now() + MERC_RECONCILE_MS + 1
    vi.spyOn(Date, 'now').mockReturnValue(later)
    const count = statsOfMercs()
    await w.read()
    expect(count()).toBe(1)
  })
  it('the folder watch naming an old file gets it looked at now', async () => {
    await writeTranscript(assistant({}))
    await writeOld('agent-a.jsonl')
    const w = watcher()
    w.start()
    await w.read()
    await new Promise((r) => setTimeout(r, 50))
    const count = statsOfMercs()
    await fsp.appendFile(path.join(subagentsDir, 'agent-a.jsonl'), '{}\n')
    await new Promise((r) => setTimeout(r, 300))
    await w.read()
    w.dispose()
    expect(count()).toBeGreaterThan(0)
  })
  it('a new file is seen, and a removed one forgotten', async () => {
    await writeTranscript(assistant({}))
    await writeOld('agent-a.jsonl')
    const w = watcher()
    const a = await w.read()
    await writeOld('agent-b.jsonl')
    const b = await w.read()
    expect(b).not.toBe(a)
    await fsp.rm(path.join(subagentsDir, 'agent-a.jsonl'))
    const c = await w.read()
    expect(c).not.toBe(b)
  })
  it('crossing a silence threshold is NOT a change: no clock decides a row', async () => {
    await writeTranscript(assistant({}))
    await writeOld('agent-a.jsonl', STRANDED_AFTER_MS - 2_000)
    const w = watcher()
    const a = await w.read()
    const later = Date.now() + ABANDONED_TOOL_AFTER_MS * 2
    vi.spyOn(Date, 'now').mockReturnValue(later)
    expect(await w.read()).toBe(a)
  })
})

describe('scanning a whole transcript for notices', () => {
  afterEach(() => vi.restoreAllMocks())
  it('hands over each matching whole line, and not the one still being written', async () => {
    const file = path.join(root, 'n.jsonl')
    await fsp.writeFile(file, 'x\n<task-notification>a\ny\n<task-notification>b\n<task-notification>c')
    const lines: string[] = []
    await scanTaskNotices(file, (l) => lines.push(l))
    // A line still being written is left for the next read, which starts where this one ended.
    expect(lines).toEqual(['<task-notification>a', '<task-notification>b'])
  })
  it('a missing file is nothing', async () => {
    const lines: string[] = []
    await scanTaskNotices(path.join(root, 'gone'), (l) => lines.push(l))
    expect(lines).toEqual([])
  })
  it('only two run at a time, and all of them finish', async () => {
    const files = await Promise.all([0, 1, 2, 3, 4].map(async (i) => {
      const f = path.join(root, `s${i}.jsonl`)
      await fsp.writeFile(f, `<task-notification>${i}\n`)
      return f
    }))
    const real = fs.createReadStream
    let open = 0, peak = 0
    vi.spyOn(fs, 'createReadStream').mockImplementation(((...a: Parameters<typeof real>) => {
      open += 1; peak = Math.max(peak, open)
      const st = real(...a)
      st.on('close', () => { open -= 1 })
      return st
    }) as never)
    const seen: string[] = []
    await Promise.all(files.map((f) => scanTaskNotices(f, (l) => seen.push(l))))
    expect(seen).toHaveLength(5)
    expect(peak).toBeLessThanOrEqual(2)
  })
})
