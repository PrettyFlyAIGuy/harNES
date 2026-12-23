/**
 * A Claude background job at a PERMISSION question. Recorded from one real job, Claude Code 2.1.355 on 2026-12-21,
 * `claude --bg --permission-mode manual`, and cleaned of names and paths. Three moments: asking, after "No", stopped.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { answerCommand } from '@core/questPlain'
import { atQuestion, castStop, type CastPane } from '@core/cast'
import { claudeJobState, interruptedAt, readBgSession, readClaudeJob, restedJob } from '../claudeJobs'

const read = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures/perm-question', f), 'utf8')
const job = (n: string) => readClaudeJob('eb1666c3', read(`state-${n}.json`))!
const live = (n: string) => readBgSession(read(`session-${n}.json`))
const NOW = Date.parse('2026-12-22T06:51:40Z')
const pane = (screen: string, over: Partial<CastPane> = {}) => ({ agent: true, agentId: 'claude', name: 'P1', screen, help: false, draft: false, shell: false, ...over }) as CastPane

describe('a background job asking for permission', () => {
  it('needs input', () => expect(claudeJobState(job('asking'), live('asking'), NOW)).toBe('needs-input'))
  it('says what it asks', () => expect(job('asking').answer).toContain('touch hello.txt'))
  it('has a command to copy', () => expect(answerCommand({ agentId: `claude-job:${job('asking').id}` })).toBe('claude attach eb1666c3'))
  it('after No, idle with nothing more to do, is not at work', () => {
    // One look never says it (the guards are in hired.rests.test.ts): its fields say it rests, its transcript when it was interrupted.
    expect(job('after').rests).toBe(true)
    const at = interruptedAt(read('transcript.jsonl'))!
    expect(at).toBe(Date.parse('2026-12-22T06:50:35.628Z'))
    expect(claudeJobState(restedJob(job('after'), at), live('after'), NOW)).toBe('needs-input')
  })
  it('asking or stopped, it does not rest', () => expect([job('asking').rests, job('stopped').rests]).toEqual([false, false]))
  it('stopped is stopped', () => expect(claudeJobState(job('stopped'), null, NOW)).toBe('stopped'))
})

describe('its menu on screen blocks a spell', () => {
  it('as drawn', () => expect(atQuestion(read('screen-asking.txt'))).toBe(true))
  it('as raw bytes', () => expect(atQuestion(read('screen-asking.raw'))).toBe(true))
  it('even when the card has not turned HELP', () => expect(castStop(pane(read('screen-asking.txt')), true)).toBe('menu'))
  it('and in a plain terminal where `claude attach` was typed', () => expect(castStop(pane(read('screen-asking.txt'), { shell: true }), true)).toBe('menu'))
  it('not once it is answered', () => expect(atQuestion(read('screen-after.txt'))).toBe(false))
})
