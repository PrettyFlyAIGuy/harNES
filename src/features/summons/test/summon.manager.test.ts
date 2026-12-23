/**
 * The relay, run against a fake board.
 *
 * main/party.ts touches the machine only through SummonHost, so the whole loop
 * - summon, brief, turn end, check, review, verdict - runs here with no agent,
 * no socket and no clock. What is pinned is the plumbing the pure rules cannot
 * see: which way in each pane gets, that a reply is only heard after the
 * message that asked for it, and what is written down at the end.
 */

import { describe, it, expect, vi } from 'vitest'
import { turnKeyOf } from '@core/turn'
import { createSummonManager, type SummonHost, type SummonPaneView } from '../manager'
import { claudeInboxLine } from '../../../agents/claude'

const REPORT = '## IMPLEMENTATION REPORT\nTASK: t\nCHANGED: a.ts\nCHECK: npm test → exit 0\nDIFF: git diff\nNOT DONE: nothing'
const APPROVE = '## REVIEW FINDINGS (round 1/2)\nVERDICT: approve\nNOT CHECKED: nothing'

const claudeTail = (text: string) =>
  JSON.stringify({ type: 'assistant', uuid: 'u', message: { content: [{ type: 'text', text }], stop_reason: 'end_turn' } })
const codexTail = (text: string) =>
  JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', last_agent_message: text } })
const CODEX_HEAD = '{"type":"session_meta","payload":{"id":"thread-1","cwd":"/w"}}'

interface FakePane extends SummonPaneView {
  tail: string
  head: string
}

function board() {
  const panes = new Map<string, FakePane>()
  const typed: Array<[string, string]> = []
  const sockets: Array<[string, string[]]> = []
  const execs: Array<[string, string[]]> = []
  const outcomes: Record<string, unknown>[] = []
  const logs: string[] = []
  let now = 1_000
  let nextId = 1
  let socketOk = true
  let checkResult = { ok: true, code: 0 as number | null }
  const placed: Array<[string, string]> = []
  const summoned: Array<{ cwd: string; account: string | null; agentId: string; role: string }> = []
  let onSleep: (() => void) | null = null
  let sleeps = 0

  const addPane = (id: string, agentId: string, over: Partial<FakePane> = {}): FakePane => {
    const p: FakePane = {
      id, cwd: '/w', account: null, agentId, slot: panes.size + 1, pid: 100 + panes.size,
      sessionId: id, turnKey: 'end_turn:0', turnEnded: true, contextUsed: 1000, menuOpen: false, ready: true,
      composer: 'empty', draft: false, promptedAt: null,
      tail: '', head: agentId === 'codex' ? CODEX_HEAD : '', ...over,
    }
    panes.set(id, p)
    return p
  }

  const host: SummonHost = {
    pane: (id) => panes.get(id) ?? null,
    summon: async (cwd, account, agentId, role) => {
      summoned.push({ cwd, account, agentId, role })
      const id = `new-${nextId++}`
      addPane(id, agentId)
      return id
    },
    recordTail: async (id) => panes.get(id)?.tail ?? null,
    recordHead: async (id) => panes.get(id)?.head ?? null,
    writePty: (id, data) => {
      typed.push([id, data])
      // The screen answers: a paste shows in the box, Enter empties it.
      const p = panes.get(id)
      if (p && data.startsWith('\u001b[200~')) p.composer = 'text'
      else if (p && data === '\r') p.composer = 'empty'
    },
    placeAfter: (a, b) => { placed.push([a, b]) },
    runCheck: async () => ({ ...checkResult, at: now, output: 'ran' }),
    changed: () => {},
    outcome: (r) => { outcomes.push(r) },
    log: { info: (m) => { logs.push(m) }, warn: (m) => { logs.push(`warn:${m}`) }, error: (m) => { logs.push(`error:${m}`) } },
    now: () => now,
    sendSocket: async (path, lines) => { sockets.push([path, lines]); return socketOk },
    sendExec: async (cmd, args) => { execs.push([cmd, args]); return true },
    sleep: async () => {
      // A relay that waits for ever must still let a test end.
      if (++sleeps > 20_000) throw new Error('slept for ever')
      onSleep?.()
    },
  }
  return {
    host, panes, typed, sockets, execs, outcomes, logs, placed, summoned, addPane,
    tick: (ms: number) => { now += ms },
    failSockets: () => { socketOk = false },
    okSockets: () => { socketOk = true },
    /** Run `fn` on every sleep the relay takes - the one place it waits. */
    whileSleeping: (fn: (() => void) | null) => { onSleep = fn },
    failCheck: () => { checkResult = { ok: false, code: 1 } },
    /** The agent in `id` finished a turn saying `text`. */
    reply: (id: string, text: string) => {
      const p = panes.get(id)!
      p.tail = p.agentId === 'codex' ? codexTail(text) : claudeTail(text)
      p.turnKey = `end_turn:${Number(p.turnKey.split(':')[1]) + 1}`
      p.turnEnded = true
    },
    /** The agent in `id` is mid-turn: a tool call, no reply yet. */
    working: (id: string) => {
      const p = panes.get(id)!
      p.turnKey = `tool_use:${p.turnKey.split(':')[1]}`
      p.turnEnded = false
    },
  }
}

