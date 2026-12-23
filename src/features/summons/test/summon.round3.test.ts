/**
 * What the third round of live tests found: the typing guard, and WATCH end to end against a fake board.
 */

import { describe, it, expect } from 'vitest'
import { createSummon, questPip, questQuitReasons, step, toView, CANCELLED_NOTE, VERDICT_PIP, type SummonAction } from '../core'
import { createSummonManager, type SummonHost, type SummonPaneView } from '../manager'
import type { WorkspaceSnapshot } from '../workspace'
import { isNoticeText } from '../notices'

const J = (o: unknown) => JSON.stringify(o)
let uuid = 0
const claudeTurn = (text: string) => J({ type: 'assistant', uuid: `u${++uuid}`, message: { id: `m${uuid}`, stop_reason: 'end_turn', content: [{ type: 'text', text }] } })
const codexTurn = (text: string) => J({ type: 'event_msg', payload: { type: 'task_complete', turn_id: `t${++uuid}`, last_agent_message: text } })
const CODEX_HEAD = '{"type":"session_meta","payload":{"id":"thread-1","cwd":"/w"}}'

interface FakePane extends SummonPaneView { tail: string; head: string; record: string[] }

function board() {
  const panes = new Map<string, FakePane>()
  const typed: Array<[string, string]> = []
  const execs: Array<[string, string[]]> = []
  const outcomes: Record<string, unknown>[] = []
  const logs: string[] = []
  let now = 1_000
  let sleeps = 0
  let onSleep: (() => void) | null = null
  let snaps = 0
  const addPane = (id: string, agentId: string, over: Partial<FakePane> = {}): FakePane => {
    const p: FakePane = {
      id, cwd: '/w', account: null, agentId, slot: panes.size + 1, pid: 100 + panes.size, sessionId: id,
      turnKey: 'end_turn:0', turnEnded: true, contextUsed: 1000, menuOpen: false, ready: true,
      composer: 'empty', draft: false, promptedAt: null,
      tail: '', head: agentId === 'codex' ? CODEX_HEAD : '', record: [], ...over,
    }
    panes.set(id, p)
    return p
  }
  const host: SummonHost = {
    pane: (id) => panes.get(id) ?? null,
    summon: async (_c, _a, agentId) => { const id = `new-${panes.size}`; addPane(id, agentId); return id },
    recordTail: async (id) => panes.get(id)?.tail ?? null,
    recordHead: async (id) => panes.get(id)?.head ?? null,
    readRecord: async (id, cursor, recent) => {
      const rec = panes.get(id)?.record ?? []
      if (!cursor) return { cursor: { path: id, offset: rec.length }, text: recent ? rec.join("\n") : "", fresh: false }
      const lines = rec.slice(cursor.offset)
      return { cursor: { path: id, offset: rec.length }, text: lines.length ? `${lines.join('\n')}\n` : '', fresh: false }
    },
    snapshot: async (cwd): Promise<WorkspaceSnapshot> => ({ git: true, root: cwd, head: 'h', at: ++snaps, files: {}, truncated: false }),
    delta: async (prev, cur) => `DELTA ${prev?.at ?? 'none'}->${cur.at}`,
    writePty: (id, data) => {
      typed.push([id, data])
      const p = panes.get(id)
      if (p && data.startsWith('\u001b[200~')) p.composer = 'text'
      else if (p && data === '\r') p.composer = 'empty'
    },
    placeAfter: () => {},
    runCheck: async () => ({ ok: true, code: 0, at: now, output: '' }),
    changed: () => {},
    outcome: (r) => { outcomes.push(r) },
    log: { info: (m) => { logs.push(m) }, warn: (m) => { logs.push(`warn:${m}`) }, error: (m) => { logs.push(`error:${m}`) } },
    now: () => now,
    sendSocket: async () => true,
    sendExec: async (cmd, args) => { execs.push([cmd, args]); return true },
    sleep: async () => {
      if (++sleeps > 20_000) throw new Error('slept for ever')
      onSleep?.()
    },
  }
  return {
    host, panes, typed, execs, outcomes, logs, addPane,
    tick: (ms: number) => { now += ms },
    whileSleeping: (fn: (() => void) | null) => { onSleep = fn },
    /** A finished turn written to the record (WATCH) and the reading (quests). */
    reply: (id: string, text: string) => {
      const p = panes.get(id)!
      const line = p.agentId === 'codex' ? codexTurn(text) : claudeTurn(text)
      p.record.push(line)
      p.tail = line
      p.turnKey = `end_turn:${Number(p.turnKey.split(':')[1]) + 1}`
      p.turnEnded = true
    },
    toReviewer: () => execs.map((e) => e[1][4] ?? ''),
    /** What was pasted into the implementer, harNES's link notices left out. */
    toImplementer: () => typed.filter(([to, d]) => to === 'p1' && d !== '\r' && !isNoticeText(d)).map(([, d]) => d),
    /** The link notices pasted into a pane. */
    notices: (to = 'p1') => typed.filter(([t, d]) => t === to && isNoticeText(d)).map(([, d]) => d),
  }
}

