/**
 * THE CARD'S LAST LINE SKIPS CLAUDE CODE'S TIMER LINE ("Churned for 51s · done
 * 12:04 PM") for the agent's last real line, and the timing goes to the
 * tooltip. Matched by shape, not by a list of verbs. Real lines from real panes.
 */
import { peekLine, peekTimer, timerText } from '@core/status'

const REAL = [
  ['Churned for 51s · done 12:04 PM', 'worked 51s\u2003done 12:04 PM'],
  ['Cogitated for 2m 14s · done 9:02 AM', 'worked 2m 14s\u2003done 9:02 AM'],
  ['Sautéed for 1m 3s', 'worked 1m 3s'],
  ['Brewed for 18s', 'worked 18s'],
  ['Baked for 1h 2m 5s · done 11:58 PM', 'worked 1h 2m 5s\u2003done 11:58 PM'],
  ['Crunched for 18s', 'worked 18s'],
  ['Worked for 4m 0s · done 3:15 PM', 'worked 4m 0s\u2003done 3:15 PM'],
  // A verb no list would have held.
  ['Flibbertigibbeted for 7s', 'worked 7s'],
] as const

describe('the timer line, by shape', () => {
  it.each(REAL)('%s', (line, said) => {
    expect(timerText(line)).toBe(said)
  })
  it('is not a sentence that merely has "for" in it', () => {
    expect(timerText('Waited for the build')).toBeNull()
    expect(timerText('Fixed for 3 platforms')).toBeNull()
    expect(timerText('Searched for 5 files')).toBeNull()
    expect(timerText('Edit(src/colony.rs)')).toBeNull()
    // The running spinner is what the agent is doing now, and stays.
    expect(timerText('Churning… (12s · ↓ 1.2k tokens · esc to interrupt)')).toBeNull()
  })
})

describe('the card skips it', () => {
  const screen = [
    '● Eight of the nine assertions were stale; one was a real colour-rule break.',
    '',
    '● Fixed that one and added requirements for the new feature.',
    '',
    '✻ Churned for 51s · done 12:04 PM',
    '',
    '╭────────────────────────╮',
    '│ >                      │',
    '╰────────────────────────╯',
    '  ? for shortcuts',
  ].join('\n')
  it('shows the agent\'s last real line, and carries the timing for the tooltip', () => {
    expect(peekLine(screen)).toBe('Fixed that one and added requirements for the new feature.')
    expect(peekTimer(screen)).toBe('worked 51s\u2003done 12:04 PM')
  })
  it('an unmarked timer line is skipped too', () => {
    const s = '● Rendered the reel.\n\n  Sautéed for 1m 3s · done 9:41 AM\n'
    expect(peekLine(s)).toBe('Rendered the reel.')
    expect(peekTimer(s)).toBe('worked 1m 3s\u2003done 9:41 AM')
  })
  it('no timing once the agent has said something newer: it would describe the wrong turn', () => {
    const s = '✻ Baked for 18s · done 9:00 AM\n\n● Starting the next step.\n'
    expect(peekLine(s)).toBe('Starting the next step.')
    expect(peekTimer(s)).toBeNull()
  })
  it('a screen with nothing but a timer line has no line to show', () => {
    expect(peekLine('✻ Crunched for 18s\n')).toBeNull()
  })
})
