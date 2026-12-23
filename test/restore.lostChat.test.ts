/**
 * A PANE THAT WAS OPEN COMES BACK (most were
 * gone after a restart). Claude Code writes a chat's file at its first prompt
 * and deletes old ones, so "no file" says nothing about the pane. Through the
 * real restore, lifecycle and save.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('node-pty', () => ({ spawn: () => { throw new Error('no pty') } }))
import { EMPTY_LAYOUT, parseLayout, serializeLayout, type PersistedLayout, type PersistedPane } from '@core/layout'
import { newRecord } from '@core/quests'
import { lostChatSay } from '@core/standby'
import { createBoard } from '../src/main/board'
import { freshConversationExists, isResumable } from '../src/main/layout'
import { createEventBus } from '../src/main/events'
import { createLifecycle, type LifecycleDeps } from '../src/main/lifecycle'
import { createOwedReads } from '../src/main/owedReads'
import type { Pane } from '../src/main/panes'
import { createPrefs } from '../src/main/prefs'
import { QuestStore } from '../src/main/quests'
import { createRestore } from '../src/main/restore'
import { layoutPanes } from '../src/main/snapshot'
import { SessionWatcher } from '../src/main/watcher'

const A = '11111111-1111-4111-8111-111111111111'
const B = '22222222-2222-4222-8222-222222222222'
const T = '77777777-7777-4777-8777-777777777777'
const HAD = 'New chat. Claude Code no longer has the old one.'
const saved = (id: string, slot: number, extra: Partial<PersistedPane> = {}): PersistedPane =>
  ({ id, cwd: `/w/p${slot}`, slot, account: null, railPinned: false, archetype: null, agentId: 'claude', model: 'opus', ...extra }) as PersistedPane

/** `files`: the chats Claude Code has. `drive`: false while the login's folder is not there. */
function start(layout: PersistedLayout, files: Set<string>, mode: 'all' | 'demand' = 'demand', grouped: string[] = [], drive = true) {
  const panes = new Map<string, Pane>()
  const board = createBoard()
  const prefs = createPrefs({})
  prefs.setSetting('restoreMode', mode)
  const spawned: Array<{ id: string; args: string[] }> = []
  let told: PersistedLayout | null = null
  const life = createLifecycle({
    panes, board, prefs, killPty: vi.fn(), push: vi.fn(),
    spawnPty: (async (o: { id: string; args: string[] }) => { spawned.push({ id: o.id, args: [...o.args] }); return {} }) as never,
    ptyPid: () => null, loginShellPath: async () => '/bin', processTable: async () => new Map(), killTree: () => [], sendExit: () => {}, settled: () => true,
  } as LifecycleDeps)
  const restore = createRestore({
    panes, board, prefs, slices: [], isResumable: (p) => isResumable(p, (f) => { if (drive && [...files].some((x) => f.endsWith(`${x}.jsonl`))) return { size: 1 }; throw Object.assign(new Error('none'), { code: 'ENOENT' }) }, () => drive),
    createSession: (cwd, account, o) => life.createSession(cwd, account, o), keepUnstarted: (cwd, account, o) => life.keepUnstarted(cwd, account, o),
    member: (_l, id) => ({ grouped: grouped.includes(id) }), restored: (l) => { told = l }, push: () => {}, parked: () => life.standby.size,
  })
  const open = async (id: string) => { board.stage = { active: id, pinned: [] }; life.wakeVisible(); await vi.waitFor(() => expect(spawned.some((s) => s.id === id)).toBe(true)); await new Promise((r) => setTimeout(r, 0)) }
  const save = (): PersistedLayout => parseLayout(JSON.stringify(serializeLayout({
    ...EMPTY_LAYOUT, stage: { active: board.stage.active, pinned: [...board.stage.pinned] },
    panes: layoutPanes(panes.values(), (p) => freshConversationExists(p, () => { if (!files.has(p.adoptedId!)) throw new Error('none'); return { size: 1 } })),
  } as never)))!
  return { panes, life, spawned, open, save, told: () => told, run: () => restore.run(layout) }
}
const board = (...panes: PersistedPane[]): PersistedLayout => ({ ...EMPTY_LAYOUT, panes })

beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); vi.spyOn(SessionWatcher.prototype, 'start').mockImplementation(() => {}) })
afterEach(() => vi.restoreAllMocks())

describe('a pane nobody has typed in', () => {
  it('comes back as it was, on STANDBY, says nothing, and starts a new chat when opened: restart after restart', async () => {
    let layout = board(saved(A, 1, { label: 'FERN', railPinned: true, account: null }), saved(B, 2))
    for (let i = 0; i < 3; i++) {
      const h = start(layout, new Set())
      await h.run()
      expect([...h.panes.values()].map((p) => [p.id, p.slot, p.label, p.railPinned])).toEqual([[A, 1, 'FERN', true], [B, 2, null, false]])
      expect(h.spawned).toEqual([])
      expect(h.panes.get(A)!.lostChat!.say).toBeNull()
      // Its quests and its features' work are its own still: they are told of every pane.
      expect(h.told()!.panes.map((p) => p.id)).toEqual([A, B])
      await h.open(A)
      const args = h.spawned.find((s) => s.id === A)!.args
      expect(args).toContain('--session-id')
      expect(args).not.toContain('--resume')
      expect(args).not.toContain(A)
      layout = h.save()
      expect(layout.panes.map((p) => p.id)).toEqual([A, B])
    }
  })
})