const deliveries = (a: SummonAction[]) => a.filter((x): x is Extract<SummonAction, { type: 'deliver' }> => x.type === 'deliver')
const ctx = { names: { p1: 'P1 CLAUDE CODE', p2: 'P2 CODEX' } }

describe('issue 11: the implementer first, no give-up', () => {
  it('START briefs the implementer, then the reviewer', () => {
    const { actions } = step(createSummon('x', 'A', 'p1', 'p2'), { type: 'start', quest: { task: 't', check: '' }, now: 1 }, ctx)
    expect(deliveries(actions).map((d) => d.to)).toEqual(['p1', 'p2'])
  })

  it('a busy Claude pane with an empty box is briefed at once: Claude Code queues it', async () => {
    const b = board()
    b.addPane('p1', 'claude', { ready: false }) // working: background agents, shells
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    await m.start(id)
    expect(b.typed[0]?.[1]).toContain('IMPLEMENTER')
    expect(b.typed[1]).toEqual(['p1', '\r'])
    expect(b.logs).not.toContain('warn:summon-deliver-held')
  })

  it('a working Codex implementer is still waited for: it takes no typed message mid-turn', async () => {
    const b = board()
    b.addPane('p1', 'codex', { ready: false })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'claude'))!
    m.setQuest(id, 'do it', '')
    let n = 0
    let reason: string | null = null
    b.whileSleeping(() => { if (++n === 5) { reason = m.views()[0]!.held?.reason ?? null; b.panes.get('p1')!.ready = true } })
    await m.start(id)
    expect(reason).toBe('it is working')
    expect(b.typed[0]?.[0]).toBe('p1')
  })

  it('a turn the busy implementer finishes while its brief is held is not taken as the report', async () => {
    const b = board()
    b.addPane('p1', 'claude', { composer: 'text' }) // your draft is in the box
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    let n = 0
    const started = m.start(id)
    b.whileSleeping(() => {
      n += 1
      if (n === 3) b.reply('p1', 'unrelated background turn')
      if (n === 4) void m.tick()
      if (n === 10) b.panes.get('p1')!.composer = 'empty'
    })
    await started
    await m.tick()
    expect(m.views()[0]?.phase).toBe('building')
    expect(m.views()[0]?.round).toBe(0)
  })
})

