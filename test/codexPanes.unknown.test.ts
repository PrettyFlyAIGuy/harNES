/** WHEN NOBODY CAN SAY WHOSE A CODEX CHAT IS: it is read all the same, stands under OWNER UNKNOWN, and moves once on proof. */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { questKey } from '@core/quests'
import { askKey } from '@core/questView'
import { ownerUnknownRows, readerSessions } from '../src/main/reading'
import { AskBook } from '../src/main/askBook'
import { CodexWorld, type Chat } from './helpers/codexWorld'

let w: CodexWorld
beforeEach(() => { w = new CodexWorld() })
afterEach(() => { w.dispose() })
const lists = () => [...[...w.panes.values()].map((p) => p.lastReading?.mercs ?? []), ownerUnknownRows(w.panes.values(), w.quests)]
/** Two panes, one chat of theirs run by the daemon with a helper in it. */
const unknown = async (): Promise<Chat> => {
  w.pane('A'); w.pane('B'); const a = w.chat('A', 'server')
  await w.pass(2_000); w.say(null, a); w.helper(a, 'k1'); await w.pass(2_000)
  expect(w.drawn()).toEqual(['? k1 working'])
  return a
}
const proveA = async (a: Chat) => { w.unlock(a.id); w.later(1_000); w.lock(a.id, w.ptys.get('A')!); await w.pass(4_000) }

