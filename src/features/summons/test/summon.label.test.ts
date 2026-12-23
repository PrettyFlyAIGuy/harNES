/** SUMMON, naming who: the ledger button and its window say what they do. PARTY is only the left column. */
import { agentShort, memberName, memberText, summonLabel } from '../ui/Summon'
import { summonSettings } from '../core'

describe('the summon button’s words', () => {
  it('name the harness it would bring in', () => {
    expect(summonLabel('CODEX')).toBe('SUMMON CODEX')
    expect(summonLabel('Claude Code')).toBe('SUMMON CLAUDE CODE')
  })
  it('say SUMMON alone with no other harness', () => expect(summonLabel(null)).toBe('SUMMON'))
  it('the setting says SUMMON appears on a title bar, and never ADD TO PARTY', () => {
    const effect = summonSettings[0]!.row!.effect!
    expect(effect).toContain('SUMMON appears on a pane\u2019s title bar')
    expect(effect).not.toMatch(/ADD TO PARTY/i)
  })
})

describe('a duo’s members, by project and agent (live test, 2026-12-03)', () => {
  // "P11 DEV / P12 CODEX QA": a P-number is shown only on a pane's own title bar.
  const s = (id: string, agentId: string, title = 'fern-lampkeepers') => ({ id, slot: 11, title, agentId }) as never
  const sessions = [s('dev', 'claude'), s('qa', 'codex')]

  it('name DEV by project and agent, the agent by its short name', () => {
    expect(memberText(memberName(sessions, 'dev'))).toBe('FERN-LAMPKEEPERS (CLAUDE)')
  })
  it('name QA by its agent alone when it shares DEV’s project', () => {
    expect(memberText(memberName(sessions, 'qa', 'dev'))).toBe('CODEX')
  })
  it('keep the project when the two differ', () => {
    expect(memberText(memberName([s('dev', 'claude'), s('qa', 'codex', 'other')], 'qa', 'dev'))).toBe('OTHER (CODEX)')
  })
  it('never carry a P-number', () => {
    expect(memberText(memberName(sessions, 'dev'))).not.toMatch(/\bP\d+\b/)
  })
  it('say ? for a pane that is gone', () => expect(memberText(memberName(sessions, 'gone'))).toBe('?'))
  it('call each agent by its first word', () => {
    expect(agentShort('claude')).toBe('CLAUDE')
    expect(agentShort('codex')).toBe('CODEX')
  })
})