describe('the typing guard', () => {
  it('never types over your half-written message, and waits while you type', async () => {
    const b = board()
    b.addPane('p1', 'claude', { draft: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    let n = 0
    let reason: string | null = null
    b.whileSleeping(() => { if (++n === 3) { reason = m.views()[0]!.held?.reason ?? null; b.panes.get('p1')!.draft = false } })
    await m.start(id)
    expect(reason).toBe('you have unsent text in its prompt box')
    expect(b.typed.filter(([to]) => to === 'p1')).toHaveLength(2)
  })

  it('rechecks before Enter: a prompt that opened after the paste gets no Enter until it closes', async () => {
    const b = board()
    const p1 = b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    let n = 0
    let entersWhileOpen = 0
    b.whileSleeping(() => {
      n += 1
      if (n === 1) { p1.menuOpen = true; p1.composer = 'none' } // right after the paste
      if (n > 1 && n < 6) entersWhileOpen += b.typed.filter(([, d]) => d === '\r').length
      if (n === 6) { p1.menuOpen = false; p1.composer = 'text' }
    })
    await m.start(id)
    expect(entersWhileOpen).toBe(0)
    expect(b.typed.filter(([to, d]) => to === 'p1' && d === '\r')).toHaveLength(1)
  })

  it('if you send the pasted brief yourself, it is delivered and no second Enter goes in', async () => {
    const b = board()
    const p1 = b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    let n = 0
    b.whileSleeping(() => {
      n += 1
      if (n === 1) p1.draft = true // you start typing after the paste
      if (n === 3) { p1.draft = false; p1.promptedAt = 99_999; p1.composer = 'empty' } // and press Enter
    })
    b.tick(1) // the paste happens after now=1001; your Enter is later still
    await m.start(id)
    expect(b.typed.filter(([to, d]) => to === 'p1' && d === '\r')).toHaveLength(0)
    expect(m.views()[0]?.messages[0]).toMatchObject({ kind: 'brief', via: 'pty', to: 'p1' })
  })
})

describe('issue 12: a stopped quest never lights VERDICT', () => {
  it('stopped at zero rounds before the brief landed lights BRIEF, in the bad tone', () => {
    const started = step(createSummon('x', 'A', 'p1', 'p2'), { type: 'start', quest: { task: 't', check: '' }, now: 1 }, ctx).party
    const stopped = step(started, { type: 'stop', reason: 'stopped by you', now: 2 }, ctx).party
    expect(questPip(toView(stopped))).toEqual({ index: 0, tone: 'bad' })
  })
  it('stopped while building after the brief lights BUILD; while reviewing round 1, REVIEW 1', () => {
    let p = step(createSummon('x', 'A', 'p1', 'p2'), { type: 'start', quest: { task: 't', check: '' }, now: 1 }, ctx).party
    p = { ...p, messages: [{ id: 1, at: 1, from: 'host', role: 'host', round: 0, kind: 'brief', summary: '', bytes: 1, via: 'pty', to: 'p1' }] }
    expect(questPip(toView(step(p, { type: 'stop', reason: 'r', now: 2 }, ctx).party)).index).toBe(1)
    const reviewing = step(p, { type: 'turn', paneId: 'p1', text: 'report', now: 2 }, ctx).party
    expect(reviewing.phase).toBe('reviewing')
    const s = questPip(toView(step(reviewing, { type: 'stop', reason: 'r', now: 3 }, ctx).party))
    expect(s).toEqual({ index: 2, tone: 'bad' })
    expect(s.index).not.toBe(VERDICT_PIP)
  })
  it('an approved quest lights VERDICT', () => {
    expect(questPip({ phase: 'approved', round: 1, messages: [], members: createSummon('x', 'A', 'p1', 'p2').members, startedAt: 1 })).toEqual({ index: VERDICT_PIP, tone: 'ok' })
  })
})

describe('issue 13: STOP invalidates, a restart briefs the reviewer once', () => {
  it('a restart tells an already briefed reviewer its earlier brief is cancelled, in its one brief', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    await m.start(id)
    await m.stop(id)
    await m.start(id)
    const briefs = b.toReviewer()
    expect(briefs).toHaveLength(2)
    expect(briefs[0]).not.toContain(CANCELLED_NOTE)
    expect(briefs[1]).toContain(CANCELLED_NOTE)
  })

  it('a reviewer never briefed (stopped while the implementer\'s brief was held) gets no cancellation', async () => {
    const b = board()
    const p1 = b.addPane('p1', 'claude', { menuOpen: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    let stopped: Promise<void> | null = null
    let n = 0
    b.whileSleeping(() => { if (++n === 2) stopped = m.stop(id) })
    await m.start(id)
    await stopped
    b.whileSleeping(null)
    p1.menuOpen = false
    await m.start(id)
    expect(b.toReviewer()).toHaveLength(1)
    expect(b.toReviewer()[0]).not.toContain(CANCELLED_NOTE)
  })

  it('a late reply after STOP changes nothing', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    await m.start(id)
    await m.stop(id)
    b.reply('p1', '## IMPLEMENTATION REPORT\nTASK: t')
    await m.tick()
    expect(m.views()[0]?.phase).toBe('stopped')
    expect(b.toReviewer()).toHaveLength(1)
  })
})

describe('WATCH, end to end', () => {
  async function watching() {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    await m.noticesIdle()
    m.setQuest(id, 'keep the pipeline green', '')
    await m.watch(id)
    await m.noticesIdle()
    return { b, m, id }
  }

  it('starts with the implementer briefed and the reviewer sent nothing; the card says WATCHING', async () => {
    const { b, m } = await watching()
    expect(b.execs).toEqual([])
    expect(b.toImplementer()).toEqual([])
    expect(b.notices().map((n) => /notice=(\w+)/.exec(n)?.[1])).toEqual(['link', 'watch'])
    expect(m.views()[0]).toMatchObject({ phase: 'watching', watch: { task: 'keep the pipeline green', reviewed: 0, pendingCount: 0 } })
    expect(questQuitReasons(m.views())).toEqual([])
  })

  it('turns from before WATCH are not reviewed', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    b.reply('p1', 'an old turn')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    await m.watch(id)
    await m.tick()
    expect(b.execs).toEqual([])
  })

  it('reviews a finished turn with the task, the reply and the delta; APPROVE is silent', async () => {
    const { b, m } = await watching()
    b.reply('p1', 'Pipeline failed on step 3.')
    await m.tick()
    const r = b.toReviewer()
    expect(r).toHaveLength(1)
    expect(r[0]).toContain('STANDING TASK: keep the pipeline green')
    expect(r[0]).toContain('Pipeline failed on step 3.')
    expect(r[0]).toContain('DELTA 1->2')
    expect(questQuitReasons(m.views())).toEqual(['SUMMON A watch review running'])
    b.reply('new-1', 'REVIEW R1\nVERDICT: APPROVE')
    await m.tick()
    expect(b.toImplementer()).toEqual([])
    expect(m.views()[0]?.watch).toMatchObject({ reviewed: 1, lastVerdict: 'approve', inFlight: null })
    expect(questQuitReasons(m.views())).toEqual([])
  })

  it('findings go to the implementer as one batch; its fix report is verified once; unresolved stay open', async () => {
    const { b, m } = await watching()
    b.reply('p1', 'Did step one.')
    await m.tick()
    b.reply('new-1', 'REVIEW R1\nVERDICT: FINDINGS\n1. [Important] a.ts:1 — wrong\n2. [Minor] b.ts:2 — typo')
    await m.tick()
    const sent = b.toImplementer()
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain('WATCH FINDINGS QA-A1')
    expect(m.views()[0]?.watch?.open).toHaveLength(2)

    b.reply('p1', 'QA-A1: 1. FIXED a.ts:1  2. DISPUTED, it is the house spelling')
    await m.tick()
    const verify = b.toReviewer()[1]!
    expect(verify).toContain('WATCH VERIFY R2')
    expect(verify).toContain('BATCH QA-A1')
    expect(verify).toContain('DELTA 2->3')
    b.reply('new-1', 'REVIEW R2\nVERDICT: FINDINGS\n1. b.ts:2 typo is still there')
    await m.tick()
    // Nothing more goes to the implementer for that batch.
    expect(b.toImplementer()).toHaveLength(1)
    expect(m.views()[0]?.watch?.open).toEqual([{ batch: 'QA-A1', text: 'b.ts:2 typo is still there' }])
  })

  it('one review in flight; fast turns queue in order and the card counts them', async () => {
    const { b, m } = await watching()
    b.reply('p1', 'turn one')
    b.reply('p1', 'turn two')
    b.reply('p1', 'turn three')
    await m.tick()
    expect(b.toReviewer()).toHaveLength(1)
    expect(b.toReviewer()[0]).toContain('turn one')
    expect(m.views()[0]?.watch).toMatchObject({ turns: 3, pendingCount: 2, inFlight: { n: 1 } })
    b.reply('new-1', 'REVIEW R1\nVERDICT: APPROVE')
    await m.tick()
    expect(b.toReviewer()[1]).toContain('turn two')
    expect(m.views()[0]?.watch?.pendingCount).toBe(1)
  })

  it('a reviewer turn nobody asked for is not an answer', async () => {
    const { b, m } = await watching()
    b.reply('new-1', 'VERDICT: FINDINGS\n1. unprompted')
    b.reply('p1', 'turn one')
    await m.tick()
    expect(m.views()[0]?.watch).toMatchObject({ reviewed: 0, inFlight: { n: 1 } })
  })

  it('WRAP UP reviews everything since the start, then stops with the result on the card', async () => {
    const { b, m, id } = await watching()
    b.reply('p1', 'turn one')
    await m.tick()
    b.reply('new-1', 'REVIEW R1\nVERDICT: APPROVE')
    await m.tick()
    b.reply('p1', 'turn two') // queued, then covered by the wrap up
    await m.wrapUp(id)
    const last = b.toReviewer().at(-1)!
    expect(last).toContain('WATCH WRAP UP')
    expect(last).toContain('DELTA 1->')
    expect(last).toContain('turn: turn one')
    b.reply('new-1', 'REVIEW R2\nVERDICT: FINDINGS\n1. no test for the retry')
    await m.tick()
    const v = m.views()[0]!
    expect(v.phase).toBe('stopped')
    expect(v.stopReason).toMatch(/wrapped up/)
    expect(v.watch?.open).toEqual([{ batch: 'WRAP', text: 'no test for the retry' }])
    expect(b.toImplementer()).toEqual([])
    expect(b.outcomes.at(-1)).toMatchObject({ mode: 'watch', reviewed: 2 })
  })

  it('STOP drops the review in flight and the queue; a late answer is ignored', async () => {
    const { b, m, id } = await watching()
    b.reply('p1', 'turn one')
    b.reply('p1', 'turn two')
    await m.tick()
    await m.stop(id)
    b.reply('new-1', 'REVIEW R1\nVERDICT: FINDINGS\n1. late')
    await m.tick()
    const v = m.views()[0]!
    expect(v.phase).toBe('stopped')
    expect(v.watch).toMatchObject({ inFlight: null, pendingCount: 0, open: [] })
    expect(b.toImplementer()).toEqual([])
  })

  it('the hourly cap holds reviews back and the card says so', async () => {
    const { b, m, id } = await watching()
    m.setWatchCap(id, 1)
    b.reply('p1', 'one')
    await m.tick()
    b.reply('new-1', 'VERDICT: APPROVE')
    b.reply('p1', 'two')
    await m.tick()
    expect(b.toReviewer()).toHaveLength(1)
    expect(m.views()[0]?.watch).toMatchObject({ held: 'HELD: 1/HR CAP', pendingCount: 1 })
  })

  it('a restart restores it STOPPED with the last review visible, and replays nothing', async () => {
    const { b, m, id } = await watching()
    b.reply('p1', 'one')
    await m.tick()
    b.reply('new-1', 'VERDICT: FINDINGS\n1. bad')
    await m.tick()
    b.reply('p1', 'two')
    await m.tick()
    const saved = JSON.parse(JSON.stringify(m.views()))
    const b2 = board()
    b2.addPane('p1', 'claude')
    b2.addPane('new-1', 'codex')
    const m2 = createSummonManager(b2.host)
    m2.restore(saved)
    const v = m2.views()[0]!
    expect(v.id).toBe(id)
    expect(v.phase).toBe('stopped')
    expect(v.stopReason).toMatch(/restarted while watching/)
    expect(v.watch).toMatchObject({ reviewed: 1, lastVerdict: 'findings', inFlight: null, pendingCount: 0, open: [{ text: 'bad' }] })
    await m2.tick()
    expect(b2.execs).toEqual([])
    expect(b2.typed).toEqual([])
  })
})

describe('summoning into real work with no manual quest', () => {
  const plan = { mode: 'watch', brief: '', focus: 'Missing customer steps', auto: true } as const
  const prompt = (text: string) => J({ type: 'user', message: { content: text } })
  it('gets QA started mid-task without typing into DEV or waiting for a report', async () => {
    const b = board()
    const p = b.addPane('p1', 'claude', { turnEnded: false })
    p.record.push(prompt('A separate project'), claudeTurn('Unrelated private work'), prompt('Update the FAQ'))
    const m = createSummonManager(b.host)
    expect((await m.preview('p1')).brief).toBe('Update the FAQ')
    const id = (await m.add('p1','codex',undefined,plan))!
    await m.tick()
    expect(b.typed).toEqual([])
    expect(b.toReviewer()).toHaveLength(1)
    expect(b.toReviewer()[0]).toContain('Update the FAQ')
    expect(b.toReviewer()[0]).toContain('Missing customer steps')
    expect(b.toReviewer()[0]).not.toMatch(/separate project|Unrelated private work|IMPLEMENTATION REPORT/)
    expect(m.views()[0]?.watch?.handoff?.stage).toBe('catchup')
    b.reply('p1', 'Updated the article.\npassword=hunter2')
    await m.tick()
    expect(b.toReviewer()).toHaveLength(1)
    b.reply('new-1', 'REVIEW R1\nVERDICT: APPROVE')
    await m.tick()
    expect(b.toReviewer()).toHaveLength(2)
    expect(b.toReviewer()[1]).toContain('Updated the article.')
    expect(b.toReviewer()[1]).not.toContain('hunter2')
    await m.stop(id)
    b.reply('p1','Later work')
    await m.tick()
    expect(b.toReviewer()).toHaveLength(2)
    expect(JSON.stringify(b.outcomes)).not.toContain('Update the FAQ')
  })
  it('reviews the latest finished work once, leaving findings for the user', async () => {
    const b = board()
    const p = b.addPane('p1','claude')
    p.record.push(prompt('Old request'),claudeTurn('Old result'),prompt('Current request'),claudeTurn('Current result'))
    const m = createSummonManager(b.host)
    await m.add('p1','codex',undefined,{...plan,mode:'review'})
    await m.tick()
    expect(b.toReviewer()).toHaveLength(1)
    expect(b.toReviewer()[0]).toContain('Current result')
    expect(b.toReviewer()[0]).not.toContain('Old result')
    b.reply('new-1','REVIEW R1\nVERDICT: FINDINGS\n1. Missing instructions')
    await m.tick()
    expect(m.views()[0]).toMatchObject({phase:'stopped',watch:{reviewed:1,open:[{text:'Missing instructions'}]}})
    b.reply('p1','New article')
    await m.tick()
    expect(b.toReviewer()).toHaveLength(1)
    expect(b.typed).toEqual([])
  })
  it('waits on a blank pane, learns the first task, then honors edits', async () => {
    const b = board()
    const p = b.addPane('p1','claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1','codex',undefined,plan))!
    await m.tick()
    expect(m.views()[0]?.watch?.handoff?.stage).toBe('prompt')
    p.record.push(prompt('Test the links'))
    await m.tick()
    expect(m.views()[0]?.watch).toMatchObject({task:'Test the links',handoff:{stage:'reply'}})
    expect(b.toReviewer()).toHaveLength(0)
    m.editBrief(id,'Test the footer','Only flag 404s')
    b.reply('p1','Found three links')
    await m.tick()
    expect(b.toReviewer()[0]).toContain('Test the footer')
    expect(b.toReviewer()[0]).toContain('Only flag 404s')
    expect(b.toReviewer()[0]).not.toContain('Test the links')
  })
  it('a review begun mid-task waits for the actual first result, then stops', async () => {
    const b = board()
    b.addPane('p1','claude').record.push(prompt('Review invoices'))
    const m = createSummonManager(b.host)
    await m.add('p1','codex',undefined,{...plan,mode:'review'})
    await m.tick()
    expect(b.toReviewer()).toHaveLength(0)
    b.reply('p1','First answer')
    b.reply('p1','Second answer')
    await m.tick()
    expect(b.toReviewer()[0]).toContain('First answer')
    expect(b.toReviewer()[0]).not.toContain('Second answer')
    b.reply('new-1','REVIEW R1\nVERDICT: APPROVE')
    await m.tick()
    expect(m.views()[0]?.phase).toBe('stopped')
    expect(b.toReviewer()).toHaveLength(1)
  })
  it('preserves manual check text without executing it during a catch-up', async () => {
    const b = board()
    let checked = false
    b.host.runCheck = async () => { checked = true; throw Error('unexpected check') }
    b.addPane('p1','claude').record.push(prompt('Review the page'),claudeTurn('Ready'))
    const m = createSummonManager(b.host)
    const id = (await m.add('p1','codex'))!
    m.setQuest(id,'my custom task','npm test')
    await m.watch(id,plan)
    await m.tick()
    expect(b.toReviewer()[0]).not.toContain('npm test')
    expect(checked).toBe(false)
    expect(m.views()[0]?.quest?.check).toBe('npm test')
  })
})