describe('linking', () => {
  it('summons the partner into the reviewer role, beside and beneath the summoner', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = await m.add('p1', 'codex')
    expect(id).not.toBeNull()
    expect(b.summoned).toEqual([{ cwd: '/w', account: null, agentId: 'codex', role: 'reviewer' }])
    expect(b.placed).toEqual([['p1', 'new-1']])
    const [party] = m.views()
    expect(party?.label).toBe('A')
    expect(party?.phase).toBe('linked')
    expect(party?.members).toEqual([{ paneId: 'p1', role: 'implementer' }, { paneId: 'new-1', role: 'reviewer' }])
  })

  it('refuses a pane already in a party, and an unknown pane', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    await m.add('p1', 'codex')
    expect(await m.add('p1', 'codex')).toBeNull()
    expect(await m.add('ghost', 'codex')).toBeNull()
    expect(m.views()).toHaveLength(1)
  })

  it('letters parties in order', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    b.addPane('p2', 'claude')
    const m = createSummonManager(b.host)
    await m.add('p1', 'codex')
    const c = (await m.add('p2', 'codex'))!
    expect(m.views().map((p) => p.label)).toEqual(['A', 'B'])
    m.unlink(c)
    expect(m.views()).toHaveLength(1)
  })

  it('only ever summons the OTHER harness: Claude calls Codex, Codex calls Claude', async () => {
    // ONE WAY, FIXED. The pane you summon from is DEV; the summoned partner is
    // QA, launched read-only, for the life of the duo. A same-harness pair was
    // the one that could confuse two Codex sessions in one folder, and a
    // second opinion from the same model is the weaker review anyway.
    const b = board()
    b.addPane('p1', 'claude')
    b.addPane('p2', 'codex')
    const m = createSummonManager(b.host)
    expect(await m.add('p1', 'claude')).toBeNull()
    expect(await m.add('p2', 'codex')).toBeNull()
    expect(b.summoned).toEqual([])
    expect(b.logs).toContain('warn:summon-add-refused')
    expect(await m.add('p1', 'codex')).not.toBeNull()
    expect(await m.add('p2', 'claude')).not.toBeNull()
    expect(b.summoned.map((x) => [x.agentId, x.role])).toEqual([['codex', 'reviewer'], ['claude', 'reviewer']])
  })
})

