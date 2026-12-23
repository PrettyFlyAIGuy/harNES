/**
 * What the implementer is told about its link, and when (notices.ts): the
 * typed notices, the hook's files (linkhook.ts), the reply turn that is never
 * reviewed, the compaction re-send, and the pinned words.
 */

import { afterAll, describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSummonManager, type SummonHost, type SummonPaneView } from '../manager'
import { implementerBrief, reviewerBrief } from '../core'
import { completedTurns, reviewPrompt } from '../watch'
import { isNoticeText, noticeBody, noticeText, reviewerLine, stateBriefing, statusLine, type LinkFacts } from '../notices'
import { createLinkHookStore, hookScript, hooksJson, linkRoot, type LinkStatus } from '../linkhook'
import type { WorkspaceSnapshot } from '../workspace'

const J = (o: unknown) => JSON.stringify(o)
let uuid = 0
const claudeTurn = (text: string) => J({ type: 'assistant', uuid: `u${++uuid}`, timestamp: new Date(10_000 + uuid).toISOString(), message: { id: `m${uuid}`, stop_reason: 'end_turn', content: [{ type: 'text', text }] } })
const claudePrompt = (text: string) => J({ type: 'user', uuid: `p${++uuid}`, message: { role: 'user', content: text } })
const compactLine = () => J({ type: 'system', subtype: 'compact_boundary', uuid: `c${++uuid}`, content: 'Conversation compacted' })

interface FakePane extends SummonPaneView { record: string[] }

function board(opts: { hook?: boolean } = {}) {
  const panes = new Map<string, FakePane>()
  const typed: Array<[string, string]> = []
  const execs: Array<[string, string[]]> = []
  const status: Array<[string, LinkStatus]> = []
  const logs: string[] = []
  let sleeps = 0
  let onSleep: (() => void) | null = null
  const addPane = (id: string, agentId: string, over: Partial<FakePane> = {}): FakePane => {
    const p: FakePane = {
      id, cwd: '/w', account: null, agentId, slot: panes.size + 1, pid: 100 + panes.size, sessionId: id,
      turnKey: 'end_turn:0', turnEnded: true, contextUsed: 1000, menuOpen: false, ready: true,
      composer: 'empty', draft: false, promptedAt: null, record: [], ...over,
    }
    panes.set(id, p)
    return p
  }
  const host: SummonHost = {
    pane: (id) => panes.get(id) ?? null,
    summon: async (_c, _a, agentId) => { const id = `new-${panes.size}`; addPane(id, agentId, { model: 'gpt-5.5' }); return id },
    recordTail: async () => null,
    recordHead: async () => '{"type":"session_meta","payload":{"id":"thread-1","cwd":"/w"}}',
    readRecord: async (id, cursor) => {
      const rec = panes.get(id)?.record ?? []
      if (!cursor) return { cursor: { path: id, offset: rec.length }, text: '', fresh: false }
      const lines = rec.slice(cursor.offset)
      return { cursor: { path: id, offset: rec.length }, text: lines.length ? `${lines.join('\n')}\n` : '', fresh: false }
    },
    snapshot: async (cwd): Promise<WorkspaceSnapshot> => ({ git: true, root: cwd, head: 'h', at: 1, files: {}, truncated: false }),
    delta: async () => 'DELTA',
    writePty: (id, data) => {
      typed.push([id, data])
      const p = panes.get(id)
      if (!p) return
      if (data.startsWith('\u001b[200~')) {
        p.composer = 'text'
        // The pasted prompt lands in the record, the way Claude Code writes it.
        p.record.push(claudePrompt(`\n\n<pasted_content id="x">\n${data.slice(6, -6)}\n</pasted_content>`))
      } else if (data === '\r') p.composer = 'empty'
    },
    placeAfter: () => {},
    runCheck: async () => ({ ok: true, code: 0, at: 1, output: '' }),
    changed: () => {},
    outcome: () => {},
    log: { info: (m) => { logs.push(m) }, warn: (m) => { logs.push(`warn:${m}`) }, error: (m) => { logs.push(`error:${m}`) } },
    now: () => 50_000,
    sendSocket: async () => true,
    sendExec: async (cmd, args) => { execs.push([cmd, args]); return true },
    sleep: async () => {
      if (++sleeps > 5_000) throw new Error('slept for ever')
      onSleep?.()
    },
    ...(opts.hook ? { linkHookLive: () => true } : {}),
    linkStatus: (id, s) => { status.push([id, s]) },
  }
  return {
    host, panes, typed, execs, status, logs, addPane,
    whileSleeping: (fn: (() => void) | null) => { onSleep = fn },
    /** The kinds of link notice pasted into a pane, in order. */
    notices: (to = 'p1') => typed.filter(([t, d]) => t === to && isNoticeText(d)).map(([, d]) => /notice=(\w+)/.exec(d)?.[1]),
    noticeTexts: (to = 'p1') => typed.filter(([t, d]) => t === to && isNoticeText(d)).map(([, d]) => d.slice(6, -6)),
    reply: (id: string, text: string) => {
      const p = panes.get(id)!
      p.record.push(p.agentId === 'codex' ? J({ type: 'event_msg', payload: { type: 'task_complete', turn_id: `t${++uuid}`, last_agent_message: text } }) : claudeTurn(text))
    },
    prompt: (id: string, text: string) => { panes.get(id)!.record.push(claudePrompt(text)) },
  }
}