describe('late attach and cancellation', () => {
  const plan = {mode:'watch',brief:'',auto:true,focus:''} as const
  const user = (text: string) => J({type:'user',message:{content:text}})
  it('keeps an early finding on the card and reviews the actual completion separately', async () => {
    const b = board()
    b.addPane('p1','claude').record.push(user('Update all pages'),J({type:'assistant',message:{content:[{type:'text',text:'Two of four pages updated.'}]}}))
    const m = createSummonManager(b.host)
    await m.add('p1','codex',undefined,plan)
    await m.tick()
    expect(b.toReviewer()[0]).toContain('Two of four pages updated.')
    b.reply('new-1','REVIEW R1\nVERDICT: FINDINGS\n1. Two pages remaining')
    await m.tick()
    expect(b.toImplementer()).toEqual([])
    expect(m.views()[0]?.watch).toMatchObject({turns:0,open:[{batch:'EARLY'}]})
    b.reply('p1','Done with all four.')
    await m.tick()
    expect(b.toReviewer()[1]).toContain('Done with all four.')
    b.reply('new-1','REVIEW R2\nVERDICT: APPROVE')
    await m.tick()
    expect(m.views()[0]?.watch).toMatchObject({turns:1,reviewed:2,open:[]})
  })
  it('keeps burst replies paired with their own briefs and sends no stale work after unlink', async () => {
    const b = board()
    const p = b.addPane('p1','claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1','codex',undefined,plan))!
    p.record.push(user('Task one'),claudeTurn('Finished one'),user('Task two'),claudeTurn('Finished two'))
    await m.tick()
    expect(b.toReviewer()[0]).toContain('Task one')
    expect(b.toReviewer()[0]).not.toContain('Task two')
    b.reply('new-1','REVIEW R1\nVERDICT: APPROVE')
    await m.tick()
    expect(b.toReviewer()[1]).toContain('Task two')
    m.unlink(id)
    b.reply('new-1','REVIEW R2\nVERDICT: FINDINGS\n1. A delayed finding')
    await m.tick()
    expect(b.toImplementer()).toHaveLength(0)
  })
  it('forwards the selected intent through the preload and IPC to the real manager', async () => {
    const {registerSummonIpc} = await import('../manager')
    const {summonsBridge} = await import('../preload')
    const {SUMMON_CH} = await import('../ipc')
    const b=board()
    b.addPane('p1','claude').record.push(user('Review the FAQ'),claudeTurn('New entry added'))
    const m=createSummonManager(b.host)
    const handlers = new Map<string,(event:unknown,...args:unknown[])=>unknown>()
    registerSummonIpc({handle:(key,fn)=>{handlers.set(key,fn)}},SUMMON_CH,m)
    const api=summonsBridge({invoke:async (key,...args)=>handlers.get(key)!(null,...args)})
    expect((await api.summonPreview('p1')).brief).toBe('Review the FAQ')
    const id=(await api.summonAdd('p1','codex',undefined,plan))!
    await api.summonEditBrief(id,'Confirm links','Only broken links')
    await m.tick()
    expect(b.toReviewer()[0]).toContain('Only broken links')
    expect(b.toReviewer()[0]).toContain('Confirm links')
    expect(b.toReviewer()[0]).not.toContain('Review the FAQ')
  })
})