describe('under OWNER UNKNOWN', () => {
  it.each(['server', 'no locks'])('%s: every helper once, no pane wears another\'s title or model', async (how) => {
    w.locks = how === 'server'
    w.pane('A'); w.pane('B'); const a = w.chat('A', 'server'); const b = w.chat('B', 'server')
    await w.pass(2_000); w.say(null, a); w.helper(a, 'k1'); await w.pass(9_000); w.say(null, b); w.helper(b, 'k2'); await w.pass(25_000)
    expect(w.drawn()).toEqual(['? k1 working', '? k2 working'])
    expect(w.stored()).toEqual(['k1 ? working', 'k2 ? working'])
    expect([w.model('A'), w.model('B')]).toEqual([null, null])
  })
  it('a pane that had a chat of its own is not said to be in it still, and keeps its helpers', async () => {
    w.pane('A'); const a = w.chat('A', 'server'); await w.pass(2_000); w.say(null, a); w.helper(a, 'k1'); await w.pass(2_000)
    expect(w.model('A')).not.toBeNull()
    w.later(60_000); w.pane('B'); await w.pass(); const x = w.chat('B', 'server'); await w.pass(2_000); w.say(null, x); await w.pass(2_000)
    expect(w.model('A')).toBeNull()
    expect(w.drawn()).toEqual(['A k1 working'])
    w.ends(a, 'k1'); await w.pass()
    expect(w.drawn()).toEqual(['A k1 paid'])
  })
  it('one that ends asks nobody when its agent was told, and one cut off asks once and can be dismissed', async () => {
    const a = await unknown()
    w.helper(a, 'k2'); await w.pass(); w.ends(a, 'k2'); await w.pass()
    expect(w.drawn()).toEqual(['? k1 working', '? k2 paid'])
    for (const id of ['A', 'B']) { w.ptys.delete(id); w.panes.get(id)!.diedAt = w.now }
    await w.pass(3_000)
    expect(w.drawn()).toEqual(['? k1 left', '? k2 paid'])
    const m = lists().flat().find((x) => x.agentId === 'k1')!
    expect(m.receipt?.state).toBe('none')
    expect(w.quests.clearOwnerless(readerSessions(w.panes.values()), [{ id: 'k1', attempt: m.attempt ?? null, session: m.session ?? null, profile: null }])).toBe(1)
    await w.pass(3_000)
    expect(w.drawn()).toEqual(['? k2 paid'])
    await w.crash([{ id: 'A' }, { id: 'B' }]); await w.pass(3_000)
    expect(w.drawn().filter((x) => x.includes('k1'))).toEqual([])
  })
  it.each(['server', 'no locks'])('%s: a chat opened again that could be either pane\'s does not become the last one\'s', async (how) => {
    w.locks = how === 'server'
    w.pane('Z'); const old = w.chat('Z', 'server'); w.say('Z', old); await w.pass(2_000); await w.crash([])
    w.later(3_600_000); w.pane('A'); w.pane('B'); await w.pass(2_000)
    w.unlock(old.id); w.lock(old.id, 900); w.say(null, old); w.helper(old, 'k1'); await w.pass(70_000)
    expect(w.drawn()).toEqual(['? k1 working'])
    w.close('A'); await w.pass(70_000)
    expect(w.drawn()).toEqual(['? k1 working'])
    expect(w.model('B')).toBeNull()
  })
  it.each(['server', 'no locks'])('%s: the only pane, its agent dead and opened again on a new chat, is one pane and not two', async (how) => {
    w.locks = how === 'server'
    w.pane('A'); w.chat('A', 'server'); await w.pass(5_000)
    const p = w.panes.get('A')!
    w.ptys.delete('A'); p.diedAt = w.now; w.later(300)
    // Both within one look: the first launch is seen to have ended only now.
    w.procs.set(8_000, { ppid: 1, command: 'codex' }); w.ptys.set('A', 8_000); p.diedAt = null; p.startedAt = w.now; p.launched = { line: '', at: w.now }
    const n = w.chat('A', 'server'); w.say('A', n); w.helper(n, 'k1'); await w.pass(5_000)
    expect(w.drawn()).toEqual(['A k1 working'])
    expect(w.model('A')).toBe(`model-${n.id.slice(-4)}`)
  })
  it('one of the two panes closes and the chat is let go: its helper is over, not at work for good', async () => {
    const a = await unknown()
    // The other way round first: a lock alone that goes says nothing.
    w.unlock(a.id); await w.pass(5_000)
    expect(w.drawn()).toEqual(['? k1 working'])
    w.lock(a.id, 900); w.close('A'); await w.pass(5_000)
    expect(w.drawn()).toEqual(['? k1 working'])
    w.unlock(a.id); await w.pass(5_000)
    expect(w.drawn()).toEqual(['? k1 left'])
  })
  it('stays unknown after a restart, though only one of the panes is started then', async () => {
    const a = await unknown()
    await w.crash([{ id: 'A' }]); await w.pass(3_000)
    w.unlock(a.id); w.lock(a.id, 900); await w.pass(5_000)
    expect(w.drawn()).toEqual(['? k1 left'])
    expect(w.model('A')).toBeNull()
  })
  it('survives a restart, at work or ended', async () => {
    const a = await unknown()
    w.helper(a, 'k2'); await w.pass()
    await w.crash([{ id: 'A' }, { id: 'B' }]); await w.pass(3_000)
    expect(w.drawn()).toEqual(['? k1 left', '? k2 left'])
    expect(w.stored()).toEqual(['k1 ? stopped', 'k2 ? stopped'])
  })
})

