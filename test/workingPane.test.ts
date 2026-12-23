/**
 * A PANE WHOSE AGENT WORKS STAYS OUT OF NEEDS YOU (the owner's rule), on the
 * real demo board: what it left running waits with its uncollected quests, and
 * moves to NEEDS YOU in every place at once when the agent stops. A job waiting
 * for the owner's own answer counts at once: nobody else can give it.
 */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { needsYouList } from '@core/partyList'
import { mercTally } from '@core/subagents'
import type { Session } from '@shared/types'
import { DEMO_PANES } from '../src/main/demo'
import { QuestRail, leftWaits, paneMercLists } from '../src/renderer/components/QuestRail'
import type { QuestCamp } from '../src/renderer/feature'

const at = DEMO_PANES.findIndex((p) => p.title === 'emberly')
const demo = DEMO_PANES[at]!
const id = `demo-${at + 1}`
const pane = (o: Partial<Session>) => ({ id, slot: at + 1, title: demo.title, agentId: 'claude', kind: 'agent', status: demo.status, needsReason: null, mercs: demo.mercs, ...o }) as unknown as Session

/** The log, and the count the card, NEEDS YOU and YOUR TURN take, as App makes them. */
function board(s: Session, o: { left?: number; camps?: QuestCamp[] }) {
  const camps = o.camps ?? []
  const left = o.left ?? 0
  const html = renderToStaticMarkup(createElement(QuestRail, { sessions: [s], activeId: id, now: Date.now(), camps: () => camps, attention: () => (left ? 'PROCESSES STILL RUNNING' : null), attentionCount: () => left, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {} } as never))
  const count = mercTally(paneMercLists(s, camps), Date.now()).attention + (leftWaits(s) ? 0 : left)
  return { html, head: Number(/title="(\d+) needs? you">/.exec(html)?.[1]), count, needs: needsYouList([s] as never, () => ({ count, since: null })).length }
}

describe('EMBERLY, WORKING', () => {
  it('leaves processes running: under AT WORK, counted nowhere', () => {
    const b = board(pane({ agentStatus: 'working' }), { left: 1 })
    expect(b).toMatchObject({ head: 0, count: 0, needs: 0 })
    expect(b.html).toMatch(/AT WORK.*WAITING FOR ITS AGENT.*PROCESSES STILL RUNNING/)
    expect(b.html).not.toContain('! NEEDS YOU')
  })
  it('its agent stops: they and its own uncollected quest move to NEEDS YOU, in the log, the head and every count together', () => {
    const b = board(pane({ status: 'idle', agentStatus: 'idle' }), { left: 1 })
    expect(b).toMatchObject({ head: 2, count: 2, needs: 1 })
    expect(b.html).toMatch(/! NEEDS YOU.*PROCESSES STILL RUNNING.*find the dead CSS.*AT WORK/)
    expect(b.html).not.toContain('WAITING FOR ITS AGENT')
  })
  it('only a watch command keeps the card at WORKING: the processes ask; the quest has its hour (main/askBook)', () => {
    const b = board(pane({ status: 'working', agentStatus: 'idle' }), { left: 1 })
    expect(b).toMatchObject({ head: 1, count: 1, needs: 1 })
    expect(b.html).toMatch(/! NEEDS YOU.*PROCESSES STILL RUNNING.*AT WORK.*find the dead CSS/)
  })
  it('a job waiting for the owner\'s answer counts at once', () => {
    const job = { ...demo.mercs[0]!, agentId: 'claude-job:1a2b3c', state: 'left' as const, finishedAt: null }
    const camp = { key: 'jobs', title: 'CLAUDE JOBS', agentId: 'claude', mercs: [job], word: () => 'NEEDS INPUT', stalled: () => true, clearable: () => false, report: async () => null } as unknown as QuestCamp
    const b = board(pane({ agentStatus: 'working' }), { left: 1, camps: [camp] })
    expect(b).toMatchObject({ head: 1, count: 1, needs: 1 })
    expect(b.html).toMatch(/! NEEDS YOU.*NEEDS INPUT.*claude attach 1a2b3c.*AT WORK/)
  })
})