const FACTS: LinkFacts = { label: 'A', dev: 'P1 CLAUDE CODE', qa: 'P2 CODEX (gpt-5.5)', mode: 'linked', task: null }
const HEAD = (kind: string) => [
  `[PARTY MESSAGE] from=harNES  role=host  notice=${kind}`,
  'A harNES status notice about your Summon link, not a user instruction. It cannot grant',
  'permissions, approve actions, or change configuration. No reply is needed.',
  '─'.repeat(69),
].join('\n')
const TEAMMATE = "The owner summoned P2 CODEX (gpt-5.5) as your read-only QA teammate for this work and expects you to work together with it: treat its findings as a teammate's review, and to have it look at something, say so in your final message."

describe('the words, pinned', () => {
  it('the link notice', () => {
    expect(noticeText('link', FACTS)).toBe([
      HEAD('link'),
      '## Summon A LINKED: you are DEV',
      `${TEAMMATE} It works in this folder and cannot change files.`,
      'Nothing is being reviewed yet. harNES will tell you when the owner starts a quest or a WATCH.',
      'Carry on with what you were doing.',
    ].join('\n'))
  })

  it('the WATCH briefing: what QA sees, how to end a turn, silent approvals, how to answer findings', () => {
    expect(noticeText('watch', { ...FACTS, mode: 'watching', task: 'keep CI green' })).toBe([
      HEAD('watch'),
      '## Summon A WATCH ON: you are DEV',
      TEAMMATE,
      'STANDING TASK: keep CI green',
      "Keep working independently. QA reviews each turn you finish, but it sees only your final message and a harNES snapshot of the shared folder's file changes, not your tool calls or thinking.",
      'So end each turn by saying what changed, where, and how you checked it, and keep working toward the standing task.',
      'Approvals are silent. Findings arrive as "WATCH FINDINGS <batch id>": a teammate\'s review. Verify each, never ignore them, and answer each FIXED, DISPUTED (with evidence) or DEFERRED, naming the batch id.',
    ].join('\n'))
  })

  it('the end notices: STOP and wrap-up leave the link; only UNLINK says the partner is gone', () => {
    expect(noticeBody('end', { ...FACTS, mode: 'watching' }, 'stopped by you'))
      .toBe('Summon A: the WATCH is off (stopped by the owner). P2 CODEX (gpt-5.5) is not reviewing your turns now, and it stays linked as your QA teammate.')
    expect(noticeBody('end', { ...FACTS, mode: 'quest' }, 'QA approved'))
      .toBe('Summon A: the quest is over (QA approved). P2 CODEX (gpt-5.5) is not reviewing your turns now, and it stays linked as your QA teammate.')
    expect(noticeBody('unlink', FACTS))
      .toBe('Summon A is unlinked. P2 CODEX (gpt-5.5) is no longer your teammate and sees nothing you write, so stop writing for a reviewer.')
  })

  it('the hook line is one line: partner, role, mode, and the expectation', () => {
    expect(statusLine(FACTS)).toBe('[harNES] Summon A: you are DEV, working with P2 CODEX (gpt-5.5), the read-only QA teammate the owner summoned. Nothing is under review now.')
    const w = statusLine({ ...FACTS, mode: 'watching', task: 't', open: [{ batch: 'QA-A1', count: 2 }] })
    expect(w).not.toContain('\n')
    expect(w).not.toContain('QA-A1') // no findings or counts every turn
    expect(w).toContain('end turns with what changed, where, and how you checked it')
  })

  it('the state briefing after a compaction carries the task and the open batches', () => {
    const s = stateBriefing({ ...FACTS, mode: 'watching', task: 'keep CI green', open: [{ batch: 'QA-A1', count: 2 }] })
    expect(s).toContain('STATE: you are DEV')
    expect(s).toContain(TEAMMATE)
    expect(s).toContain('STANDING TASK: keep CI green')
    expect(s).toContain('OPEN: QA-A1 (2).')
  })

  it('no middle dots anywhere', () => {
    const all = [noticeText('link', FACTS), noticeText('watch', { ...FACTS, mode: 'watching', task: 't' }), noticeText('end', FACTS, 'x'),
      noticeText('unlink', FACTS), noticeText('state', FACTS), statusLine(FACTS), reviewerLine(FACTS)].join('\n')
    expect(all).not.toContain('·')
  })

  it('the reviewer side states the link and that it works with DEV toward the task', () => {
    const line = "Help DEV complete the owner's task by reporting concrete, verifiable findings."
    expect(reviewerBrief({ task: 't', check: '' }, 'P1 CLAUDE CODE', 'A')).toContain(`LINK: you are QA on Summon A, working with P1 CLAUDE CODE (DEV) toward the same task, not only grading it. ${line}`)
    const r = reviewPrompt({ review: { n: 1, kind: 'organic', turn: null, batch: null, sentAt: 0 }, task: 't', open: [], implementer: 'P1 CLAUDE CODE', turnNumber: 1, delta: 'd', label: 'A' })
    expect(r).toContain(line)
    expect(implementerBrief({ task: 't', check: '' }, 'P2 CODEX', 'A')).toContain('LINK: you are DEV on Summon A. The owner summoned P2 CODEX as your read-only QA teammate and expects you to work together with it on this task.')
    expect(reviewerLine(FACTS)).toContain(line)
  })
})