describe('on proof it moves', () => {
  it('to its pane, once, and is asked for under the same name', async () => {
    const a = await unknown()
    const before = lists().flat().map((m) => askKey('own', m))
    await proveA(a)
    expect(w.drawn()).toEqual(['A k1 working'])
    expect(w.stored()).toEqual(['k1 A working'])
    expect(lists().flat().map((m) => askKey('own', m))).toEqual(before)
    expect(w.model('A')).toBe(`model-${a.id.slice(-4)}`)
  })
  it('with what the owner did to it: dismissed stays dismissed, seen stays seen', async () => {
    const a = await unknown()
    w.helper(a, 'k2'); await w.pass(); w.ends(a, 'k1'); w.ends(a, 'k2'); await w.pass()
    const of = (id: string) => w.quests.all().find((r) => r.nativeId === id)!
    w.quests.markSeen(questKey(of('k1')), of('k1').attemptId); w.quests.clear(questKey(of('k2')), of('k2').attemptId)
    await proveA(a)
    expect(w.drawn()).toEqual(['A k1 paid'])
    expect([of('k1').paneId, of('k1').seenAttempt]).toEqual(['A', of('k1').attemptId])
    expect(of('k2').clearedAttempt).toBe(of('k2').attemptId)
  })
  it('and one that asked already does not ask again', async () => {
    const a = await unknown()
    w.panes.get('A')!.launched = { line: '', at: w.now }; w.panes.get('B')!.launched = { line: '', at: w.now }
    await w.pass()
    expect(w.drawn()).toEqual(['? k1 left'])
    const book = new AskBook()
    const tick = () => {
      for (const p of w.panes.values()) book.note(p.id, [{ kind: 'own', mercs: p.lastReading?.mercs ?? [] }], false, w.now)
      book.note('unknown', [{ kind: 'own', mercs: ownerUnknownRows(w.panes.values(), w.quests) }], false, w.now)
    }
    for (let i = 0; i < 5; i++) { tick(); await w.pass(30_000) }
    const state = () => book.saved().map((x) => [x.key, x.state, x.since])
    const n = state()
    expect(n.map((x) => x[1])).toEqual(['asks'])
    await proveA(a); tick()
    expect(w.drawn()).toEqual(['A k1 left'])
    // The same ask, begun when it was: nothing rings again.
    expect(state()).toEqual(n)
  })
  it('from a pane it was only taken to be of', async () => {
    w.lsofFails = true
    // A was moved here from another folder: harNES does not know it, and nobody answers.
    w.pane('A', '/work/other'); w.pane('B'); const a = w.chat('A', 'itself', '/work/same'); await w.pass(22_000)
    w.say(null, a); w.helper(a, 'k1'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['B k1 working'])
    w.lsofFails = false; await w.pass(10_000)
    expect(w.drawn()).toEqual(['A k1 working'])
    expect(w.stored()).toEqual(['k1 A working'])
  })
})

