/**
 * The relay types only into a prompt box it can positively see as empty
 * (issue 11's delivery guard). "No menu on screen" let a blank screen, a
 * permission prompt with no keypress hint and a half-written message through.
 */

import { describe, it, expect } from 'vitest'
import { composerState, queuesWhileWorking, showsPaste } from '../composer'

const RULE = '─'.repeat(84)
const claude = (above: string[], box: string[] = ['❯ '], hint = '  ⏵⏵ auto mode on · ? for shortcuts') =>
  [...above, '', RULE, ...box, RULE, hint, 'harNES | Opus | Ctx: 9%'].join('\n')

describe('composerState: Claude Code', () => {
  it('an empty box is empty, working or not', () => {
    expect(composerState('claude', claude(['⏺ Done. All 42 tests pass.']))).toBe('empty')
    expect(composerState('claude', claude(['⏺ Bash(npm test)', '✻ Cogitating… (12s · esc to interrupt)']))).toBe('empty')
  })

  it('the placeholder is not a draft', () => {
    expect(composerState('claude', claude(['welcome'], ['❯ Try "refactor src/a.ts"']))).toBe('empty')
  })

  it('a draft is text, one line or several', () => {
    expect(composerState('claude', claude(['⏺ Done.'], ['❯ please also fix the']))).toBe('text')
    expect(composerState('claude', claude(['⏺ Done.'], ['❯ first line', '  second line']))).toBe('text')
  })

  it('a permission prompt is not a composer, with or without a keypress hint', () => {
    const prompt = ['⏺ Bash(rm -rf build)', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'].join('\n')
    expect(composerState('claude', prompt)).toBe('none')
    // Even drawn above a box, the choice list wins: Enter would answer it.
    expect(composerState('claude', claude(['Do you want to proceed?', '❯ 1. Yes', '  2. No']))).toBe('none')
  })

  it('a blank or starting screen has no composer', () => {
    expect(composerState('claude', '')).toBe('none')
    expect(composerState('claude', null)).toBe('none')
    expect(composerState('claude', ' ▐▛███▜▌   Claude Code v2.1\n')).toBe('none')
  })

  it('reads the boxed composer of earlier releases', () => {
    const box = (inner: string) => ['● Read(a.ts)', '', '╭────────────────╮', `│ > ${inner.padEnd(13)}│`, '╰────────────────╯', '  ? for shortcuts'].join('\n')
    expect(composerState('claude', box(''))).toBe('empty')
    expect(composerState('claude', box('half a'))).toBe('text')
  })
})

describe('composerState: Codex', () => {
  it('its placeholders are empty; anything else is text', () => {
    const codex = (line: string) => ['• Reviewing the diff', '', `› ${line}`, '  gpt-6.2-sol   default · /w'].join('\n')
    expect(composerState('codex', codex('Ask Codex to do anything'))).toBe('empty')
    expect(composerState('codex', codex('Ask a follow-up question'))).toBe('empty')
    expect(composerState('codex', codex(''))).toBe('empty')
    expect(composerState('codex', codex('check the tests'))).toBe('text')
  })

  it('an approval list is not a composer', () => {
    expect(composerState('codex', ['Allow command?', '› 1. Yes, proceed', '  2. No'].join('\n'))).toBe('none')
  })
})

describe('the rest', () => {
  it('an agent it does not know is never guessed at', () => {
    expect(composerState('aider', '> ')).toBe('none')
  })
  it('only Claude takes a message typed while it works', () => {
    expect(queuesWhileWorking('claude')).toBe(true)
    expect(queuesWhileWorking('codex')).toBe(false)
  })
  it('sees its own paste, or Claude folding it to a marker', () => {
    expect(showsPaste(claude([], ['❯ [Pasted text #1 +40 lines]']), 'x')).toBe(true)
    expect(showsPaste(claude([], ['❯ [PARTY MESSAGE] from=harNES']), '[PARTY MESSAGE] from=harNES  role=host')).toBe(true)
    expect(showsPaste(claude([]), 'something else')).toBe(false)
  })
})
