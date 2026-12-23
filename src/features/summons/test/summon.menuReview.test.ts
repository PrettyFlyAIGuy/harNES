/** The menu review of 2026-12-21: OFF leaves running pairs in reach, the window owns the keyboard, and nothing typed is lost. */
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DEFAULT_SETTINGS, applySetting } from '@core/settings'
import { summonSettings } from '../core'
import { summonsRenderer } from '../renderer'
import { ReviewSetup, draftChanged, goLabel, nextBrief } from '../ui/ReviewSetup'
import { demoParties } from '../demo'
import { DiscardAsk, askKey, leaveStep } from '../../../renderer/components/DiscardAsk'

vi.mock('../../../renderer/components/Stage', () => ({ getTerminal: () => undefined }))

const off = applySetting(DEFAULT_SETTINGS, 'summons', false, summonSettings)
const session = (id: string, agentId = 'claude') => ({ id, slot: 1, title: id, cwd: `/w/${id}`, status: 'idle', agentId, kind: 'agent', ports: [], mercs: [] })
/** The feature as the board draws it. */
function ui(settings: typeof off, parties: unknown[], active: string | null) {
  let out: ReturnType<typeof summonsRenderer.useFeature> | null = null
  const ids = [...new Set([...(parties as Array<{ members: Array<{ paneId: string }> }>).flatMap((p) => p.members.map((m) => m.paneId)), 'alone'])]
  const sessions = ids.map((i) => session(i))
  const Probe = () => {
    out = summonsRenderer.useFeature({ snap: { settings, sessions, features: { summons: parties }, stage: { active, pinned: [] }, models: {} }, activeSession: sessions.find((s) => s.id === active) ?? null } as never)
    return null
  }
  vi.stubGlobal('window', { location: { hash: '' }, harnes: {} })
  renderToStaticMarkup(createElement(Probe))
  vi.unstubAllGlobals()
  return out!
}

describe('SUMMONS off', () => {
  const party = demoParties(1_800_000_000_000)[0]!
  const member = party.members[0]!.paneId
  it('a pair that is open keeps its card, its chip and its controls', () => {
    const f = ui(off, [party], member)
    expect(f.groups).toHaveLength(1)
    expect((f.questCards as unknown[]).length).toBe(1)
    expect(f.stageChip!(member)).not.toBeNull()
    expect(f.stageActions).toBeTruthy()
    expect(f.hudStats).toHaveLength(1)
  })
  it('and no pane is offered a new one', () => {
    expect(ui(off, [party], 'alone').stageActions ?? null).toBeNull()
    expect(ui(DEFAULT_SETTINGS, [party], 'alone').stageActions).toBeTruthy()
    expect(ui(off, [], 'alone').keyHints ?? []).toEqual([])
  })
})

describe('what was typed', () => {
  it('is a change only when it says something the window did not', () => {
    expect(draftChanged(null, 'auto text', '')).toBe(false)
    expect(draftChanged('auto text', 'auto text', '  ')).toBe(false)
    expect(draftChanged('', 'auto text', '')).toBe(false)
    expect(draftChanged('my own', 'auto text', '')).toBe(true)
    expect(draftChanged(null, 'auto text', 'tests')).toBe(true)
  })
  it('CURRENT TASK stays empty while it is edited, and goes back to AUTO when left empty', () => {
    expect(nextBrief('', 'typing')).toBe('')
    expect(nextBrief('  ', 'left')).toBeNull()
    expect(nextBrief('my own', 'left')).toBe('my own')
  })
  it('leaving asks once, and leaving again goes back', () => {
    expect(leaveStep(false, false)).toBe('close')
    expect(leaveStep(false, true)).toBe('ask')
    expect(leaveStep(true, true)).toBe('keep')
    expect(['Escape', 'Tab', 'ArrowRight', 'Enter', '1', 'k'].map(askKey)).toEqual(['keep', 'move', 'move', 'press', 'nothing', 'nothing'])
    const html = renderToStaticMarkup(createElement(DiscardAsk, { onKeep: () => {}, onDiscard: () => {} }))
    expect(html).toContain('DISCARD CHANGES?')
    expect(html.indexOf('KEEP EDITING')).toBeLessThan(html.indexOf('>DISCARD<'))
  })
})

describe('the words', () => {
  it('the button says which reply is reviewed', () => {
    expect(goLabel('review', 'finished', false)).toBe('REVIEW LAST REPLY')
    expect(goLabel('review', 'working', false)).toBe('REVIEW NEXT REPLY')
    expect(goLabel('review', 'empty', false)).toBe('REVIEW NEXT REPLY')
    expect(goLabel('watch', 'finished', false)).toBe('SUMMON AND WATCH')
    expect(goLabel('custom', undefined, false)).toBe('LINK PARTNER')
    expect(goLabel('watch', 'finished', true)).toBe('SUMMONING\u2026')
  })
  it('WATCH says it goes on using the allowance until it is stopped', () => {
    const draw = (mode: string, state: string) => renderToStaticMarkup(createElement(ReviewSetup, { reviewer: 'CODEX', setup: {
      mode, choose: () => {}, error: false, preview: { state, brief: 'b', reply: '' }, plan: { mode, focus: '', auto: true, brief: 'b' }, edit: () => {}, setFocus: () => {},
    } } as never))
    for (const s of ['empty', 'finished', 'working']) expect(draw('watch', s), s).toMatch(/using your agent allowance until you stop it/)
    expect(draw('review', 'finished')).not.toMatch(/until you stop it/)
  })
})