describe('what a look can and cannot say', () => {
  it('no answer takes nothing back', async () => {
    w.pane('A'); w.pane('B'); const a = w.chat('A'); w.say('A', a); w.helper(a, 'k1'); await w.pass(3_000)
    w.lsofFails = true; w.ends(a, 'k1'); w.helper(a, 'k2'); await w.pass(150_000)
    expect(w.drawn()).toEqual(['A k1 paid', 'A k2 working'])
    fs.renameSync(path.join(w.home, 'thread-writer-locks'), path.join(w.home, 'gone')); await w.pass(70_000)
    expect(w.drawn()).toEqual(['A k1 paid', 'A k2 working'])
  })
  it('no answer from the start: the only pane has it as before, one of two is not guessed', async () => {
    w.lsofFails = true
    w.pane('S', '/work/alone'); const s = w.chat('S'); w.say('S', s); w.helper(s, 'k0')
    w.pane('A'); w.pane('B'); const a = w.chat('A'); w.say(null, a); w.helper(a, 'k1'); await w.pass(25_000)
    expect(w.drawn()).toEqual(['? k1 working', 'S k0 working'])
    w.lsofFails = false; await w.pass(8_000)
    expect(w.drawn()).toEqual(['A k1 working', 'S k0 working'])
  })
  it('a server started inside a pane is not that pane\'s own', async () => {
    w.pane('A'); w.pane('B'); w.procs.set(901, { ppid: w.ptys.get('A')!, command: 'codex app-server --listen unix://' })
    const b = w.chat('B'); w.held.set(b.id, 901); w.say(null, b); w.helper(b, 'k1'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['? k1 working'])
  })
  it('nor is a Codex that its agent started', async () => {
    w.pane('A'); const a = w.chat('A'); w.say('A', a); await w.pass(3_000)
    w.procs.set(50, { ppid: w.ptys.get('A')!, command: '/bin/zsh' }); w.procs.set(51, { ppid: 50, command: 'codex' })
    const x = w.chat('A'); w.held.set(x.id, 51); w.say(null, x, 'wrong'); await w.pass(5_000)
    expect(w.panes.get('A')!.chat?.file).toBe(a.file)
  })
  it('a lock left behind and taken up again is asked about when the pane\'s process changes', async () => {
    w.pane('A'); w.pane('B'); const a = w.chat('A'); w.held.delete(a.id); await w.pass(10_000)
    w.say(null, a); w.helper(a, 'k1'); await w.pass(2_000)
    expect(w.drawn()).toEqual(['? k1 working'])
    // Its folder does not change: the same file, held anew.
    w.procs.set(6_000, { ppid: 1, command: 'codex' }); w.ptys.set('A', 6_000); w.held.set(a.id, 6_000); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working'])
  })
  it('a chat begun and not written to: the pane keeps its rows, and there is nothing to open again', async () => {
    w.pane('A'); const a = w.chat('A'); w.say('A', a); w.helper(a, 'k1'); await w.pass(3_000)
    expect(w.panes.get('A')!.chatUnwritten).toBe(false)
    const n = w.chat('A'); await w.pass(3_000)
    expect(w.panes.get('A')!.chatUnwritten).toBe(true)
    expect(w.drawn()).toEqual(['A k1 working'])
    w.say('A', n); await w.pass(2_000)
    expect(w.panes.get('A')!.chatUnwritten).toBe(false)
  })
  it('a helper begun and its pane closed within a second, right after /new, is on record (47)', async () => {
    w.pane('A'); const a = w.chat('A'); w.say('A', a); await w.pass(5_000)
    const seen: string[] = []
    const q = w.quests as unknown as { onRecord: (r: { nativeId: string; paneId: string | null; state: string }) => void }
    q.onRecord = (r) => seen.push(`${r.nativeId} ${r.paneId} ${r.state}`)
    const n = w.chat('A'); w.say('A', n); w.helper(n, 'k9'); w.close('A'); await w.pass(4_000)
    expect(new Set(seen.map((x) => x.split(' ').slice(0, 2).join(' ')))).toEqual(new Set(['k9 A']))
  })
  it('nothing is written to the locks', async () => {
    const before = await unknown().then(() => fs.readdirSync(path.join(w.home, 'thread-writer-locks')))
    fs.chmodSync(path.join(w.home, 'thread-writer-locks'), 0o500)
    await w.pass(130_000)
    expect(fs.readdirSync(path.join(w.home, 'thread-writer-locks'))).toEqual(before)
    fs.chmodSync(path.join(w.home, 'thread-writer-locks'), 0o700)
  })
})

