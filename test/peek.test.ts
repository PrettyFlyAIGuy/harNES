/**
 * The one line a party card shows about what its pane is doing.
 *
 * Every screen below is the shape a real agent draws: an action list, then a
 * box around an empty prompt, then a hint row. The rule exists because the
 * last non-empty line of that is furniture, and a rail that reported
 * "? for shortcuts" on every card would be worse than one that reported
 * nothing at all.
 */

import { describe, it, expect } from 'vitest'
import { PEEK_MAX, peekLine } from '@core/status'
import { contestedPanes } from '@core/projects'

/** A Claude Code screen: actions, then the input box, then the hint row. */
const claudeIdle = [
  '● Read(src/core/status.ts)',
  '  ⎿  Read 459 lines',
  '',
  '● Bash(npm test -- party)',
  '  ⎿  Tests 38 passed (38)',
  '',
  '● The dwell gate holds. A pane that resumes printing resets the clock.',
  '',
  '╭──────────────────────────────────────────────────────────╮',
  '│ >                                                        │',
  '╰──────────────────────────────────────────────────────────╯',
  '  ? for shortcuts                    Context left: 11%',
].join('\n')

const claudeWorking = [
  '● Bash(npm run verify)',
  '  ⎿  Running…',
  '',
  '✻ Hyperspacing… (2m 14s · ↓ 8.1k tokens)',
  '',
  '╭──────────────────────────────────────────────────────────╮',
  '│ >                                                        │',
  '╰──────────────────────────────────────────────────────────╯',
].join('\n')

const codex = [
  '• Ran npm test',
  '• Reviewing the diff against the task',
  '',
  '› Ask Codex to do anything',
  '  gpt-5.6-sol   default · /Users/you/work',
].join('\n')

const shell = ['$ npm run build', 'built in 1.21s', 'player@harnes-mac harNES %'].join('\n')

describe('peekLine', () => {
  it('reports the agent\'s newest marked line, not the furniture under it', () => {
    expect(peekLine(claudeIdle)).toBe('The dwell gate holds. A pane that resumes printing resets the clock.')
    expect(peekLine(claudeWorking)).toBe('Hyperspacing… (2m 14s · ↓ 8.1k tokens)')
    expect(peekLine(codex)).toBe('Reviewing the diff against the task')
  })

  it('never returns the hint row, the box, or an empty prompt', () => {
    for (const screen of [claudeIdle, claudeWorking, codex]) {
      const out = peekLine(screen)!
      expect(out).not.toMatch(/shortcuts|Context left/)
      expect(out).not.toMatch(/^[╭╰│─]/)
      expect(out).not.toBe('>')
    }
  })

  it('falls back to the last real line when nothing is marked', () => {
    // A shell marks nothing. Its prompt IS what it is doing, so that is honest.
    expect(peekLine(shell)).toBe('player@harnes-mac harNES %')
    expect(peekLine('one\ntwo\n\n   \n')).toBe('two')
  })

  it('sees through the box a line is drawn inside', () => {
    expect(peekLine('│ ● Edit(src/main/index.ts)   │')).toBe('Edit(src/main/index.ts)')
  })

  it('skips a bare marker, which is a spinner with nothing behind it', () => {
    expect(peekLine('● Bash(npm test)\n✻')).toBe('Bash(npm test)')
  })

  it('answers null for a screen with nothing on it', () => {
    expect(peekLine('')).toBeNull()
    expect(peekLine(null)).toBeNull()
    expect(peekLine('\n\n   \n')).toBeNull()
    expect(peekLine('╭────╮\n│    │\n╰────╯')).toBeNull()
    expect(peekLine('  ? for shortcuts')).toBeNull()
  })

  it('strips ANSI, because the buffer is a rendered screen and colours are not words', () => {
    expect(peekLine('[32m● Edit(a.ts)[0m')).toBe('Edit(a.ts)')
  })

  it('trims to the width a card can hold, with an ellipsis', () => {
    const long = `● ${'x'.repeat(200)}`
    const out = peekLine(long)!
    expect(out.length).toBe(PEEK_MAX)
    expect(out.endsWith('…')).toBe(true)
    expect(peekLine(long, 10)).toHaveLength(10)
  })
})

describe('contestedPanes', () => {
  const p = (id: string, cwd: string) => ({ id, cwd })

  it('names every pane sharing a directory with another', () => {
    const out = contestedPanes([p('a', '/work/one'), p('b', '/work/one'), p('c', '/work/two')])
    expect([...out].sort()).toEqual(['a', 'b'])
  })

  it('says nothing when every pane has its own', () => {
    expect(contestedPanes([p('a', '/work/one'), p('b', '/work/two')]).size).toBe(0)
    expect(contestedPanes([]).size).toBe(0)
  })

  it('counts three in one folder as three contested', () => {
    const out = contestedPanes([p('a', '/w'), p('b', '/w'), p('c', '/w')])
    expect(out.size).toBe(3)
  })

  it('lets a caller exempt panes it knows are safe', () => {
    // A duo whose reviewer is read-only shares a tree on purpose.
    const out = contestedPanes([p('a', '/w'), p('b', '/w')], new Set(['b']))
    expect(out.size).toBe(0)
  })

  it('ignores a pane with no directory rather than grouping the blanks', () => {
    expect(contestedPanes([p('a', ''), p('b', '')]).size).toBe(0)
  })
})
