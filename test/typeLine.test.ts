/** A line harNES types on its own: what stops its Return, at every moment between the two. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { boxHoldsOnly } from '@core/composer'
import { typeLine, type LinePane, type LineResult } from '../src/main/typeLine'
import { KEEP_ALIVE_LINE } from './helpers/keepAliveLine'

const RULE = '─'.repeat(40)
const TEXT = KEEP_ALIVE_LINE
const box = (held = '') => ['● Waiting for the build.', '', RULE, `❯ ${held}`, RULE, '  ? for shortcuts'].join('\n')
/** Wrapped as Claude Code wraps it. */
const wrapped = (t: string) => t.replace(/(.{1,36})(?: |$)/g, '$1\n  ').trimEnd()
const ASKS = [' Bash command', '', '   rm -rf build', '', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No, and tell Claude what to do differently (esc)', ''].join('\n')
const MOMENTS = [0, 50, 100, 150, 179]
/** The window's own delay before it reports a screen (Stage REPORT_DEBOUNCE_MS). */
const REPORT_MS = 80

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

/** A pane whose agent draws what it is given `echo` ms later. `then` runs `at` ms after the paste. */
function rig(opts: { nobodys?: boolean; echo?: number; screen?: string; at?: number; then?: (r: Rig) => void } = {}) {
  const r = {
    p: { agentId: 'claude', screen: opts.screen ?? box(), help: false, draft: false, keys: '0/' } as LinePane,
    current: true,
    wrote: [] as string[],
    /** It prints this; main has the picture REPORT_MS later. */
    prints(screen: string) { r.current = false; setTimeout(() => { r.p = { ...r.p, screen }; r.current = true }, REPORT_MS) },
    run(): Promise<LineResult> {
      const done = typeLine({
        pane: () => r.p, current: () => r.current, nobodys: () => opts.nobodys === true, begins: () => r.wrote.push('begins'),
        write: (d) => {
          r.wrote.push(d)
          if (d !== '\r') {
            setTimeout(() => { if (r.p?.screen === (opts.screen ?? box())) r.p = { ...r.p, screen: box(wrapped(TEXT)) } }, opts.echo ?? 30)
            if (opts.then) setTimeout(() => opts.then!(r), opts.at ?? 0)
          }
          return true
        },
      }, TEXT)
      return vi.advanceTimersByTimeAsync(10_000).then(() => done)
    },
  }
  return r
}
type Rig = ReturnType<typeof rig>

describe('the Return', () => {
  it('is pressed once, when the line is in the box alone and nothing has come up', async () => {
    const r = rig()
    expect(await r.run()).toEqual({ sent: true })
    expect(r.wrote).toEqual(['begins', `\u001b[200~${TEXT}\u001b[201~`, '\r'])
  })
  it('waits for a slow agent to show the line, and is not pressed if it never does', async () => {
    expect(await rig({ echo: 1_500 }).run()).toEqual({ sent: true })
    const r = rig({ echo: 60_000 })
    expect(await r.run()).toEqual({ sent: false, why: 'not-shown', left: true })
    expect(r.wrote).not.toContain('\r')
  })
  it.each(MOMENTS)('a question that is on the screen %i ms after the paste is not answered', async (at) => {
    const r = rig({ at, then: (x) => { x.p = { ...x.p, screen: ASKS } } })
    expect(await r.run()).toEqual({ sent: false, why: 'asking', left: true })
    expect(r.wrote).not.toContain('\r')
  })
  it.each(MOMENTS)('nor one printed %i ms after it, that main has not been shown yet', async (at) => {
    const r = rig({ at, then: (x) => x.prints(ASKS) })
    expect(await r.run()).toMatchObject({ sent: false, why: 'asking' })
    expect(r.wrote).not.toContain('\r')
  })
  it.each(MOMENTS)('a key pressed %i ms after the paste stops it, before it shows on the screen', async (at) => {
    for (const then of [
      (x: Rig) => { x.p = { ...x.p, keys: '1/', draft: true } },
      // An arrow, or a key answered at once: nothing is left unsent, but somebody is there.
      (x: Rig) => { x.p = { ...x.p, keys: '1/' } },
    ]) {
      const r = rig({ at, then })
      expect(await r.run()).toEqual({ sent: false, why: 'typing', left: true })
      expect(r.wrote).not.toContain('\r')
    }
  })
  it('HELP on the card stops it too, and so does the pane going', async () => {
    expect(await rig({ then: (x) => { x.p = { ...x.p, help: true } } }).run()).toMatchObject({ why: 'asking' })
    expect(await rig({ then: (x) => { x.p = null as never } }).run()).toMatchObject({ sent: false, why: 'gone' })
  })
})

describe('the line', () => {
  it.each([
    ['a question', { screen: ASKS }, 'asking'],
    ['a prompt box out of sight', { screen: 'starting' }, 'box'],
    ['text in the box', { screen: box('fix the lo') }, 'box'],
  ] as const)('is not typed over %s', async (_n, opts, why) => {
    const r = rig(opts)
    expect(await r.run()).toEqual({ sent: false, why, left: false })
    expect(r.wrote).toEqual([])
  })
  it('over the agent’s own suggestion it is, and gets its Return only once it stands there alone', async () => {
    const plain = rig({ screen: box('run the tests'), nobodys: true })
    expect(await plain.run()).toEqual({ sent: true })
    // Its suggestion stays beside it.
    const mixed = rig({ screen: box('run the tests'), nobodys: true, echo: 60_000, then: (x) => { x.p = { ...x.p, screen: box(`${wrapped(TEXT)} run the tests`) } } })
    expect(await mixed.run()).toEqual({ sent: false, why: 'not-shown', left: true })
    expect(mixed.wrote).not.toContain('\r')
  })
  it('nor while main’s picture is behind', async () => {
    const r = rig()
    r.current = false
    expect(await r.run()).toEqual({ sent: false, why: 'unseen', left: false })
    expect(r.wrote).toEqual([])
  })
  it('left in the box by the try before, it gets its Return and is not typed twice', async () => {
    const r = rig({ screen: box(wrapped(TEXT)) })
    expect(await r.run()).toEqual({ sent: true })
    expect(r.wrote).toEqual(['begins', '\r'])
  })
  it('alone in the box means whole, with nothing before or after it', () => {
    expect(boxHoldsOnly('claude', box(wrapped(TEXT)), TEXT)).toBe(true)
    for (const held of [`and ${TEXT}`, `${TEXT} and`, TEXT.slice(0, -4), '']) expect(boxHoldsOnly('claude', box(wrapped(held)), TEXT), held).toBe(false)
    expect(boxHoldsOnly('claude', `${TEXT}\n${box('something else')}`, TEXT)).toBe(false)
  })
})