describe('a pane whose chat Claude Code has deleted', () => {
  const used = saved(A, 1, { firstModel: 'claude-opus-5-6', lastPromptAt: 5 })
  it('says so until its owner writes in it, over a restart before that, and then never again', async () => {
    const h = start(board(used), new Set())
    await h.run()
    expect(h.life.standby.has(A)).toBe(true)
    // Quit without opening it.
    const files = new Set<string>()
    const again = start(h.save(), files)
    await again.run()
    expect(again.panes.get(A)!.lostChat).toEqual({ id: A, say: HAD })
    await again.open(A)
    expect(again.panes.get(A)!.lostChat!.say).toBe(HAD)
    again.life.markPrompt(A)
    expect(again.panes.get(A)!.lostChat!.say).toBeNull()
    // Its new chat has begun: from here on that is the one resumed.
    const fresh = again.panes.get(A)!.adoptedId!
    files.add(fresh)
    const l = again.save()
    expect(l.panes[0]).toMatchObject({ id: A, resumeId: fresh })
    const last = start(l, files)
    await last.run()
    expect(last.panes.get(A)!.lostChat).toBeUndefined()
    await last.open(A)
    expect(last.spawned[0]!.args).toEqual(expect.arrayContaining(['--resume', fresh]))
  })
  it('its file is back at the next start: the old chat is resumed', async () => {
    const h = start(board(used), new Set())
    await h.run()
    const next = start(h.save(), new Set([A]))
    await next.run()
    await next.open(A)
    expect(next.spawned[0]!.args).toEqual(expect.arrayContaining(['--resume', A]))
  })
  it('a terminal\'s chat: the pane keeps its own id, and the old chat\'s is saved until a new one begins', async () => {
    const h = start(board(saved(A, 1, { resumeId: T, firstModel: 'claude-opus-5-6' })), new Set())
    await h.run()
    expect(h.save().panes[0]).toMatchObject({ id: A, resumeId: T })
  })
})

it('RESTORE at ALL AT ONCE: it starts a new chat right away, a second restart included', async () => {
  let layout = board(saved(A, 1), saved(B, 2))
  for (let i = 0; i < 2; i++) {
    const h = start(layout, new Set([B]), 'all')
    await h.run()
    expect(h.spawned.map((s) => [s.id, s.args.includes('--resume')])).toEqual([[A, false], [B, true]])
    layout = h.save()
  }
})

it('the login\'s folder is on a drive that is not connected: its chat is waited for, and resumed once it is back', async () => {
  const used = saved(A, 1, { firstModel: 'claude-opus-5-6', lastPromptAt: 5 })
  const away = start(board(used, saved(B, 2)), new Set([A]), 'all', [], false)
  await away.run()
  expect(away.life.standby.has(A)).toBe(true)
  expect(away.panes.get(A)!.lostChat).toBeUndefined()
  // Nobody ever wrote in this one: nothing to wait for.
  expect(away.spawned.map((s) => [s.id, s.args.includes('--resume')])).toEqual([[B, false]])
  const back = start(away.save(), new Set([A]), 'all')
  await back.run()
  expect(back.spawned.find((s) => s.id === A)!.args).toEqual(expect.arrayContaining(['--resume', A]))
})

it('one of a summoned pair starts at once, as its partner does', async () => {
  const h = start(board(saved(A, 1), saved(B, 2)), new Set([A]), 'demand', [A, B])
  await h.run()
  expect(h.spawned.map((s) => s.id)).toEqual([A, B])
})

it('what it says is never more than is known', () => {
  expect(lostChatSay({ model: 'claude-opus-5-6', prompted: 5 })).toBe(HAD)
  expect(lostChatSay({ model: null, prompted: 5 })).toBe('New chat. No earlier one was found.')
  expect(lostChatSay({ model: null, prompted: null })).toBeNull()
})

it('its quests stay with it: none is detached, and a second restart changes none of them', async () => {
  const quests = new QuestStore({ file: null })
  const helper = (id: string, over: object) => newRecord('helper', id, { profile: null, sessionId: A, paneId: A, generation: 0, ownerProof: 'launched', title: id, attemptId: `uuid:${id}`, startedAt: 1, lastObservedAt: 2, ...over })
  quests.settle(A, [helper('00000000000000a1', { state: 'failed', endedAt: Date.now() }), helper('00000000000000a2', { state: 'working' })], true)
  let layout = board(saved(A, 1, { firstModel: 'claude-opus-5-6' }))
  const seen: string[] = []
  for (let i = 0; i < 2; i++) {
    const h = start(layout, new Set())
    const owed = createOwedReads({ quests, panes: h.panes, events: createEventBus(), noticeDir: null, sleep: async () => {} })
    owed.expect(layout)
    await h.run()
    expect(quests.detachMissing(new Set(h.panes.keys()))).toBe(0)
    await owed.start()
    const all = quests.all()
    expect(all.map((r) => [r.paneId, r.detachedAt])).toEqual([[A, null], [A, null]])
    seen.push(JSON.stringify(all.map((r) => [r.nativeId, r.state, r.attemptId, r.endedAt])))
    layout = h.save()
  }
  expect(seen[0]).toContain('"00000000000000a1","failed"')
  expect(seen[1]).toBe(seen[0])
})
