/**
 * ONE PART FAILING IS NOT THE WINDOW FAILING (components/Part, WindowGuard).
 * What React does with a throw is tried in the running app; here is what is
 * decided without it, and that no part of the window is left without one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { mergeFeatureUis, useFeatures } from '../src/renderer/feature'
import { AGAIN_MS, stoppedWord } from '../src/renderer/components/Part'
import { nextStep } from '../src/renderer/components/WindowGuard'
import { FeatureStopped, dropStopped, errorForLog, featureOff, featureOn, featuresBack, isStopped, noteStopped, onStopped, stoppedNotes } from '../src/renderer/stopped'

const logged = vi.hoisted(() => [] as Array<{ msg: string; ctx: Record<string, unknown> }>)
vi.mock('../src/renderer/log', () => ({ rlog: { error: (msg: string, ctx: Record<string, unknown>) => { logged.push({ msg, ctx }) } } }))
const src = (f: string): string => fs.readFileSync(path.join(__dirname, '../src/renderer', f), 'utf8')

describe('the log line', () => {
  it('says what and where, and nothing a pane said', () => {
    let e: unknown
    try { JSON.parse('my secret prompt') } catch (x) { e = x }
    const out = errorForLog(e)
    expect(out.err).toMatch(/^SyntaxError: /)
    expect(out.stack).toMatch(/at /)
    expect(JSON.stringify(out)).not.toMatch(/secret|prompt/)
    const long = new Error('cannot read `a line\nfrom a pane` of "another')
    expect(JSON.stringify(errorForLog(long))).not.toMatch(/another/)
    expect(errorForLog('a pane line')).toEqual({ err: 'threw a string' })
  })
})

describe('a feature that fails', () => {
  it('when asked something: no answer from it, the others still answer, one line in the log', () => {
    logged.length = 0
    const m = mergeFeatureUis([
      { key: 'bad', ui: { questCamps: () => { throw new Error('x') }, cardNote: () => { throw new Error('x') }, railRow: () => { throw new Error('x') }, questAttentionCount: () => { throw new Error('x') } } },
      { key: 'good', ui: { cardNote: () => 'note', railRow: () => 'row', questAttentionCount: () => 2 } },
    ])
    for (let i = 0; i < 5; i++) {
      expect(m.questCamps('p')).toEqual([])
      expect(m.cardNote('p')).toBe('note')
      expect((m.railRow('p') as unknown[]).length).toBe(1)
      expect(m.questAttentionCount('p')).toBe(2)
    }
    expect(logged.map((l) => l.ctx['part']).sort()).toEqual(['bad.cardNote', 'bad.questAttentionCount', 'bad.questCamps', 'bad.railRow'])
  })
  it('in its hook: said to be that feature, for the board to be opened without it', () => {
    const list = [{ key: 'mine', label: 'MY THING', useFeature: () => { throw new TypeError('no') } }]
    let e: unknown
    try { useFeatures(list, {} as never) } catch (x) { e = x }
    expect(e).toBeInstanceOf(FeatureStopped)
    expect((e as FeatureStopped).feature).toBe('mine')
    expect((e as FeatureStopped).label).toBe('MY THING')
    featureOff('mine')
    expect(featureOn('mine')).toBe(false)
    featuresBack()
    expect(featureOn('mine')).toBe(true)
  })
  it('its window that stopped is not over the board', () => {
    const ui = [{ key: 'w', ui: { overlay: 'window' } }]
    expect(mergeFeatureUis(ui).overlayUp).toBe(true)
    noteStopped({ key: 'w.overlay', say: 'x' })
    expect(mergeFeatureUis(ui).overlayUp).toBe(false)
    dropStopped('w.overlay')
    expect(mergeFeatureUis(ui).overlayUp).toBe(true)
  })
})

it('an overlay that its feature can close is closed when it stops; any other can be reloaded', () => {
  const closed = vi.fn()
  const m = mergeFeatureUis([{ key: 'a', ui: { overlay: 'x', overlayStopped: closed } }, { key: 'b', ui: { overlay: 'y' } }])
  const [a, b] = m.overlay as unknown as Array<{ props: { as: string; onStopped?: () => void } }>
  expect(a!.props.as).toBe('screen')
  a!.props.onStopped!()
  expect(closed).toHaveBeenCalledTimes(1)
  expect(b!.props.as).toBe('gone')
})

it('says so when it stops again right after a reload', () => {
  expect(stoppedWord(null)).toBe('STOPPED')
  expect(stoppedWord(100)).toBe('STOPPED AGAIN')
  expect(stoppedWord(AGAIN_MS)).toBe('STOPPED')
})

it('one note for each part, however often it stops', () => {
  const heard = vi.fn()
  const off = onStopped(heard)
  noteStopped({ key: 'a', say: '1' })
  noteStopped({ key: 'a', say: '2' })
  expect(stoppedNotes().map((n) => n.say)).toEqual(['2'])
  dropStopped('a')
  dropStopped('a')
  expect(isStopped('a')).toBe(false)
  expect(heard).toHaveBeenCalledTimes(3)
  off()
})

it('the window is opened again as it was, then without its extras, then afresh', () => {
  expect([1, 2, 3, 4].map(nextStep)).toEqual(['again', 'plain', 'page', 'page'])
})

it('the panes are heard once a page, by whichever board was drawn last', async () => {
  const on: { out?: (id: string, c: string) => void; exit?: (id: string) => void } = {}
  const ready = vi.fn()
  vi.stubGlobal('window', { harnes: { onOutput: (f: never) => { expect(on.out).toBeUndefined(); on.out = f }, onExit: (f: never) => { on.exit = f }, outputReady: ready } })
  const { hearPanes } = await import('../src/renderer/paneOutput')
  const a: string[] = []
  const b: string[] = []
  hearPanes((_id, c) => a.push(c), () => {})
  on.out!('p', '1')
  // The first board has stopped; nothing has taken its place yet.
  on.out!('p', '2')
  hearPanes((_id, c) => b.push(c), () => {})
  on.out!('p', '3')
  expect([a, b]).toEqual([['1', '2'], ['3']])
  expect(ready).toHaveBeenCalledTimes(1)
  vi.unstubAllGlobals()
})

describe('nothing is left without one', () => {
  it('every screen and column App draws', () => {
    const app = src('App.tsx')
    for (const c of ['Hud', 'PartyRail', 'StageArea', 'TickingQuestRail', 'RosterMenu', 'SpellBook', 'SettingsMenu', 'LevelSelect', 'WorldMap', 'CartridgeLoad', 'Tips']) {
      expect(app, c).toMatch(new RegExp(`<Part [^\\n]*>\\s*<${c}\\b`))
    }
    expect(src('main.tsx')).toMatch(/<WindowGuard [^\n]*<App key=\{n\} \/>/)
  })
  it('every pane, card and quest row', () => {
    expect(src('components/StageArea.tsx')).toMatch(/<Part [^\n]*>\s*<Stage\b/)
    expect(src('components/PartyRail.tsx')).toMatch(/<Part [^\n]*>\s*<SessionCard\b/)
    expect(src('components/PartyRail.tsx')).toMatch(/<Part [^\n]*>\s*<TerminalCard\b/)
    expect(src('components/QuestRail.tsx')).toMatch(/<Part [^\n]*><Draw it=\{\(\) => drawRow\(r\)\}/)
  })
  it('none tries again by itself', () => {
    const part = src('components/Part.tsx')
    expect(part).not.toMatch(/setTimeout|setInterval/)
    expect(part.match(/failed: false/g)).toHaveLength(2)
  })
})