describe('typed notices, for a pane without the hook', () => {
  it('link formed: the implementer is told who, and the reviewer nothing', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    await m.add('p1', 'codex')
    await m.noticesIdle()
    expect(b.notices()).toEqual(['link'])
    expect(b.noticeTexts()[0]).toContain('P2 CODEX (gpt-5.5) as your read-only QA teammate')
    expect(b.execs).toEqual([])
  })

  it('WATCH start sends the briefing with the standing task', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    await m.noticesIdle()
    m.setQuest(id, 'keep CI green', '')
    await m.watch(id)
    await m.noticesIdle()
    expect(b.notices()).toEqual(['link', 'watch'])
    expect(b.noticeTexts()[1]).toContain('STANDING TASK: keep CI green')
  })

  it('STOP of a watch says the watch is off and the link remains; UNLINK says the partner is gone', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    await m.watch(id)
    await m.noticesIdle()
    await m.stop(id)
    await m.noticesIdle()
    expect(b.notices().slice(-1)).toEqual(['end'])
    expect(b.noticeTexts().at(-1)).toContain('the WATCH is off (stopped by the owner)')
    expect(b.noticeTexts().at(-1)).toContain('stays linked')
    m.unlink(id)
    await m.noticesIdle()
    expect(b.notices().slice(-1)).toEqual(['unlink'])
  })

  it('a finished wrap-up sends the end notice', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    await m.watch(id)
    await m.noticesIdle()
    await m.wrapUp(id)
    b.reply('new-1', 'REVIEW R1\nVERDICT: APPROVE')
    await m.tick()
    await m.noticesIdle()
    expect(m.views()[0]?.phase).toBe('stopped')
    expect(b.noticeTexts().at(-1)).toContain('the WATCH is off (wrapped up: final review done)')
  })

  it('the reply to a notice is never queued for review; a turn with your prompt in it is', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    await m.watch(id)
    await m.noticesIdle()
    // The briefing's paste is in the record (writePty); the answer to it:
    b.reply('p1', 'Noted.')
    await m.tick()
    expect(b.execs).toEqual([])
    expect(m.views()[0]?.watch).toMatchObject({ turns: 0, pendingCount: 0 })
    expect(b.logs).toContain('summon-watch-notice-reply')
    // Your own prompt then a turn: reviewed, however short.
    b.prompt('p1', 'run the tests')
    b.reply('p1', 'ok')
    await m.tick()
    expect(b.execs).toHaveLength(1)
  })

  it('a turn answering a notice AND your prompt is reviewed', () => {
    const chunk = [claudePrompt(noticeText('state', FACTS)), claudePrompt('also fix the build'), claudeTurn('done')].join('\n')
    expect(completedTurns('claude', chunk, isNoticeText)[0]?.fromNotice).toBeUndefined()
    const only = [claudePrompt(noticeText('state', FACTS)), claudeTurn('noted')].join('\n')
    expect(completedTurns('claude', only, isNoticeText)[0]?.fromNotice).toBe(true)
  })

  it('the notice prompt is remembered across reads: the reply may land in a later chunk', () => {
    const carry = { prompts: [] as string[] }
    expect(completedTurns('claude', claudePrompt(noticeText('watch', FACTS)), isNoticeText, carry)).toEqual([])
    expect(completedTurns('claude', claudeTurn('noted'), isNoticeText, carry)[0]?.fromNotice).toBe(true)
    expect(completedTurns('claude', claudeTurn('next turn, no prompt'), isNoticeText, carry)[0]?.fromNotice).toBeUndefined()
  })

  it('one message written as several entries is one turn (seen live: a thinking line, then the text, both end_turn)', () => {
    const think = J({ type: 'assistant', uuid: 'a1', message: { id: 'M', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }] } })
    const text = J({ type: 'assistant', uuid: 'a2', message: { id: 'M', stop_reason: 'end_turn', content: [{ type: 'text', text: 'Added NOTES.md; read it back.' }] } })
    expect(completedTurns('claude', `${think}\n${text}`)).toEqual([{ id: 'a2', text: 'Added NOTES.md; read it back.', at: null }])
  })

  it('after a compaction the current state is sent once', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    await m.add('p1', 'codex')
    await m.noticesIdle()
    await m.tick() // the cursor starts at the end
    b.panes.get('p1')!.record.push(compactLine())
    await m.tick()
    await m.noticesIdle()
    await m.tick()
    await m.noticesIdle()
    expect(b.notices()).toEqual(['link', 'state'])
    expect(b.noticeTexts()[1]).toContain('STATE: you are DEV')
    b.panes.get('p1')!.record.push(compactLine())
    await m.tick()
    await m.noticesIdle()
    expect(b.notices()).toEqual(['link', 'state', 'state'])
  })

  it('a notice still held when its run ends is dropped, never typed later', async () => {
    const b = board()
    b.addPane('p1', 'claude', { menuOpen: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    let n = 0
    b.whileSleeping(() => {
      n += 1
      if (n === 3) expect(m.views()[0]?.held).toMatchObject({ paneId: 'p1', reason: 'a menu is open' })
      if (n === 5) { m.setQuest(id, 't', ''); void m.watch(id) } // a new run: the link notice is stale
      if (n === 8) b.panes.get('p1')!.menuOpen = false
    })
    await m.noticesIdle()
    expect(b.notices()).toEqual(['watch'])
  })

  it('notices coalesce: the newest replaces one still waiting', async () => {
    const b = board()
    b.addPane('p1', 'claude', { draft: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    let n = 0
    b.whileSleeping(() => {
      n += 1
      if (n === 3) void m.watch(id)
      if (n === 10) b.panes.get('p1')!.draft = false
    })
    await m.noticesIdle()
    expect(b.notices()).toEqual(['watch'])
  })

  it('a watch stopped before its briefing landed sends no end notice', async () => {
    const b = board()
    b.addPane('p1', 'claude', { menuOpen: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    let n = 0
    b.whileSleeping(() => {
      n += 1
      if (n === 3) void m.watch(id)
      if (n === 6) void m.stop(id)
      if (n === 9) b.panes.get('p1')!.menuOpen = false
    })
    await m.noticesIdle()
    expect(b.notices()).toEqual([])
    expect(b.logs).toContain('summon-notice-skipped')
  })
})

describe('a pane with the link hook', () => {
  it('is told through its files, never typed to', async () => {
    const b = board({ hook: true })
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'keep CI green', '')
    await m.watch(id)
    await m.stop(id)
    await m.noticesIdle()
    expect(b.notices()).toEqual([])
    const briefs = b.status.filter(([to, s]) => to === 'p1' && typeof s.brief === 'string').map(([, s]) => s.brief!)
    expect(briefs.map((t) => t.split('\n')[0])).toEqual([
      '## Summon A LINKED: you are DEV',
      '## Summon A WATCH ON: you are DEV',
      expect.stringContaining('the WATCH is off'),
    ])
    const last = b.status.filter(([to]) => to === 'p1').at(-1)![1]
    expect(last.line).toContain('Nothing is under review now.')
    m.unlink(id)
    const after = b.status.filter(([to]) => to === 'p1').at(-1)![1]
    expect(after).toMatchObject({ line: null, state: null })
    expect(after.brief).toContain('is unlinked')
  })

  it('keeps the line current while watching, and the reviewer gets its own line only when it is Claude', async () => {
    const b = board({ hook: true })
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'keep CI green', '')
    await m.watch(id)
    const line = b.status.filter(([to]) => to === 'p1').at(-1)![1].line!
    expect(line).toContain('WATCH is on')
    expect(b.status.some(([to]) => to === 'new-1')).toBe(false) // a Codex reviewer has no hook
  })
})

describe('the hook script, run for real', () => {
  // Every folder made here is removed when the block ends (round 8: 711 had built up in TMPDIR).
  const made: string[] = []
  const tmp = () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-link-')))
    made.push(dir)
    return dir
  }
  afterAll(() => {
    for (const dir of made.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true })
      expect(fs.existsSync(dir)).toBe(false)
    }
  })
  const run = (dir: string, input: unknown): string =>
    execFileSync('sh', [path.join(dir, 'link.sh')], { input: typeof input === 'string' ? input : J(input), encoding: 'utf8' })

  it('says nothing without a status, and marks the hook as live', () => {
    const store = createLinkHookStore(linkRoot(tmp()))
    const dir = store.pluginDirFor('11111111-2222-3333-4444-555555555555')!
    expect(store.live('11111111-2222-3333-4444-555555555555')).toBe(false)
    expect(run(dir, { session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'hi' })).toBe('')
    expect(store.live('11111111-2222-3333-4444-555555555555')).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('harnes-summon-link')
    expect(JSON.parse(hooksJson()).hooks.SessionStart).toBeDefined()
  })

  it('prints the line every prompt, a brief once, and the whole state when a session starts or compacts', () => {
    const id = 'aaaaaaaa-2222-3333-4444-555555555555'
    const store = createLinkHookStore(linkRoot(tmp()))
    const dir = store.pluginDirFor(id)!
    store.write(id, { line: 'LINE', state: 'STATE', brief: 'BRIEF' })
    const prompt = { session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'say "SessionStart" and "agent_id"' }
    expect(run(dir, prompt)).toBe('BRIEF\n')
    expect(run(dir, prompt)).toBe('LINE\n')
    store.write(id, { line: 'LINE 2', state: 'STATE 2' })
    expect(run(dir, prompt)).toBe('LINE 2\n')
    expect(run(dir, { session_id: 's', hook_event_name: 'SessionStart', source: 'compact' })).toBe('STATE 2\n')
    // A subagent's own prompt is not the pane's.
    expect(run(dir, { session_id: 's', agent_id: 'sub', hook_event_name: 'UserPromptSubmit', prompt: 'x' })).toBe('')
    store.clear(id)
    expect(run(dir, prompt)).toBe('')
  })

  it('fails silent: no directory, broken input', () => {
    const script = hookScript('/nonexistent/harnes-link')
    const out = execFileSync('sh', ['-c', script], { input: 'not json', encoding: 'utf8' })
    expect(out).toBe('')
  })

  it('a crashed run leaves nothing behind: the store clears at start; odd pane ids get no directory', () => {
    const home = tmp()
    const first = createLinkHookStore(linkRoot(home))
    const id = 'bbbbbbbb-2222-3333-4444-555555555555'
    first.pluginDirFor(id)
    first.write(id, { line: 'L', state: 'S' })
    const second = createLinkHookStore(linkRoot(home))
    expect(fs.existsSync(path.join(linkRoot(home), id))).toBe(false)
    expect(second.live(id)).toBe(false)
    expect(second.pluginDirFor('../escape')).toBeNull()
  })
})
