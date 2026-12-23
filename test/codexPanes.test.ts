/** WHOSE A CODEX CHAT IS: panes that share a folder, a new chat, one opened again, a close, a restart, a crash. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { certainRecord } from '../src/main/startReport'
import { recordFileFor } from '../src/main/panes'
import { CodexWorld, type Chat } from './helpers/codexWorld'

let w: CodexWorld
beforeEach(() => { w = new CodexWorld() })
afterEach(() => { w.dispose() })

describe('two panes in one folder', () => {
  const by = 'itself' as const
  const two = async () => {
    w.pane('A'); w.later(300); w.pane('B')
    const a = w.chat('A', by); const b = w.chat('B', by)
    await w.pass(3_000)
    w.say('A', a); await w.pass(5_000)
    w.say('B', b); await w.pass(3_000)
    return { a, b }
  }

  it('a helper of one that starts while the other writes is its own, once, and ends (42)', async () => {
    const { a, b } = await two()
    expect([w.model('A'), w.model('B')]).toEqual([`model-${a.id.slice(-4)}`, `model-${b.id.slice(-4)}`])
    for (let i = 0; i < 70; i++) { if (i === 5) w.helper(a, 'k1'); w.row(b.file, 'event_msg', { type: 'token_count', info: null }); await w.pass() }
    expect(w.drawn()).toEqual(['A k1 working'])
    w.helper(b, 'k2'); await w.pass()
    expect(w.drawn()).toEqual(['A k1 working', 'B k2 working'])
    w.ends(a, 'k1'); w.row(b.file, 'event_msg', { type: 'token_count', info: null }); await w.pass()
    expect(w.drawn()).toEqual(['A k1 paid', 'B k2 working'])
    expect(w.stored()).toEqual(['k1 A done', 'k2 B working'])
  })
  it('closing one leaves the other its helper', async () => {
    const { a, b } = await two()
    w.helper(a, 'k1'); w.helper(b, 'k2'); await w.pass()
    w.close('B'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working'])
    expect(w.stored()[0]).toBe('k1 A working')
    // And what B had is not A's now.
    expect(w.panes.get('A')!.chat?.file).toBe(a.file)
  })
  it('a helper started just before its pane closes is on record under that pane', async () => {
    const { b } = await two()
    w.helper(b, 'k2')
    const told: string[] = []
    ;(w.quests as unknown as { dropped: (r: { nativeId: string; paneId: string | null; state: string }) => void }).dropped = (r) => told.push(`${r.nativeId} ${r.paneId} ${r.state}`)
    w.close('B'); await w.pass(2_000)
    expect(told).toEqual(['k2 B stopped'])
    expect(w.drawn()).toEqual([])
  })
  it('/new: the earlier chat\'s helper goes on, and gets its end while the new chat is written to (43)', async () => {
    const { a } = await two()
    w.helper(a, 'k1'); await w.pass(2_000)
    const a2 = w.chat('A', by); await w.pass(4_000)
    w.say('A', a2); await w.pass(2_000)
    expect(w.model('A')).toBe(`model-${a2.id.slice(-4)}`)
    w.helper(a2, 'k3'); await w.pass()
    expect(w.drawn()).toEqual(['A k1 working', 'A k3 working'])
    w.ends(a, 'k1'); w.row(a2.file, 'event_msg', { type: 'token_count', info: null }); await w.pass(2_000)
    expect(w.drawn()).toEqual(['A k1 paid', 'A k3 working'])
    // The review view, SUMMON and RESULT follow the same chat.
    expect(recordFileFor(w.panes.get('A')!)).toBe(a2.file)
  })
  it('after a crash the interrupted helpers are shown before anybody writes, under their own panes (44)', async () => {
    const { a, b } = await two()
    w.helper(a, 'k1'); w.helper(b, 'k2'); await w.pass(2_000)
    await w.crash([{ id: 'A' }, { id: 'B' }]); await w.pass(2_000)
    expect(w.drawn()).toEqual(['A k1 left', 'B k2 left'])
    const n = w.chat('B', by); w.say('B', n); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 left', 'B k2 left'])
    expect([w.panes.get('A')!.chat, w.panes.get('B')!.chat?.file]).toEqual([null, n.file])
  })
})

describe('proof', () => {
  it('three panes begun and written to in the same second are told apart by the locks', async () => {
    for (const p of ['A', 'B', 'C']) w.pane(p)
    const c = ['A', 'B', 'C'].map((p) => w.chat(p))
    c.forEach((x, i) => { w.say(['A', 'B', 'C'][i]!, x); w.helper(x, `k${i}`) })
    await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k0 working', 'B k1 working', 'C k2 working'])
    expect(['A', 'B', 'C'].every((p) => certainRecord(w.panes.get(p)!, w.panes.values()))).toBe(true)
  })
  it('another terminal\'s chat in the folder is no pane\'s', async () => {
    w.pane('A'); w.procs.set(77, { ppid: 1, command: 'codex' })
    const x = w.chat('A'); w.held.set(x.id, 77)
    await w.pass(2_000); w.say(null, x); w.helper(x, 'k9'); await w.pass(90_000)
    expect(w.drawn()).toEqual([])
    expect(w.model('A')).toBeNull()
  })
  it('an older chat opened again with /resume, begun days ago in another folder', async () => {
    w.pane('Z', '/work/other'); const old = w.chat('Z'); w.say('Z', old); await w.pass(); w.close('Z'); await w.pass()
    w.later(3 * 86_400_000)
    await w.crash([]); w.pane('A'); w.pane('B'); w.chat('B')
    await w.pass(3_000)
    w.lock(old.id, w.ptys.get('A')!); await w.pass(2_000)
    w.say('A', old); w.helper(old, 'k1'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working'])
  })
  it('a pane on STANDBY beside it has no part in it, until it is started', async () => {
    w.pane('S'); const pid = w.ptys.get('S')!; w.ptys.delete('S'); w.panes.get('S')!.launched = null
    w.pane('A'); const a = w.chat('A', 'server'); await w.pass(3_000)
    w.say(null, a); w.helper(a, 'k1'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['A k1 working'])
    w.later(60_000); w.ptys.set('S', pid); w.panes.get('S')!.launched = { line: '', at: w.now }
    const s = w.chat('S', 'server'); await w.pass(2_000); w.say('S', s); w.helper(s, 'k2'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['? k2 working', 'A k1 working'])
  })
  it('a pane served by the daemon beside one that is not', async () => {
    w.pane('A'); w.pane('B'); w.chat('A'); const b = w.chat('B', 'server')
    await w.pass(3_000); w.say('B', b); w.helper(b, 'k1'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['B k1 working'])
  })
})

describe('a helper cut off with its agent and asked again once the chat is opened again', () => {
  it('is at work in a run of its own, ends as that, and stays so after a restart', async () => {
    const p = w.pane('A'); const a = w.chat('A'); w.say('A', a)
    const act = (kind: string) => w.row(a.file, 'event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: `i${w.now}`, kind, agent_thread_id: 'k1', agent_path: '/root/k1' } })
    act('started'); await w.pass(5_000)
    const pid = w.ptys.get('A')!
    w.kill(pid); w.ptys.delete('A'); p.diedAt = w.now; await w.pass(5_000)
    expect(w.drawn()).toEqual(['A k1 left'])
    // Opened again on the same chat, by name.
    w.procs.set(5_000, { ppid: 1, command: 'codex' }); w.ptys.set('A', 5_000); p.diedAt = null; p.launched = { line: '', at: w.now }; p.reopened = a.id
    w.lock(a.id, 5_000); await w.pass(5_000)
    expect(w.drawn()).toEqual(['A k1 left'])
    w.say('A', a); act('interacted'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working'])
    act('interacted'); await w.pass(3_000); act('completed'); await w.pass()
    expect(w.drawn()).toEqual(['A k1 paid'])
    await w.crash([{ id: 'A' }]); await w.pass(2_000)
    expect(w.stored()).toEqual(['k1 A done'])
  })
})

describe('what is not a pane\'s chat', () => {
  it('its subagents\' records, exec jobs, an editor\'s, one in another folder', async () => {
    w.pane('A'); const a = w.chat('A'); w.say('A', a); await w.pass(2_000)
    const model = w.model('A')
    for (const over of [
      { source: { subagent: { thread_spawn: { parent_thread_id: a.id } } }, thread_source: 'subagent', parent_thread_id: a.id }, { source: 'exec', originator: 'codex_exec' },
      { source: 'vscode', originator: 'codex_vscode' }, { cwd: '/work/elsewhere' },
    ]) { const x = w.chat('A', 'server'); w.held.set(x.id, over.source === 'exec' ? w.ptys.get('A')! : 900); w.head(x, over); w.say(null, x, 'wrong') }
    await w.pass(70_000)
    expect(w.model('A')).toBe(model)
    expect(w.panes.get('A')!.chat?.file).toBe(a.file)
  })
  it('a Claude pane in the folder has no part in it', async () => {
    w.pane('A'); w.panes.get('A')!.agentId = 'claude'; w.panes.get('A')!.demo = {} as never
    w.pane('B'); const b = w.chat('B', 'server'); w.say('B', b); w.helper(b, 'k1'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['B k1 working'])
  })
  it('a first line not written whole yet is read again', async () => {
    w.pane('A'); const a = w.chat('A'); const fs = await import('node:fs'); const path = await import('node:path')
    fs.mkdirSync(path.dirname(a.file), { recursive: true }); fs.writeFileSync(a.file, '{"timestamp":"2026-12')
    await w.pass(2_000); fs.rmSync(a.file); w.say('A', a); w.helper(a, 'k1'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['A k1 working'])
  })
})

/** Its agent goes and is opened again on the same chat; the helper is asked again in it. */
describe('asked again more than once (46)', () => {
  const act = (a: Chat, kind: string) => w.row(a.file, 'event_msg', { type: 'item_completed', item: { type: 'SubAgentActivity', id: `i${w.now}`, kind, agent_thread_id: 'k1', agent_path: '/root/k1' } })
  const runs = () => w.quests.all().filter((r) => r.nativeId === 'k1').map((r) => r.attemptId)
  let pid = 5_000
  const begin = async () => { w.pane('A'); const a = w.chat('A'); w.say('A', a); act(a, 'started'); await w.pass(5_000); return a }
  const reopen = async (a: Chat) => {
    const p = w.panes.get('A')!
    w.kill(w.ptys.get('A')!); w.ptys.delete('A'); p.diedAt = w.now; await w.pass(5_000)
    expect(w.drawn()).toEqual(['A k1 left'])
    pid += 10; w.procs.set(pid, { ppid: 1, command: 'codex' }); w.ptys.set('A', pid); p.diedAt = null; p.launched = { line: '', at: w.now }; p.reopened = a.id; w.lock(a.id, pid); await w.pass(5_000)
  }
  it('cut off twice: at work after each ask, each a run of its own', async () => {
    const a = await begin()
    const names = new Set(runs())
    for (let i = 0; i < 2; i++) {
      await reopen(a); w.say('A', a); act(a, 'interacted'); await w.pass(3_000)
      expect(w.drawn()).toEqual(['A k1 working'])
      runs().forEach((r) => names.add(r))
    }
    expect(names.size).toBe(3)
    act(a, 'completed'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['A k1 paid'])
    expect(runs()).toEqual([[...names].at(-1)])
  })
  it('asked thirty times after one cut: one run', async () => {
    const a = await begin(); await reopen(a); w.say('A', a)
    const names = new Set<string | null>()
    for (let i = 0; i < 30; i++) { act(a, 'interacted'); await w.pass(2_000); runs().forEach((r) => names.add(r)) }
    expect(names.size).toBe(1)
    expect(w.drawn()).toEqual(['A k1 working'])
  })
  it('three restarts of harNES, asked again after each, and its end stays its end', async () => {
    const a = await begin()
    for (let i = 0; i < 3; i++) {
      await w.crash([{ id: 'A' }]); w.panes.get('A')!.reopened = a.id; w.lock(a.id, w.ptys.get('A')!); await w.pass(4_000)
      expect(w.drawn()).toEqual(['A k1 left'])
      w.say('A', a); act(a, 'interacted'); await w.pass(3_000)
      expect(w.drawn()).toEqual(['A k1 working'])
    }
    act(a, 'completed'); await w.pass(2_000)
    await w.crash([{ id: 'A' }]); await w.pass(3_000)
    expect(w.stored()).toEqual(['k1 A done'])
  })
})