describe('the last look before Enter (2026-12-22)', () => {
  /** Briefs a Claude pane; `at` ms after the paste `change` happens to it. Says whether Enter was pressed, and what the card waits for. */
  async function brief(over: Partial<FakePane>, at: number, change: (p: FakePane) => void, end: (p: FakePane) => void = () => {}) {
    const b = board()
    let since = -1
    let held: string | null = null
    let enters = 0
    const p = b.addPane('p1', 'claude', { current: true, asks: false, keys: '0', nobodys: false, holds: () => p.composer === 'text', ...over })
    const m = createSummonManager({
      ...b.host,
      writePty: (id, d) => { b.host.writePty(id, d); if (id === 'p1' && d !== '\r' && since < 0) since = 0; if (id === 'p1' && d === '\r') enters += 1 },
      sleep: async (ms) => {
        // The change comes at its own moment inside the pause, before anybody looks again.
        if (since >= 0) {
          if (since <= at && at < since + ms) change(p)
          since += ms
          held ??= m.views()[0]?.held?.reason ?? null
          if (since > 30_000 && since - ms <= 30_000) { before = enters; end(p) }
          if (since > 90_000) throw new Error('waits')
        }
        await b.host.sleep!(ms)
      },
    })
    let before = -1
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    await m.start(id).catch(() => {})
    return { enters: before < 0 ? enters : before, after: enters, held, typed: b.typed }
  }
  const MOMENTS = [0, 50, 100, 150, 179]
  it.each(MOMENTS)('a question %i ms after the paste gets no Enter, seen or only printed; answered, the message goes', async (at) => {
    const seen = await brief({}, at, (p) => { p.asks = true; p.composer = 'none' }, (p) => { p.asks = false; p.composer = 'text' })
    expect(seen).toMatchObject({ enters: 0, held: 'a prompt opened before Enter' })
    expect(seen.after).toBeGreaterThan(0)
    // Main knows only that something was printed. Before, the old picture was good for half a second.
    const printed = await brief({}, at, (p) => { p.current = false }, (p) => { p.asks = true; p.composer = 'none'; p.current = true })
    expect(printed).toMatchObject({ enters: 0, after: 0, held: 'it does not stop printing' })
  })
  it.each(MOMENTS)('a key %i ms after the paste holds it until the hands are off', async (at) => {
    const draft = await brief({}, at, (p) => { p.keys = '1'; p.draft = true })
    expect(draft).toMatchObject({ enters: 0, held: 'you are typing in its prompt box' })
    const answered = await brief({}, at, (p) => { p.keys = '1' })
    expect(answered.held).toBe('you are typing in its prompt box')
    expect(answered.enters).toBeGreaterThan(0)
  })
  it('a box with anything else in it gets none', async () => {
    expect(await brief({ holds: () => false }, 0, () => {})).toMatchObject({ enters: 0, after: 0, held: 'its prompt box does not hold just the message' })
  })
  it('the agent’s own suggestion does not keep a message waiting; somebody’s text does', async () => {
    expect((await brief({ composer: 'text', nobodys: true }, 0, () => {})).enters).toBeGreaterThan(0)
    const b = board()
    b.addPane('p1', 'claude', { composer: 'text', nobodys: false })
    let n = 0
    const m = createSummonManager({ ...b.host, sleep: async () => { if (++n > 50) throw new Error('waits') } })
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do it', '')
    await m.start(id).catch(() => {})
    expect(b.typed.filter(([to]) => to === 'p1')).toEqual([])
  })
  it('a message whose own words read like a question goes; the card names a missing box for what it is', async () => {
    const own = await brief({ holds: () => true }, 0, (p) => { p.asks = true; p.menuOpen = true; p.composer = 'none' })
    expect(own.enters).toBeGreaterThan(0)
    expect(await brief({ holds: () => false }, 0, (p) => { p.composer = 'none' })).toMatchObject({ enters: 0, held: 'its prompt box is not showing' })
  })
})
