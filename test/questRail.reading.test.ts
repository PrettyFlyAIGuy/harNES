/** READING HISTORY: said of a pane whose past is still being read, and never of one that has none. */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuestRail, READING_CHATS } from '../src/renderer/components/QuestRail'
import { DEMO_PANES } from '../src/main/demo'
import { makePane } from './helpers/pane'
import { QuestStore } from '../src/main/quests'
import { buildSessions } from '../src/main/snapshot'
import { SessionWatcher } from '../src/main/watcher'
import { askKey } from '@core/questView'
import type { Mercenary, Session } from '@shared/types'

const T = Date.UTC(2026, 11, 22, 8)
vi.stubGlobal('document', { hidden: false })

const helper = { agentId: 'a1', label: 'Count the ferns', agentType: 'general-purpose', model: null, state: 'working', currentTool: null, tokens: 0, hasReport: false, startedAt: T - 60_000, finishedAt: null, parentKey: null } as unknown as Mercenary
/** A pane as main sends it: null is "never", absent is "not said". */
function says(over: Partial<Session>): boolean {
  const s = { ...DEMO_PANES[0]!, id: 'p1', slot: 1, kind: 'agent', agentId: 'claude', mercs: [], status: 'idle', needsReason: null, readingHistory: true, lastPromptAt: null, lastActivityAt: null, ...over } as unknown as Session
  return renderToStaticMarkup(createElement(QuestRail, {
    sessions: [s], activeId: 'p1', camps: () => [], now: T, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
  } as never)).includes(READING_CHATS)
}

describe('READING HISTORY', () => {
  it.each<[string, Partial<Session>]>([
    ['nothing typed, nothing happened', {}],
    ['its trust question answered, which counts as typed in', { lastPromptAt: T - 5_000, lastActivityAt: T - 5_000 }],
    ['a helper at work already', { mercs: [helper] }],
  ])('is not said of a pane with no past: %s', (_what, over) => {
    expect(says({ hasPast: false, ...over })).toBe(false)
  })
  it.each<[string, Partial<Session>]>([
    ['has a past', { hasPast: true }],
    ['does not say either way', {}],
  ])('is said, while it is being read, of a pane that %s', (_what, over) => {
    expect(says(over)).toBe(true)
    // And no longer once it has been read.
    expect(says({ ...over, readingHistory: false })).toBe(false)
  })
})

/** Main's side: the pane's own conversation says whether there is a past, on real files. */
describe('has a pane a past to read', () => {
  const S = '99999999-2222-3333-4444-888888888888', SLUG = '-w-ferns'
  let root: string, open: SessionWatcher[]
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'past-')); open = [] })
  afterEach(() => { for (const w of open) w.dispose(); fs.rmSync(root, { recursive: true, force: true }) })
  const watch = () => { const w = new SessionWatcher(S, SLUG, () => {}, root, null, new QuestStore({ file: path.join(root, 'quests.json') })); open.push(w); return w }
  const write = () => { fs.mkdirSync(path.join(root, SLUG), { recursive: true }); fs.writeFileSync(path.join(root, SLUG, `${S}.jsonl`), `${JSON.stringify({ type: 'user', timestamp: new Date(T).toISOString(), message: { role: 'user', content: 'Count the ferns' } })}\n`) }
  const sent = (pane: object) => buildSessions({ panes: [makePane({ id: 'a', ...pane })], parked: () => false, contestedExempt: new Set(), readingHistory: () => true })[0]!.hasPast

  it('not a new one, before its first prompt or after it', async () => {
    const w = watch()
    expect(w.hasPast()).toBe(false)
    await w.read()
    expect(sent({ watcher: w })).toBe(false)
    write()
    await w.read()
    expect(sent({ watcher: w })).toBe(false)
  })
  it('one that comes back to its conversation', async () => {
    write()
    const w = watch()
    await w.read()
    expect(sent({ watcher: w })).toBe(true)
    // Moved on to another conversation: the old one is still read.
    expect(sent({ watcher: null, retired: [w] })).toBe(true)
  })
  it('a Codex pane has no Claude conversation, and none is ever read for it', () => {
    expect(sent({ agentId: 'codex', watcher: null })).toBe(false)
  })
})

it('while a quest is undecided, nothing says there is none: neither in its pane nor over every pane; once decided it is said again', () => {
  const m = { ...helper, state: 'left', finishedAt: T - 30_000, receipt: { state: 'unconfirmed', at: null } } as unknown as Mercenary
  const html = (follow: boolean, asks: object, mercs = [m]) => renderToStaticMarkup(createElement(QuestRail, {
    sessions: [{ ...DEMO_PANES[0]!, id: 'p1', slot: 3, kind: 'agent', agentId: 'claude', mercs, status: 'idle', needsReason: null, readingHistory: false, hasPast: true, lastPromptAt: null, lastActivityAt: null }],
    activeId: follow ? 'p1' : null, asks, camps: () => [], now: T, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
  } as never))
  const reading = { [askKey('own', m)]: 'reading' }
  expect(html(true, reading)).toContain('Still reading this chat.')
  for (const follow of [true, false]) {
    expect(html(follow, reading)).not.toContain('NO ACTIVE QUESTS')
    expect(html(follow, { [askKey('own', m)]: 'filed' })).toContain('NO ACTIVE QUESTS')
    expect(html(follow, {}, [])).toContain('NO ACTIVE QUESTS')
  }
})
