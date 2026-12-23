/**
 * A CURRENT ATTEMPT'S SENDS ARE KEPT. SendMessage ids were kept per target, the newest 200; after 200
 * later sends to the same helper an earlier send's id dropped out of
 * linkedCalls, and a delayed notice naming it was refused though the helper
 * never woke again. Every send of the current attempt is kept until a newer
 * launch supersedes it; only superseded ones are bounded. The same for a
 * name's launches: 50 later launches of a name dropped an earlier helper's
 * own launch and the window its sends by name were read in.
 */
import { emptyParentFacts, foldParentRecords, helperVerdict, linkedCalls, nameWindow, noticeCandidates, type HelperLaunch, type HelperNotice } from '@core/subagents'

const KEY = '7f00000000000001'
const T0 = Date.parse('2026-12-01T10:00:00Z')
const launch = (toolUseId: string, at: number, key = KEY, name: string | null = null): HelperLaunch => ({ key, agentId: `a${key}`, toolUseId, at, title: 'Placeholder', teammate: name !== null, name })
const notice = (toolUseId: string, at: number): HelperNotice => ({ key: KEY, toolUseId, status: 'completed', at, event: `ev-${toolUseId}-${at}`, outputFile: null, via: 'enqueue' })
const send = (id: string, to: string, at: number) => ({ notices: [], launch: null, team: [], sends: [{ toolUseId: id, to, at }] })

describe('sends to a helper by id', () => {
  function facts(later: number) {
    const f = emptyParentFacts()
    foldParentRecords(f, { notices: [], launch: launch('toolu_launch', T0), team: [] })
    foldParentRecords(f, send('toolu_first', `a${KEY}`, T0 + 1_000))
    for (let i = 0; i < later; i++) foldParentRecords(f, send(`toolu_s${i}`, `a${KEY}`, T0 + 2_000 + i))
    return f
  }

  it('the first send of the current attempt is still linked after 250 later sends', () => {
    const f = facts(250)
    expect(linkedCalls(f, KEY, null)).toContain('toolu_first')
    expect(linkedCalls(f, KEY, null)).toHaveLength(1 + 251)
  })

  it('a delayed notice naming that first send closes the helper', () => {
    const f = facts(250)
    foldParentRecords(f, { notices: [notice('toolu_first', T0 + 900_000)], launch: null, team: [] })
    const v = helperVerdict({
      teammate: false, hasOutput: true, activity: null, notice: null, notices: noticeCandidates(f, KEY), metaFinished: false, metaWrittenMs: null,
      lastWriteMs: T0 + 1_500, agentSince: null, launchToolUseId: 'toolu_launch', launchAt: T0, linkedToolUseIds: linkedCalls(f, KEY, null),
    })
    expect(v).toMatchObject({ state: 'done', by: 'notice' })
  })

  it('once relaunched, the old attempt\'s sends are bounded, oldest first; the new attempt\'s are all kept', () => {
    const f = facts(150)
    foldParentRecords(f, { notices: [], launch: launch('toolu_relaunch', T0 + 100_000), team: [] })
    for (let i = 0; i < 230; i++) foldParentRecords(f, send(`toolu_n${i}`, `a${KEY}`, T0 + 200_000 + i))
    const ids = f.sendLog![KEY]!.map((s) => s.id)
    expect(ids).not.toContain('toolu_first')
    expect(ids.filter((x) => x.startsWith('toolu_n'))).toHaveLength(230)
    expect(linkedCalls(f, KEY, null).filter((x) => x.startsWith('toolu_n'))).toHaveLength(230)
    expect(f.sends![KEY]).toEqual(ids)
  })
})

describe('sends to a helper by name', () => {
  it('a name\'s current helper keeps its first send by name through 250 later ones', () => {
    const f = emptyParentFacts()
    foldParentRecords(f, { notices: [], launch: launch('toolu_launch', T0, KEY, 'worker'), team: [] })
    foldParentRecords(f, send('toolu_first', 'worker', T0 + 1_000))
    for (let i = 0; i < 250; i++) foldParentRecords(f, send(`toolu_s${i}`, 'worker', T0 + 2_000 + i))
    expect(linkedCalls(f, KEY, 'worker')).toContain('toolu_first')
  })

  it('60 later launches of the name keep the first helper\'s launch and its window', () => {
    const f = emptyParentFacts()
    foldParentRecords(f, { notices: [], launch: launch('toolu_launch', T0, KEY, 'worker'), team: [] })
    foldParentRecords(f, send('toolu_first', 'worker', T0 + 1_000))
    for (let i = 0; i < 60; i++) {
      const k = `7f1000000000${String(i).padStart(4, '0')}`
      foldParentRecords(f, { notices: [], launch: launch(`toolu_l${i}`, T0 + 10_000 + i, k, 'worker'), team: [] })
    }
    expect(nameWindow(f, KEY, 'worker')).toMatchObject({ from: T0, to: T0 + 10_000 })
    expect(linkedCalls(f, KEY, 'worker')).toContain('toolu_first')
  })
})