describe('a pane, its agent and its chat change places', () => {
  it.each([false, true])('a closed pane\'s chat goes on in another, typed, served by the daemon (another pane beside: %s): the new helper is at work and on record (67)', async (beside) => {
    w.pane('Z'); const z = w.chat('Z', 'server'); await w.pass(2_000); w.say(null, z); w.helper(z, 'k1'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['Z k1 working'])
    w.close('Z'); w.unlock(z.id); await w.pass(5_000); w.later(1_800_000)
    w.pane('A'); if (beside) w.pane('B')
    await w.pass(3_000); w.lock(z.id, 900); await w.pass(2_000); w.say(null, z); w.helper(z, 'k2'); await w.pass(4_000)
    expect(w.drawn().filter((x) => x.includes('k2'))).toEqual(['? k2 working'])
    expect(w.stored()).toContain('k2 ? working')
    w.ends(z, 'k2'); await w.pass(3_000)
    expect(w.stored()).toContain('k2 ? done')
    expect(w.stored().filter((x) => x.startsWith('k1'))).toHaveLength(1)
  })
  it('its agent held its own chat, is opened again by name and is served by the daemon now: /new shows the new chat (68)', async () => {
    const p = w.pane('A'); const a = w.chat('A'); await w.pass(2_000); w.say('A', a); w.helper(a, 'k1'); await w.pass(3_000); w.ends(a, 'k1'); await w.pass()
    w.kill(w.ptys.get('A')!); w.later(2_000)
    w.procs.set(8_100, { ppid: 1, command: 'codex' }); w.ptys.set('A', 8_100); p.launched = { line: '', at: w.now }; p.reopened = a.id; w.lock(a.id, 900); await w.pass(3_000)
    expect(p.chat?.file).toBe(a.file)
    const n = w.chat('A', 'server'); await w.pass(2_000); w.say('A', n); w.helper(n, 'k3'); await w.pass(4_000)
    expect(w.model('A')).toBe(`model-${n.id.slice(-4)}`)
    expect(w.drawn()).toEqual(['A k1 paid', 'A k3 working'])
  })
  it('a Claude pane with no watcher yet keeps the reading it has (69)', async () => {
    const held = { title: 'Count the ferns', model: 'claude-opus', effort: null, stopReason: null, lastTurnId: 'u1', tasksCompleted: 2, lastHumanAt: 5, mercs: [], contextUsed: 40, contextWindow: 200, contextInferred: false }
    const p = w.pane('C', '/work/claude', { agentId: 'claude', lastReading: held })
    await w.pass(3_000)
    expect(p.lastReading).toEqual(held)
  })
})

describe('the first prompt long after the chat was opened: its record is filed under the day it began (51)', () => {
  const DAY = 86_400_000
  it.each([['two days', 2, 'itself'], ['three days', 3, 'server'], ['ten days', 10, 'itself'], ['ten days', 10, 'no locks']] as const)('%s ago (%s, %s): its helper shows with the next looks', async (_name, days, how) => {
    w.locks = how !== 'no locks'
    w.pane('A'); const a = w.chat('A', how === 'server' ? 'server' : 'itself'); await w.pass(3_000)
    for (let d = 0; d < days; d++) { w.later(DAY); await w.pass(3_000) }
    w.say('A', a); w.helper(a, 'k1'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working'])
    expect(w.model('A')).toBe(`model-${a.id.slice(-4)}`)
  })
  it.each([2, 3, 10])('%i days ago, and the pane closed in the same second: on record all the same', async (days) => {
    w.pane('A'); const a = w.chat('A'); await w.pass(3_000)
    for (let d = 0; d < days; d++) { w.later(DAY); await w.pass(3_000) }
    const seen = new Set<string>()
    ;(w.quests as unknown as { onRecord: (r: { nativeId: string; paneId: string | null }) => void }).onRecord = (r) => seen.add(`${r.nativeId} ${r.paneId}`)
    w.say('A', a); w.helper(a, 'k1'); w.close('A'); await w.pass(3_000)
    expect([...seen]).toEqual(['k1 A'])
  })
  it('opened just before midnight, written in just after, and again two days on', async () => {
    w.later(new Date(2026, 11, 22, 23, 59, 58).getTime() - w.now)
    w.pane('A'); w.pane('B'); const a = w.chat('A'); const b = w.chat('B'); await w.pass(4_000)
    w.say('A', a); w.helper(a, 'k1'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working'])
    w.later(2 * DAY); await w.pass(3_000); w.say('B', b); w.helper(b, 'k2'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working', 'B k2 working'])
  })
  it('its first line written in two halves', async () => {
    w.pane('A'); const a = w.chat('A'); await w.pass(3_000); w.later(3 * DAY); await w.pass(3_000)
    fs.mkdirSync(path.dirname(a.file), { recursive: true }); fs.writeFileSync(a.file, '{"timestamp":"2026-12'); await w.pass(2_000)
    fs.writeFileSync(a.file, ''); fs.unlinkSync(a.file); w.say('A', a); w.helper(a, 'k1'); await w.pass(3_000)
    expect(w.drawn()).toEqual(['A k1 working'])
  })
})
