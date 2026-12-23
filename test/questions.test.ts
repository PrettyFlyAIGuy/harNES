import { describe, expect, it } from 'vitest'
import recorded from './fixtures/questions.json'
import { atQuestion } from '../src/core/cast'
import { asksNow, boxHoldsOnly, composerState } from '../src/core/composer'
import { liveEnd, looksWaiting, menuOpen } from '../src/core/status'

/**
 * A QUESTION IS SEEN IN A NARROW PANE TOO. The agents break its words and its
 * key hint over many lines there, and Claude Code scrolls the caret out of its
 * own question. One that is missed can get a Return harNES meant for a prompt.
 */
describe('real questions, 100 to 18 columns wide', () => {
  for (const q of recorded.asks) {
    it(`${q.agent}: ${q.what}, ${q.cols} wide`, () => {
      expect(looksWaiting(q.screen), 'HELP').toBe(true)
      expect(atQuestion(q.screen), 'casts, keep warm and SUMMON').toBe(true)
      // The sign-in list prints no key hint, so it is a question but not a menu by its hint.
      if (q.what !== 'how to sign in') expect(menuOpen(q.screen), 'menu').toBe(true)
      // The second lock on Return: there is no prompt box to type into.
      expect(composerState(q.agent, q.screen)).toBe('none')
      expect(boxHoldsOnly(q.agent, q.screen, 'Keep going.')).toBe(false)
    })
  }
})

describe('the same widths with nothing asked', () => {
  for (const q of recorded.quiet) {
    it(`${q.agent}: ${q.what}, ${q.cols} wide`, () => {
      expect(looksWaiting(q.screen), 'HELP').toBe(false)
      expect(atQuestion(q.screen)).toBe(false)
      expect(liveEnd(q.screen), 'its prompt box is in sight').toBeNull()
    })
  }

  it('a reply that talks about keys, above an empty prompt, is not a question', () => {
    const rule = '─'.repeat(31)
    const screen = ['● Press enter to', '  continue, or esc to', '  cancel. Then:', '  1. Do you want to', '  proceed?', '', rule, '❯ ', rule, '  ? for shortcuts'].join('\n')
    expect(liveEnd(screen)).toBeNull()
    expect(asksNow(screen)).toBe(false)
  })
})

describe('the answer is kept for a screen that has not changed', () => {
  it('and is right again for each one after many others', () => {
    const all = [...recorded.asks.map((q) => [q.screen, true] as const), ...recorded.quiet.map((q) => [q.screen, false] as const)]
    for (let round = 0; round < 3; round++) {
      for (const [screen, want] of all) expect(looksWaiting(screen)).toBe(want)
      for (let i = 0; i < 150; i++) expect(looksWaiting(`line ${round} ${i}`)).toBe(false)
    }
  })

  it('a question that comes up on a quiet screen is seen at once, and gone at once', () => {
    const quiet = '● Done.\n'
    const asks = `${quiet}Do you want to proceed?\n❯ 1. Yes\n  2. No`
    for (const [screen, want] of [[quiet, false], [quiet, false], [asks, true], [asks, true], [quiet, false]] as const) expect(looksWaiting(screen)).toBe(want)
  })
})