describe('a task, end to end', () => {
  it('briefs both, hears the report, runs the check, relays it, hears the verdict, writes the outcome', async () => {
    const b = board()
    b.addPane('p1', 'claude') // already on the board: typed to
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))! // born into the party: queued to
    m.setQuest(id, 'do the thing', 'npm test')
    await m.start(id)

    let p = m.views()[0]!
    expect(p.phase).toBe('building')
    // The implementer is briefed first; the reviewer only once that landed.
    expect(p.messages.map((x) => [x.kind, x.via])).toEqual([['brief', 'pty'], ['brief', 'queue']])
    // The reviewer, born into the party, got its brief through `codex queue` on its thread.
    expect(b.execs[0]?.[0]).toBe('codex')
    expect(b.execs[0]?.[1].slice(0, 3)).toEqual(['queue', '--thread', 'thread-1'])
    expect(b.execs[0]?.[1][4]).toContain('REVIEWER')
    // The implementer was on the board before the party: bracketed paste, then Enter.
    expect(b.typed[0]?.[0]).toBe('p1')
    expect(b.typed[0]?.[1].startsWith('[200~')).toBe(true)
    expect(b.typed[0]?.[1]).toContain('IMPLEMENTER')
    expect(b.typed[1]).toEqual(['p1', '\r'])

    // Nothing has happened yet: a tick with no new turn changes nothing.
    await m.tick()
    expect(m.views()[0]?.phase).toBe('building')

    // The reviewer acknowledging its brief is not a review.
    b.reply('new-1', 'Waiting for the report.')
    await m.tick()
    expect(m.views()[0]?.phase).toBe('building')

    // The implementer works, then reports. Mid-turn is not a turn.
    b.working('p1')
    await m.tick()
    expect(m.views()[0]?.phase).toBe('building')
    b.reply('p1', REPORT)
    await m.tick()
    p = m.views()[0]!
    expect(p.phase).toBe('reviewing')
    expect(p.round).toBe(1)
    expect(p.checks).toHaveLength(1)
    const toReviewer = b.execs[1]?.[1][4] ?? ''
    expect(toReviewer).toContain('IMPLEMENTATION REPORT')
    expect(toReviewer).toContain('CHECK: passed (exit 0) (the host ran it)')

    // The reviewer approves.
    b.tick(60_000)
    b.reply('new-1', APPROVE)
    await m.tick()
    p = m.views()[0]!
    expect(p.phase).toBe('approved')
    expect(p.verdict).toBe('approve')
    expect(b.outcomes).toHaveLength(1)
    expect(b.outcomes[0]).toMatchObject({ party: id, label: 'A', rounds: 1, messages: 3, verdict: 'approve', durationMs: 60_000 })
    expect(b.logs).toContain('summon-outcome')
  })

  it('a check that fails after a fix stops the party', async () => {
    const b = board()
    b.addPane('p1', 'codex')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'claude'))!
    m.setQuest(id, 't', 'npm test')
    await m.start(id)
    b.reply('p1', REPORT)
    await m.tick()
    b.reply('new-1', '## REVIEW FINDINGS (round 1/2)\nVERDICT: needs-attention\nFINDINGS:\n1. [Important] a.ts:1 — wrong')
    await m.tick()
    expect(m.views()[0]?.phase).toBe('building')
    b.failCheck()
    b.reply('p1', '## FIX RESPONSE\n1. FIXED a.ts:1\nCHECK: npm test → exit 1')
    await m.tick()
    const p = m.views()[0]!
    expect(p.phase).toBe('stopped')
    expect(p.stopReason).toBe('the check failed after a fix round')
    expect(b.outcomes[0]).toMatchObject({ fixed: 1, confirmed: 0, checksFailed: 1 })
  })

  it('falls back to typing when the socket refuses', async () => {
    const b = board()
    b.addPane('p1', 'codex')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'claude'))!
    b.failSockets()
    m.setQuest(id, 't', '')
    await m.start(id)
    expect(b.sockets).toHaveLength(1)
    expect(b.sockets[0]?.[0]).toBe('/tmp/cc-socks/101.sock')
    const line = JSON.parse(b.sockets[0]?.[1][0] ?? '{}') as { type: string; message: { role: string; content: string } }
    expect(line.type).toBe('user')
    expect(line.message.role).toBe('user')
    expect(b.sockets[0]?.[1][0]).toBe(claudeInboxLine(line.message.content))
    expect(m.views()[0]?.messages.map((x) => x.via)).toEqual(['pty', 'pty'])
    expect(b.logs).toContain('warn:summon-socket-failed')
  })

  it('STOP ends it with your reason and the outcome is still written', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    await m.start(id)
    await m.stop(id)
    expect(m.views()[0]?.phase).toBe('stopped')
    expect(m.views()[0]?.stopReason).toBe('stopped by you')
    expect(b.outcomes).toHaveLength(1)
  })

})

