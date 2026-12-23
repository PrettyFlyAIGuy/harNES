/** REVIEW: rows as the features really build them (absorb -> viewOf -> asMerc), placed by the one rule. */
import { describe, expect, it } from 'vitest'
import { absorb, asMerc, newBook, viewOf, type ShellRecord } from '../core'
import { questStanding } from '@core/questView'

const T0 = Date.parse('2026-12-21T10:00:00Z')
const MIN = 60_000
const iso = (t: number) => new Date(t).toISOString()
const L = (o: unknown) => JSON.stringify(o)
const launch = (id: string, at = T0, command = 'npm run build') => [
  L({ type: 'assistant', timestamp: iso(at), message: { content: [{ type: 'tool_use', id: `t-${id}`, name: 'Bash', input: { command, description: 'Build it', run_in_background: true } }] } }),
  L({ type: 'user', timestamp: iso(at + 500), message: { content: [{ type: 'tool_result', tool_use_id: `t-${id}`, content: `Command running in background with ID: ${id}. Output is being written to: /tasks/${id}.output` }] }, toolUseResult: { stdout: '', interrupted: false, backgroundTaskId: id } }),
]
const orphanNotice = (id: string, at: number) => L({ type: 'queue-operation', operation: 'enqueue', timestamp: iso(at), content: `<task-notification>\n<task-id>${id}</task-id>\n<status>stopped</status>\n<summary>Background shell command didn't finish before the previous session ended</summary>\n</task-notification>` })
const shell = (lines: string[], id: string): ShellRecord => { const b = newBook(); for (const l of lines) absorb(b, l); return b.shells.get(id)! }

describe('ended moments ago, and nobody was told', () => {
  it('a build cut off by its session ending (the orphan notice, only queued) needs you', () => {
    const now = T0 + 20 * MIN
    const v = viewOf(shell([...launch('bcutoff01'), orphanNotice('bcutoff01', now - MIN)], 'bcutoff01'), 'p1', { now, paneStartedAt: null })!
    expect(v).toMatchObject({ state: 'stopped', receipt: { state: 'unconfirmed' } })
    expect(questStanding(asMerc(v), now)).toBe('needs-you')
  })
  it('a command whose outcome is not on record says so', () => {
    const now = T0 + 20 * MIN
    const s = { ...shell(launch('bunknown1'), 'bunknown1'), noWriterAt: now - MIN }
    const v = viewOf(s, 'p1', { now, paneStartedAt: null })!
    expect(v.state).toBe('outcome-unknown')
    expect(questStanding(asMerc(v), now)).toBe('needs-you')
  })
})

describe('still running, its pane closed or not proved: never filed', () => {
  it('a running command of a closed pane (DETACHED)', () => {
    const now = T0 + MIN
    const s = { ...shell(launch('brunning1'), 'brunning1'), aliveAt: now }
    const v = viewOf(s, 'p1', { now, paneStartedAt: null })!
    expect(v).toMatchObject({ state: 'running', alive: true })
    expect(questStanding(asMerc(v), now)).toBe('at-work')
    // ejectedRows and the detached map add exactly these.
    expect(questStanding(asMerc({ ...v, alive: false, serving: false, detached: { label: 'P1 W' } }), now)).not.toBe('filed')
  })
})
