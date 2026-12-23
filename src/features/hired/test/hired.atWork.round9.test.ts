/**
 * THE RAIL UNDER AT WORK WITH HIRED'S OWN CAMPS: a Claude job awaiting input beside a working helper. The job
 * stops; its unread STOPPED row is NEEDS ATTENTION to the journal, while the
 * Claude-job camp's own filter (needsLook: needs-input or failed) drops it.
 * The rail drew the row with no camp to look its words up in, and threw.
 * Every hired state, for both camps, alone and beside a working helper, is
 * drawn: no throw, every section's number its rows (one view since 2026-12-21).
 */
import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QuestRail } from '../../../renderer/components/QuestRail'
import type { Mercenary, Session } from '@shared/types'
import { campsFor } from '../renderer'
import { hiredWorkList, type HiredJob, type HiredState } from '../core'
import { mercWork } from '@core/subagents'

const NOW = Date.now()
const STATES: HiredState[] = ['working', 'needs-input', 'done', 'failed', 'stopped', 'lost-contact', 'outcome-unknown', 'ended-unknown']
const job = (n: number, state: HiredState, agent: 'codex' | 'claude', over: Partial<HiredJob> = {}): HiredJob => ({
  id: agent === 'claude' ? `claude-job:${String(n).padStart(8, '0')}` : `job-${n}`, paneId: 'p23', route: 'output', task: `Job ${n}`, prompt: null, state,
  startedAt: NOW - 20 * 60_000, finishedAt: state === 'working' ? null : NOW - n * 60_000,
  lastCommand: null, answer: null, model: 'm', effort: null, provider: null, file: '', agent, ...over,
} as HiredJob)
const helper: Mercenary = { agentId: 'a0000000000000001', label: 'Helper', agentType: null, model: null, state: 'working', currentTool: 'Bash', tokens: 0, hasReport: false, finishedAt: null, startedAt: NOW - 60_000, parentKey: null }
const pane = (mercs: Mercenary[]) => ({ id: 'p23', slot: 23, title: 'P23', agentId: 'claude', mercs }) as unknown as Session

function draw(jobs: HiredJob[], mercs: Mercenary[], mode: 'all' | 'active'): string {
  const byId = new Map(jobs.map((j) => [j.id, j]))
  return renderToStaticMarkup(createElement(QuestRail, {
    sessions: [pane(mercs)], activeId: 'p23', mode, followActive: true, camps: () => campsFor(jobs, byId, null), now: NOW,
    onSetting: () => {}, onOpenReport: async () => null, onRevealReport: () => {}, onClear: () => {},
  } as never))
}

function check(jobs: HiredJob[], mercs: Mercenary[], what: string): void {
  for (const mode of ['all', 'active'] as const) {
    let html = ''
    expect(() => { html = draw(jobs, mercs, mode) }, `${what} ${mode}`).not.toThrow()
    // 2026-12-21: the always-active log's two sections, each number its rows (AT WORK's last-minute tail uncounted).
    const parts = html.split(/<div class="qgroup (?=q(?:needs|work)")/).slice(1)
    expect(parts.length, `${what} ${mode}: a section drawn`).toBeGreaterThan(0)
    for (const part of parts) {
      const head = /<span class="qsec-word"[^>]*>(?:<span[^>]*><\/span>)?([^<]+)<\/span>(?:<span class="qgroup-n">(\d+)<\/span>)?/.exec(part)
      if (!head) continue
      const rows = part.split(' data-quest="').slice(1).filter((c) => !/^[^"]*" class="[^"]*q-std-just-ended/.test(c)).length
      expect(Number(head[2] ?? 0), `${what} ${mode} ${head[1]}`).toBe(rows)
    }
  }
}

describe('hired camps under AT WORK', () => {
  it('the Claude job stopped (unread) beside a working helper: NEEDS YOU, drawn, no throw', () => {
    const jobs = [job(1, 'stopped', 'claude')]
    check(jobs, [helper], 'P23')
    const html = draw(jobs, [helper], 'active')
    expect(html).toContain('! NEEDS YOU')
    expect((html.match(/ data-quest="/g) ?? []).length).toBe(2)
  })

  it('every state of both kinds, alone, beside a working helper, and all mixed', () => {
    for (const s of STATES) {
      for (const agent of ['codex', 'claude'] as const) {
        check([job(1, s, agent)], [], `${agent} ${s}`)
        check([job(1, s, agent)], [helper], `${agent} ${s} beside a helper`)
        check([job(1, s, agent, { seen: true } as Partial<HiredJob>)], [helper], `${agent} ${s} seen`)
      }
    }
    check(STATES.flatMap((s, i) => [job(i, s, 'codex'), job(i + 20, s, 'claude')]), [helper], 'mixed')
  })
})

describe('a restored working job not read again yet (held, round 9)', () => {
  it('keeps its AT WORK row and is in no busy count', () => {
    const list = hiredWorkList([job(1, 'working', 'codex', { checkedAt: Date.now() - 60_000 } as Partial<HiredJob>), job(2, 'working', 'codex')])
    expect(list.mercs).toHaveLength(2)
    expect(mercWork([list]).out).toBe(1)
  })
})