describe('members coming and going', () => {
  it('a member ejected mid-task ends the party; both gone removes it', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 't', '')
    await m.start(id)
    b.panes.delete('new-1')
    await m.tick()
    expect(m.views()[0]?.phase).toBe('stopped')
    expect(m.views()[0]?.stopReason).toBe('new-1 left the party')
    b.panes.delete('p1')
    await m.tick()
    expect(m.views()).toEqual([])
  })

  it('a hand-sent relay carries the sender\'s last reply to its partner', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    await m.add('p1', 'codex')
    expect(await m.send('p1')).toBe(false) // nothing said yet
    b.reply('p1', 'Look at src/x.ts before you start.')
    expect(await m.send('p1')).toBe(true)
    expect(b.execs[0]?.[1][4]).toContain('Look at src/x.ts')
    expect(b.execs[0]?.[1][4]).toContain('role=implementer')
    expect(m.views()[0]?.messages[0]?.kind).toBe('manual')
    expect(await m.send('nobody')).toBe(false)
  })
})

describe('restore', () => {
  it('brings back a duo whose panes both returned, stopped if it was mid-task', async () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'task', 'check')
    await m.start(id)
    const saved = m.views()

    const b2 = board()
    b2.addPane('p1', 'claude')
    b2.addPane('new-1', 'codex')
    const m2 = createSummonManager(b2.host)
    m2.restore(saved)
    const back = m2.views()[0]!
    expect(back.id).toBe(id)
    expect(back.phase).toBe('stopped')
    expect(back.stopReason).toBe('harNES restarted mid-task')
    expect(back.quest).toEqual({ task: 'task', check: 'check' })

    // A restored member is addressed through its inbox again.
    m2.setQuest(id, 'again', '')
    await m2.start(id)
    expect(b2.execs.some(([c, a]) => c === 'codex' && a[0] === 'queue')).toBe(true)
  })

  it('drops a duo missing a pane', () => {
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    m.restore([{
      id: 'x', label: 'A', members: [{ paneId: 'p1', role: 'implementer' }, { paneId: 'gone', role: 'reviewer' }],
      quest: null, phase: 'linked', round: 0, messages: [], startedAt: null, endedAt: null, stopReason: null,
      verdict: null, findings: 0, fixed: 0, confirmed: 0, disputes: {}, checks: [], tokens: {},
    }])
    expect(m.views()).toEqual([])
  })
})

describe('turn keys', () => {
  it('a fresh Codex implementer is not heard until its first turn completes', async () => {
    // The bug: a Codex rollout only appears when its first turn starts, so the
    // key jumped from '' mid-turn and the relay forwarded Codex's commentary
    // as the report.
    const b = board()
    b.addPane('p1', 'codex', { turnKey: '', turnEnded: false, tail: '' })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'claude'))!
    m.setQuest(id, 'do the thing', '')
    await m.start(id)
    const delivered = () => b.sockets.length + b.typed.filter(([to]) => to !== 'p1').length

    const before = delivered()
    const p1 = b.panes.get('p1')!
    const mid = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Reading the files first.' }] } })
    Object.assign(p1, turnKeyOf({ stopReason: null, tasksCompleted: 0, lastTurnId: 't1' }, true), { tail: mid })
    await m.tick()
    expect(m.views()[0]?.phase).toBe('building')
    expect(delivered()).toBe(before)

    Object.assign(p1, turnKeyOf({ stopReason: 'end_turn', tasksCompleted: 1, lastTurnId: 't1' }, true), {
      tail: `${mid}\n${JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 't1', last_agent_message: REPORT } })}`,
    })
    await m.tick()
    expect(m.views()[0]?.phase).toBe('reviewing')
    const relayed = b.sockets.at(-1)?.[1][0] ?? ''
    expect(relayed).toContain('IMPLEMENTATION REPORT')
    expect(relayed).not.toContain('Reading the files first.')
  })
})

describe('the IPC surface', () => {
  it('registers the six calls - and no SWAP', async () => {
    const { registerSummonIpc } = await import('../manager')
    const handled: string[] = []
    const ipc = { handle: (ch: string) => { handled.push(ch) } }
    const b = board()
    registerSummonIpc(ipc, {
      summonAdd: 'a', summonDismiss: 'u', summonSetQuest: 'q', summonStart: 'st', summonStop: 'sp', summonSend: 'se',
    }, createSummonManager(b.host))
    expect(handled.sort()).toEqual(['a', 'q', 'se', 'sp', 'st', 'u'])
    vi.restoreAllMocks()
  })
})

