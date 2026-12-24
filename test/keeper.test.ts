/** What is typed into a pane whose agent is not ready yet (renderer/keeper). The keys as xterm hands them out. */
import { describe, expect, it } from 'vitest'
import { Keeper, SEEN_MS, STILL_MS } from '../src/renderer/keeper'

const ENTER = '\r', BACK = '\x7f', ESC = '\x1b', DOWN = '\x1b[B'
type Key = readonly [ms: number, data: string]
/** Pressed at set moments; `asked`: when its question came into view. Gives what reached the agent. */
const press = (k: Keeper, keys: readonly Key[], asked: number | null = 0): string[] =>
  keys.filter(([ms, d]) => !k.takes(d, asked === null || ms < asked ? null : ms - asked, ms)).map(([, d]) => d)
const words = (text: string, from: number, gap = 60): Key[] => [...text].map((c, i) => [from + i * gap, c])

describe('words typed over a question wait for the prompt behind it', () => {
  it.each([0, 300, 900, 1_500, 2_400, 5_000])('begun %i ms after it came up, however late their ENTER: all kept, nothing answered', (from) => {
    for (const late of [100, 1_500, 6_000]) {
      const k = new Keeper()
      expect(press(k, [...words('go on 3 times', from), [from + 13 * 60 + late, ENTER]])).toEqual([])
      expect(k.text).toBe('go on 3 times')
    }
  })
  it('an ENTER from the screen before, then a sentence: the reported case', () => {
    const k = new Keeper()
    expect(press(k, [[900, ENTER], ...words('fix the header', 1_200), [2_400, ENTER]])).toEqual([])
    expect(k.text).toBe('fix the header')
  })
  it('in whatever form they come, and in their order', () => {
    const k = new Keeper()
    expect(press(k, [...words('caf', 1_500), [1_700, 'é'], [1_750, '日本'], [1_800, ' and all of a sentence'], [3_100, '\x1b[200~two\r\nlines\r\x1b[201~']])).toEqual([])
    expect(k.text).toBe('café日本 and all of a sentencetwo\nlines\n')
  })
  it('200,000 pasted letters', () => {
    const k = new Keeper()
    expect(press(k, [[1_500, 'x'.repeat(200_000)]])).toEqual([])
    expect(k.text.length).toBe(200_000)
  })
  it('nothing in them can do anything: other control characters are left out', () => {
    const k = new Keeper()
    press(k, [[1_500, 'a\x03b\x1bc\u009bd']])
    expect(k.text).toBe('abcd')
  })
  it('two messages do not run together', () => {
    const k = new Keeper()
    press(k, [...words('one', 0), [300, ENTER], ...words('two', 400)])
    expect(k.text).toBe('one\ntwo')
  })
})

describe('taking them back', () => {
  it('BACKSPACE a letter, also behind an ENTER; ESC all of them, and only then is it the agent\'s', () => {
    const k = new Keeper()
    expect(press(k, [...words('日é', 1_500), [1_700, ENTER], [1_800, BACK]])).toEqual([])
    expect(k.text).toBe('日')
    expect(press(k, [[3_000, ESC]])).toEqual([])
    expect(k.text).toBe('')
    expect(press(k, [[4_500, ESC]])).toEqual([ESC])
  })
})

describe('answering its question', () => {
  it('hammered ENTER never does; one after a look does', () => {
    for (const every of [50, 300, 900, STILL_MS - 50]) expect(press(new Keeper(), Array.from({ length: 60 }, (_, i) => [i * every, ENTER] as const)), `${every}`).toEqual([])
    expect(press(new Keeper(), [[100, ENTER], [1_600, ENTER]])).toEqual([ENTER])
  })
  it('the ENTER behind words is theirs; the next one after a rest answers', () => {
    const k = new Keeper()
    expect(press(k, [...words('hello', 0), [2_000, ENTER], [2_300, ENTER], [3_600, ENTER]])).toEqual([ENTER])
    expect(k.text).toBe('hello')
  })
  it('an arrow and then ENTER at once, also with words waiting', () => {
    const k = new Keeper()
    expect(press(k, [...words('hello', 0), [2_000, DOWN], [2_100, ENTER]])).toEqual([DOWN, ENTER])
    expect(k.text).toBe('hello')
  })
  it('a number picks, but not in the middle of words', () => {
    expect(press(new Keeper(), [[1_500, '1']])).toEqual(['1'])
    const k = new Keeper()
    expect(press(k, [...words('page', 0), [2_000, '1']])).toEqual([])
    expect(k.text).toBe('page1')
  })
  it('no key at all before it was in view for a second', () => {
    for (const d of [ENTER, DOWN, '1', ESC, ' ', '\t', '\x03', '\x1bb']) expect(press(new Keeper(), [[SEEN_MS - 10, d]]), JSON.stringify(d)).toEqual([])
  })
})

describe('an agent that asks nothing yet', () => {
  it('ENTER is dropped, ⌃C goes through', () => {
    const k = new Keeper()
    expect(press(k, [[0, ENTER], ...words('hi', 100), [300, ENTER], [400, DOWN], [500, '\x03']], null)).toEqual(['\x03'])
    expect(k.text).toBe('hi')
  })
  it('what the terminal itself answers its program goes through and disturbs nothing', () => {
    for (const d of ['\x1b[I', '\x1b[O', '\x1b[?1;2c', '\x1b[>0;276;0c', '\x1b[12;40R', '\x1b]10;rgb:ff/ff/ff\x07', '\x1b[<0;3;4M', '\x1bP1$r0m\x1b\\']) {
      const k = new Keeper()
      expect(press(k, [...words('a', 0), [10, d]], null), JSON.stringify(d)).toEqual([d])
      expect(k.text).toBe('a')
    }
  })
})
