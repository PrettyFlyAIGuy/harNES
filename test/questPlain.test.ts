/** The quest log's plain words (core/questPlain): what a newcomer reads on a row, and why it is theirs. */
import { describe, expect, it } from 'vitest'
import { AGENT_UNAWARE, answerCommand, atTime, needsLine, plainWord, sinceTime, standingLine } from '@core/questPlain'
import type { Mercenary } from '@shared/types'

const local = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime()
const NOW = local(21, 16, 59)
const row = (o: Partial<Mercenary> = {}): Mercenary => ({ agentId: 'f1', label: 'Count the ferns', agentType: null, model: null, state: 'left', currentTool: null, tokens: 0, hasReport: true, startedAt: null, finishedAt: null, parentKey: null, ...o })

describe('a time says its day', () => {
  it('today bare, yesterday named, older dated', () => {
    expect([sinceTime(local(21, 9), NOW), atTime(local(21, 9), NOW)]).toEqual(['09:00', 'at 09:00'])
    expect([sinceTime(local(20, 17), NOW), atTime(local(20, 17), NOW)]).toEqual(['yesterday at 17:00', 'yesterday at 17:00'])
    expect([sinceTime(local(19, 17), NOW), atTime(local(19, 17), NOW)]).toEqual(['19 Dec at 17:00', 'on 19 Dec at 17:00'])
  })
  it('midnight is the line, not twenty-four hours', () => {
    expect(atTime(local(20, 23, 59), local(21, 0, 1))).toBe('yesterday at 23:59')
  })
})

describe('one word for each ending, one mark on every kind of row', () => {
  it.each([
    ['FAILED', '✗ FAILED'], ['✗ FAILED', '✗ FAILED'], ['DONE', '✓ DONE'], ['✓ DONE', '✓ DONE'], ['✗ STOPPED', 'STOPPED'], ['KILLED', 'STOPPED'],
    ['LOST CONTACT', 'WENT QUIET'], ['TURN LIMIT', 'RAN OUT OF TURNS'], ['IDLE', 'RESTING'], ['OUTCOME UNKNOWN', 'OUTCOME UNKNOWN'], ['WORKING', 'WORKING'],
  ])('%s reads %s', (from, to) => expect(plainWord(from)).toBe(to))
})

it('one not confirmed now says when it was last seen, never that it is running', () => {
  expect(standingLine(row({ state: 'working', checkedAt: local(21, 15, 50) }), 'WORKING', NOW)).toBe('at work when last seen, 15:50. Checking again.')
  expect(standingLine(row({ state: 'left', checkedAt: local(20, 18) }), '✗ FAILED', NOW)).toBe('last checked yesterday at 18:00, checking again')
})

describe('every row that needs you says why', () => {
  const lines = (word: string, m: Mercenary) => { const how = standingLine(m, word, NOW); return [how, needsLine(word, 'DETAILS')] }
  it('done: its agent has not seen it', () => {
    expect(lines('✓ DONE', row({ state: 'paid', finishedAt: local(21, 9) }))).toEqual([null, AGENT_UNAWARE])
  })
  it('failed, stopped by harNES, by its session, or by nobody known', () => {
    expect(lines('✗ FAILED', row({ outcome: { state: 'failed', at: local(20, 17) } }))).toEqual(['failed yesterday at 17:00', AGENT_UNAWARE])
    expect(lines('STOPPED', row({ stopped: { at: local(21, 14, 1), by: 'harNES' } }))).toEqual(['stopped when harNES quit at 14:01', AGENT_UNAWARE])
    expect(lines('STOPPED', row({ stopped: { at: 0, by: 'session' } }))).toEqual(['its session closed', AGENT_UNAWARE])
    expect(lines('STOPPED', row({ outcome: { state: 'killed', at: null } }))).toEqual(["harNES can't tell what stopped it", AGENT_UNAWARE])
  })
  it('failed with no time on record still says why', () => {
    expect(lines('✗ FAILED', row({ outcome: { state: 'failed', at: null } }))).toEqual([null, AGENT_UNAWARE])
  })
  it('went quiet and unknown say what to do, when there is something to open', () => {
    expect(lines('WENT QUIET', row({ uncertain: { state: 'lost-contact', since: local(21, 9) } }))).toEqual(['no word from it since 09:00', 'Open DETAILS to see how far it got.'])
    expect(needsLine('OUTCOME UNKNOWN', null)).toBe(AGENT_UNAWARE)
  })
})

it('names the command that answers a waiting Claude job, and nothing it does not know', () => {
  expect(answerCommand(row({ agentId: 'claude-job:1a2b3c' }))).toBe('claude attach 1a2b3c')
  expect(answerCommand(row({ agentId: 'f000000000000001' }))).toBeNull()
})