describe('the demo board', () => {
  it('keeps a stated phase when asked, which only the demo does', async () => {
    const { demoParties } = await import('../demo')
    const b = board()
    for (const id of ['demo-1', 'demo-2', 'demo-3', 'demo-4', 'demo-6', 'demo-7']) b.addPane(id, id === 'demo-2' || id === 'demo-4' ? 'codex' : 'claude')
    const m = createSummonManager(b.host)
    m.restore(demoParties(1_000_000), { keepPhase: true })
    const views = m.views()
    expect(views.map((p) => [p.label, p.phase])).toEqual([['A', 'building'], ['B', 'approved'], ['C', 'linked']])
    // C is the card before START: its TASK written, nothing relayed yet.
    expect(views[2]).toMatchObject({ round: 0, startedAt: null, messages: [] })
    expect(views[2]!.quest?.task).toBeTruthy()
    // Without the flag the same record comes back stopped, as a real restore would.
    const m2 = createSummonManager(b.host)
    m2.restore(demoParties(1_000_000))
    expect(m2.views()[0]?.phase).toBe('stopped')
  })

  it('links demo panes that exist and sit together in the rail', async () => {
    const { demoParties } = await import('../demo')
    const { DEMO_PANES } = await import('../../../main/demo')
    for (const p of demoParties(0)) {
      const slots = p.members.map((mm) => Number(mm.paneId.replace('demo-', '')))
      for (const s of slots) expect(DEMO_PANES[s - 1]).toBeDefined()
      expect(Math.abs(slots[0]! - slots[1]!)).toBe(1)
    }
  })
})

/**
 * A MENU IS NOT A COMPOSER. Typing a relayed message and pressing Enter into a
 * pane that has a menu open answers the menu with its default - which today was
 * "trust this folder", "npm install -g @openai/codex", "No, exit" and "try the
 * new renderer". A typed delivery waits for the menu to close; one that never
 * closes stops the party rather than typing into it.
 */
describe('menus', () => {
  it('holds a typed message until the menu closes, then types it', async () => {
    const b = board()
    b.addPane('p1', 'claude', { menuOpen: true }) // typed to: it was on the board first
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    let waits = 0
    b.whileSleeping(() => { waits += 1; if (waits === 3) b.panes.get('p1')!.menuOpen = false })
    await m.start(id)
    expect(b.logs).toContain('warn:summon-deliver-held')
    const toP1 = b.typed.filter(([to]) => to === 'p1')
    expect(toP1[0]?.[1]).toContain('IMPLEMENTER')
    expect(waits).toBeGreaterThanOrEqual(3)
    expect(m.views()[0]?.phase).toBe('building')
  })

  // A message now would only fail too, by either way in (core/turnFailure limitStands).
  it.each([
    ['typed into its box', 'claude', 'codex', 'p1'],
    ['posted to its inbox', 'codex', 'claude', 'new-1'],
  ])('a pane stopped at its usage limit gets nothing until the limit resets: %s', async (_n, dev, partner, limited) => {
    const b = board()
    const born = b.host.summon
    b.host.summon = async (...a) => { const id = await born(...a); if (limited === id) b.panes.get(id)!.limited = true; return id }
    b.addPane('p1', dev, { limited: limited === 'p1' })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', partner))!
    m.setQuest(id, 'do the thing', '')
    const reached = () => b.typed.filter(([to]) => to === limited).length + (limited === 'p1' ? 0 : b.sockets.length)
    let waits = 0, held: unknown = null, early = -1
    b.whileSleeping(() => {
      if (!b.panes.get(limited)!.limited || !m.views()[0]?.held) return
      if (++waits < 30) return
      held = m.views()[0]!.held
      early = reached()
      b.panes.get(limited)!.limited = false
    })
    await m.start(id)
    expect(held).toMatchObject({ paneId: limited, reason: 'its usage limit is used up' })
    expect(early).toBe(0)
    expect(reached()).toBeGreaterThan(0)
    if (limited !== 'p1') expect(b.sockets.length).toBeGreaterThan(0)
    expect(m.views()[0]?.messages.map((x) => x.kind)).toEqual(['brief', 'brief'])
  })

  it('never types into a menu that stays open: it waits, says so on the card, and lets go on STOP', async () => {
    const b = board()
    b.addPane('p1', 'claude', { menuOpen: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    let waits = 0
    let seen: ReturnType<typeof m.views>[number]['held'] = null
    let stopped: Promise<void> | null = null
    b.whileSleeping(() => {
      waits += 1
      if (waits === 50) { seen = m.views()[0]!.held ?? null; stopped = m.stop(id) }
    })
    await m.start(id)
    await stopped
    expect(seen).toMatchObject({ paneId: 'p1', reason: 'a menu is open' })
    expect(b.typed.filter(([to]) => to === 'p1')).toEqual([])
    // The reviewer was never briefed: its brief waits on the implementer's.
    expect(b.execs).toEqual([])
    const p = m.views()[0]!
    expect(p.phase).toBe('stopped')
    expect(p.stopReason).toBe('stopped by you')
    expect(p.held ?? null).toBeNull()
  })

  it('STOP while a message is held types nothing and stops the party', async () => {
    const b = board()
    b.addPane('p1', 'claude', { menuOpen: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    let stopped: Promise<void> | null = null
    b.whileSleeping(() => { stopped ??= m.stop(id) })
    await m.start(id)
    await stopped
    expect(b.typed.filter(([to]) => to === 'p1')).toEqual([])
    expect(m.views()[0]?.phase).toBe('stopped')
    expect(m.views()[0]?.stopReason).toBe('stopped by you')
  })

  it('never waits on a menu for a message that does not type', async () => {
    // The socket and the queue post into the agent's inbox, not its keyboard, so a
    // menu on screen cannot eat them.
    const b = board()
    b.addPane('p1', 'claude')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    b.panes.get('new-1')!.menuOpen = true
    m.setQuest(id, 'do the thing', '')
    await m.start(id)
    expect(b.execs[0]?.[1][0]).toBe('queue')
    expect(b.logs).not.toContain('warn:summon-deliver-held')
  })
})

/**
 * A PANE STILL STARTING IS NOT READY FOR A MESSAGE. START pressed a moment
 * after SUMMON reached a Claude that had not opened its socket or painted a
 * frame: the relay fell back to typing into a blank screen, the brief landed in
 * the composer unsent, and the record said it was delivered.
 */
describe('SUMMONS off', () => {
  it('refuses a new pair and leaves the open one working, with its STOP', async () => {
    const b = board()
    b.addPane('p1', 'claude'); b.addPane('p2', 'claude')
    let on = true
    b.host.allowed = () => on
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    await m.start(id)
    on = false
    expect(await m.add('p2', 'codex')).toBeNull()
    expect(m.views()).toHaveLength(1)
    expect(m.views()[0]!.phase).toBe('building')
    await m.stop(id)
    expect(m.views()[0]!.phase).not.toBe('building')
  })
})

describe('startup', () => {
  it('does not type into a pane until it has painted and gone quiet', async () => {
    const b = board()
    b.addPane('p1', 'claude', { ready: false, composer: 'none' })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    let waits = 0
    b.whileSleeping(() => { waits += 1; if (waits === 2) Object.assign(b.panes.get('p1')!, { ready: true, composer: 'empty' }) })
    await m.start(id)
    expect(b.logs).toContain('warn:summon-deliver-held')
    expect(b.typed.find(([to]) => to === 'p1')?.[1]).toContain('IMPLEMENTER')
  })

  it('reaches a Claude partner that was still starting through its socket once it is up', async () => {
    const b = board()
    b.addPane('p1', 'codex')
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'claude'))!
    const partner = b.panes.get('new-1')!
    partner.ready = false
    partner.composer = 'none'
    b.failSockets() // no socket yet: the CLI has not got that far
    m.setQuest(id, 'do the thing', '')
    let waits = 0
    b.whileSleeping(() => { waits += 1; if (waits === 2) { partner.ready = true; partner.composer = 'empty'; b.okSockets() } })
    await m.start(id)
    expect(b.typed.filter(([to]) => to === 'new-1')).toEqual([])
    expect(m.views()[0]?.messages.find((x) => x.to === 'new-1')?.via).toBe('socket')
  })

  // The window is gone or hung: main still holds an "empty prompt box" from
  // before, and the pane may be showing a permission prompt by now.
  it('never types into a pane whose screen it cannot see, whatever the old picture says', async () => {
    const b = board()
    b.addPane('p1', 'claude', { blind: true })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    let waits = 0
    let typedBlind = -1
    b.whileSleeping(() => { if (++waits === 50) { typedBlind = b.typed.filter(([to]) => to === 'p1').length; b.panes.get('p1')!.blind = false } })
    await m.start(id)
    expect(typedBlind).toBe(0)
    expect(b.typed.find(([to]) => to === 'p1')?.[1]).toContain('IMPLEMENTER')
  })

  it('a screen lost between the paste and its Enter gets no Enter until it is seen again', async () => {
    const b = board()
    const p = b.addPane('p1', 'claude')
    const write = b.host.writePty
    let waits = 0
    let enters = -1
    b.host.writePty = (to, data) => {
      write(to, data)
      // The window goes with the paste; what main last saw is still the empty box.
      if (to === 'p1' && data !== '\r') { p.blind = true; p.composer = 'empty' }
    }
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    b.whileSleeping(() => {
      if (!p.blind || ++waits < 100) return
      enters = b.typed.filter(([to, d]) => to === 'p1' && d === '\r').length
      p.blind = false
      p.composer = 'text'
    })
    await m.start(id)
    expect(enters).toBe(0)
    expect(b.typed.filter(([to, d]) => to === 'p1' && d === '\r')).toHaveLength(1)
  })

  it('waits for a pane with no prompt box yet, for as long as it takes, and says why', async () => {
    const b = board()
    b.addPane('p1', 'claude', { ready: false, composer: 'none' })
    const m = createSummonManager(b.host)
    const id = (await m.add('p1', 'codex'))!
    m.setQuest(id, 'do the thing', '')
    let waits = 0
    let held: string | null = null
    // Long past the old ten-minute give-up (600 polls of a second).
    b.whileSleeping(() => {
      waits += 1
      if (waits === 900) { held = m.views()[0]!.held?.reason ?? null; Object.assign(b.panes.get('p1')!, { ready: true, composer: 'empty' }) }
    })
    await m.start(id)
    expect(held).toBe('no prompt box on screen yet')
    expect(b.typed.find(([to]) => to === 'p1')?.[1]).toContain('IMPLEMENTER')
    expect(m.views()[0]?.phase).toBe('building')
    expect(m.views()[0]?.messages.map((x) => x.kind)).toEqual(['brief', 'brief'])
  })
})

/**
 * THE SUMMONER'S FOLDER AS IT IS NOW, not as harNES first recorded it.
 *
 * A pane's folder was renamed (oldname -> newname) while its Claude session ran
 * on. The process followed the rename; harNES's record did not - so every
 * summon started Codex in a folder that no longer existed, and the PTY died in
 * five milliseconds with nothing on screen but "left the party".
 */
describe('the summoner\'s folder', () => {
  it('starts the partner where the summoner really is, not where it was recorded', async () => {
    const b = board()
    b.addPane('p1', 'claude', { cwd: '/old/oldname' })
    b.host.liveCwd = async () => '/new/newname'
    b.host.folderExists = (p: string) => p === '/new/newname'
    const m = createSummonManager(b.host)
    expect(await m.add('p1', 'codex')).not.toBeNull()
    expect(b.summoned[0]?.cwd).toBe('/new/newname')
  })

  it('refuses, and says why, when the folder is gone altogether', async () => {
    const b = board()
    b.addPane('p1', 'claude', { cwd: '/gone' })
    b.host.liveCwd = async () => null
    b.host.folderExists = () => false
    const m = createSummonManager(b.host)
    expect(await m.add('p1', 'codex')).toBeNull()
    expect(b.summoned).toEqual([])
    expect(b.logs).toContain('warn:summon-add-refused')
  })
})
