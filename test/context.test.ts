import { describe, it, expect } from 'vitest'
import {
  contextTokensFromUsage,
  windowFromModel,
  ratchetWindow,
  windowFromCompactBoundary,
  tierForObserved,
  hpFromContext,
  hpFromStatusline,
  tierForPct,
  segmentsForPct,
  ContextTracker,
  DEFAULT_WINDOW,
  SEGMENT_COUNT,
  contextPercentFromScreen,
} from '@core/context'

describe('contextTokensFromUsage', () => {
  it('sums the three prompt components, which is what occupies context', () => {
    // Shape taken verbatim from a real transcript assistant entry.
    expect(
      contextTokensFromUsage({
        input_tokens: 2,
        cache_creation_input_tokens: 1271,
        cache_read_input_tokens: 419448,
        output_tokens: 923,
      }),
    ).toBe(420_721)
  })

  it('excludes output_tokens - it was returned, not sent', () => {
    const withOutput = contextTokensFromUsage({ input_tokens: 100, output_tokens: 9999 })
    expect(withOutput).toBe(100)
  })

  it('tolerates partial usage objects', () => {
    expect(contextTokensFromUsage({ cache_read_input_tokens: 50 })).toBe(50)
    expect(contextTokensFromUsage({ input_tokens: 0 })).toBe(0)
  })

  it('returns null (not 0) when there is nothing usable, so the last reading survives', () => {
    expect(contextTokensFromUsage(null)).toBeNull()
    expect(contextTokensFromUsage(undefined)).toBeNull()
    expect(contextTokensFromUsage({})).toBeNull()
    expect(contextTokensFromUsage({ output_tokens: 500 })).toBeNull()
  })

  it('ignores garbage values rather than producing NaN', () => {
    const u = { input_tokens: Number.NaN, cache_read_input_tokens: 10 } as never
    expect(contextTokensFromUsage(u)).toBe(10)
    expect(contextTokensFromUsage({ input_tokens: -5 } as never)).toBeNull()
  })
})

describe('windowFromModel', () => {
  it('reads the explicit 1m suffix', () => {
    expect(windowFromModel('claude-opus-5[1m]')).toBe(1_000_000)
    expect(windowFromModel('opus[1m]')).toBe(1_000_000)
  })

  it('defaults a bare model id to the small tier - a resolved id hides the 1m suffix', () => {
    expect(windowFromModel('claude-opus-5')).toBe(DEFAULT_WINDOW)
    expect(windowFromModel('claude-fable-5')).toBe(DEFAULT_WINDOW)
  })

  it('defaults on missing/odd input', () => {
    expect(windowFromModel(null)).toBe(DEFAULT_WINDOW)
    expect(windowFromModel(undefined)).toBe(DEFAULT_WINDOW)
    expect(windowFromModel('<synthetic>')).toBe(DEFAULT_WINDOW)
  })
})

describe('ratchetWindow', () => {
  it('leaves the assumption alone while observations fit inside it', () => {
    expect(ratchetWindow(200_000, 150_000)).toBe(200_000)
    expect(ratchetWindow(200_000, 200_000)).toBe(200_000)
  })

  it('promotes a tier once an observation proves the window bigger', () => {
    expect(ratchetWindow(200_000, 420_721)).toBe(1_000_000)
  })

  it('never ratchets DOWN - a small reading only means the session is young', () => {
    expect(ratchetWindow(1_000_000, 5_000)).toBe(1_000_000)
  })

  it('trusts the observation past every known tier', () => {
    expect(ratchetWindow(200_000, 2_000_000)).toBe(2_000_000)
  })
})

describe('windowFromCompactBoundary', () => {
  it('takes preTokens from an auto compact as the empirical ceiling', () => {
    expect(windowFromCompactBoundary({ trigger: 'auto', preTokens: 156_773 })).toBe(156_773)
  })

  it('ignores a manual compact - the user can /compact at any depth', () => {
    expect(windowFromCompactBoundary({ trigger: 'manual', preTokens: 146_337 })).toBeNull()
  })

  it('ignores malformed metadata', () => {
    expect(windowFromCompactBoundary(null)).toBeNull()
    expect(windowFromCompactBoundary({ trigger: 'auto' })).toBeNull()
    expect(windowFromCompactBoundary({ trigger: 'auto', preTokens: 0 })).toBeNull()
  })
})

describe('tierForObserved', () => {
  it('snaps a real-world auto-compact ceiling up to its tier', () => {
    // Both clusters seen across 138 real auto-compacts.
    expect(tierForObserved(156_773)).toBe(200_000)
    expect(tierForObserved(1_007_826)).toBeGreaterThan(200_000)
  })
})

describe('hpFromContext', () => {
  it('reports HP REMAINING, not consumption', () => {
    const hp = hpFromContext(50_000, 200_000)
    expect(hp.remainingPct).toBe(75)
    expect(hp.used).toBe(50_000)
  })

  it('is full at zero used and empty at the brim', () => {
    expect(hpFromContext(0, 200_000).remainingPct).toBe(100)
    expect(hpFromContext(200_000, 200_000).remainingPct).toBe(0)
  })

  it('clamps an over-full reading rather than going negative', () => {
    const hp = hpFromContext(250_000, 200_000)
    expect(hp.remainingPct).toBe(0)
  })

  it('falls back to the default window on a nonsense one', () => {
    expect(hpFromContext(1000, 0).window).toBe(DEFAULT_WINDOW)
    expect(hpFromContext(1000, Number.NaN).window).toBe(DEFAULT_WINDOW)
  })

  it('marks whether the window was inferred', () => {
    expect(hpFromContext(1, 200_000, true).inferred).toBe(true)
    expect(hpFromContext(1, 200_000, false).inferred).toBe(false)
  })
})

describe('hpFromStatusline', () => {
  it('inverts used_percentage into remaining HP', () => {
    const hp = hpFromStatusline(32, 200_000)
    expect(hp.remainingPct).toBe(68)
  })

  it('is never marked inferred - the statusline is authoritative', () => {
    expect(hpFromStatusline(50, 1_000_000).inferred).toBe(false)
  })

  it('clamps a percentage outside 0-100', () => {
    expect(hpFromStatusline(120, 200_000).remainingPct).toBe(0)
    expect(hpFromStatusline(-5, 200_000).remainingPct).toBe(100)
  })
})

describe('tierForPct', () => {
  it('maps the palette thresholds', () => {
    expect(tierForPct(100)).toBe('ok')
    expect(tierForPct(50)).toBe('ok')
    expect(tierForPct(49)).toBe('warn')
    expect(tierForPct(20)).toBe('warn')
    expect(tierForPct(19)).toBe('low')
    expect(tierForPct(0)).toBe('low')
  })
})

describe('segmentsForPct', () => {
  it('reproduces the segment counts drawn in the mockups', () => {
    expect(segmentsForPct(68)).toBe(7)
    expect(segmentsForPct(92)).toBe(9)
    expect(segmentsForPct(42)).toBe(4)
    expect(segmentsForPct(15)).toBe(2)
  })

  it('only shows a full bar at a genuinely untouched window', () => {
    expect(segmentsForPct(100)).toBe(SEGMENT_COUNT)
    expect(segmentsForPct(99)).toBe(SEGMENT_COUNT - 1)
  })

  it('only shows an empty bar at genuinely zero', () => {
    expect(segmentsForPct(0)).toBe(0)
    expect(segmentsForPct(1)).toBe(1)
  })

  it('clamps out-of-range input', () => {
    expect(segmentsForPct(-10)).toBe(0)
    expect(segmentsForPct(150)).toBe(SEGMENT_COUNT)
  })
})

describe('ContextTracker', () => {
  it('reports nothing until it has seen something', () => {
    expect(new ContextTracker('claude-opus-5').snapshot()).toBeNull()
  })

  it('tracks usage and marks the window inferred', () => {
    const t = new ContextTracker('claude-opus-5')
    t.observeUsage({ input_tokens: 10, cache_read_input_tokens: 99_990 })
    const hp = t.snapshot()!
    expect(hp.used).toBe(100_000)
    expect(hp.window).toBe(200_000)
    expect(hp.remainingPct).toBe(50)
    expect(hp.inferred).toBe(true)
  })

  it('self-corrects a 1M session that never announced itself', () => {
    const t = new ContextTracker('claude-opus-5') // bare id, looks like 200K
    expect(t.contextWindow).toBe(200_000)
    t.observeUsage({ cache_read_input_tokens: 420_721 })
    expect(t.contextWindow).toBe(1_000_000)
    expect(t.snapshot()!.remainingPct).toBe(58)
  })

  it('lets a statusline reading pin the window and win over inference', () => {
    const t = new ContextTracker('claude-opus-5')
    t.observeUsage({ cache_read_input_tokens: 150_000 })
    t.observeStatusline(15, 1_000_000)
    expect(t.isWindowKnown).toBe(true)
    const hp = t.snapshot()!
    expect(hp.window).toBe(1_000_000)
    expect(hp.remainingPct).toBe(85)
    expect(hp.inferred).toBe(false)
  })

  it('does not let later inference disturb a pinned window', () => {
    const t = new ContextTracker()
    t.observeStatusline(10, 1_000_000)
    t.observeUsage({ cache_read_input_tokens: 50_000 })
    expect(t.contextWindow).toBe(1_000_000)
    expect(t.snapshot()!.used).toBe(50_000)
  })

  it('calibrates the window off an auto-compact and empties the bar', () => {
    const t = new ContextTracker('claude-opus-5')
    t.observeUsage({ cache_read_input_tokens: 156_000 })
    t.observeCompactBoundary({ trigger: 'auto', preTokens: 156_773 })
    expect(t.isWindowKnown).toBe(true)
    expect(t.contextWindow).toBe(200_000)
    expect(t.snapshot()!.remainingPct).toBe(100)
  })

  it('ignores a manual compact for calibration', () => {
    const t = new ContextTracker('claude-opus-5')
    t.observeCompactBoundary({ trigger: 'manual', preTokens: 30_000 })
    expect(t.isWindowKnown).toBe(false)
  })

  /**
   * THE STALE CARD. /compact by hand reclaims the context exactly as an auto
   * compact does, but the tracker returned early because a manual compact says
   * nothing about the ceiling - and so never emptied the bar. The card sat on
   * 11 HP in the red beside a statusline reading 0%.
   */
  it('empties the bar on a manual compact, to the exact post-compact figure', () => {
    const t = new ContextTracker('claude-opus-5')
    t.observeUsage({ cache_read_input_tokens: 180_062 })
    expect(t.snapshot()!.remainingPct).toBeLessThan(15)
    t.observeCompactBoundary({ trigger: 'manual', preTokens: 180_062, postTokens: 8_526 })
    expect(t.isWindowKnown).toBe(false)
    expect(t.snapshot()!.used).toBe(8_526)
    expect(t.snapshot()!.remainingPct).toBeGreaterThan(90)
  })

  it('empties the bar on a compact that carries no figures at all', () => {
    const t = new ContextTracker('claude-opus-5')
    t.observeUsage({ cache_read_input_tokens: 150_000 })
    t.observeCompactBoundary({})
    expect(t.snapshot()!.used).toBe(0)
  })

  it('widens on a model switch but never narrows', () => {
    const t = new ContextTracker('claude-opus-5')
    t.observeModel('claude-fable-5[1m]')
    expect(t.contextWindow).toBe(1_000_000)
    t.observeModel('claude-opus-5')
    expect(t.contextWindow).toBe(1_000_000)
  })

  it('keeps the last good reading when a junk entry arrives', () => {
    const t = new ContextTracker()
    t.observeUsage({ cache_read_input_tokens: 42_000 })
    t.observeUsage({})
    t.observeUsage(null)
    expect(t.snapshot()!.used).toBe(42_000)
  })

  it('survives the real trace shape: climb, model switch, keep climbing', () => {
    const t = new ContextTracker('claude-opus-5')
    for (const n of [39_419, 108_438, 187_874, 246_068]) {
      t.observeUsage({ cache_read_input_tokens: n })
    }
    expect(t.contextWindow).toBe(1_000_000) // 246K proved it
    t.observeModel('claude-fable-5')
    t.observeUsage({ cache_read_input_tokens: 173_859 })
    t.observeUsage({ cache_read_input_tokens: 420_721 })
    const hp = t.snapshot()!
    expect(hp.used).toBe(420_721)
    expect(hp.window).toBe(1_000_000)
    expect(hp.tier).toBe('ok')
  })
})

describe('the agent\'s own figure, off its screen', () => {
  /** Claude Code's foot: an input box, a status line, a hint row. */
  const screen = (status: string) =>
    ['● Read(src/core/context.ts)', '', '╭────────────────────╮', '│ >                  │',
     '╰────────────────────╯', status].join('\n')

  it('reads a percentage that counts UP as percent used', () => {
    expect(contextPercentFromScreen(screen('crystal-echoes | main | Opus 5 | Ctx: 0% | Usage: ~'))).toBe(0)
    expect(contextPercentFromScreen(screen('Ctx: 37%'))).toBe(37)
    expect(contextPercentFromScreen(screen('ctx:100%'))).toBe(100)
  })

  it('reads a percentage that counts DOWN by inverting it', () => {
    // The same fact the other way round. Reading one as the other would put a
    // full bar on an almost-full session.
    expect(contextPercentFromScreen(screen('? for shortcuts    Context left until auto-compact: 11%'))).toBe(89)
    expect(contextPercentFromScreen(screen('Context left: 100%'))).toBe(0)
  })

  it('prefers the remaining spelling, which contains the other pattern', () => {
    expect(contextPercentFromScreen(screen('Ctx: 5% · Context left until auto-compact: 40%'))).toBe(60)
  })

  it('looks only at the foot, so prose cannot become a gauge', () => {
    const chatty = ['The build was Ctx: 90% faster after the change.', '', 'a', 'b', 'c', 'd', 'e', 'f'].join('\n')
    expect(contextPercentFromScreen(chatty)).toBeNull()
  })

  it('answers null for a screen that says nothing about context', () => {
    expect(contextPercentFromScreen(screen('player@harnes-mac harNES %'))).toBeNull()
    expect(contextPercentFromScreen('')).toBeNull()
    expect(contextPercentFromScreen(null)).toBeNull()
    // A model name is not a reading.
    expect(contextPercentFromScreen(screen('Opus 5 (1M context) | @you'))).toBeNull()
  })

  it('refuses a percentage outside the scale', () => {
    expect(contextPercentFromScreen(screen('Ctx: 240%'))).toBeNull()
  })
})

describe('ContextTracker takes the screen figure', () => {
  it('shows a full bar for a fresh session that reports 0%, rather than nothing', () => {
    // THE BUG THIS PINS: a console you had just opened showed `--` while the
    // terminal under it said Ctx: 0%.
    const t = new ContextTracker('claude-opus-5')
    expect(t.snapshot()).toBeNull()
    t.observeScreenPercent(0)
    expect(t.snapshot()?.remainingPct).toBe(100)
  })

  it('inverts, so ten percent used is ninety percent of the bar', () => {
    const t = new ContextTracker()
    t.observeScreenPercent(10)
    expect(t.snapshot()?.remainingPct).toBe(90)
    t.observeScreenPercent(80)
    expect(t.snapshot()?.remainingPct).toBe(20)
  })

  it('does not wear the tilde: the agent reported it, we did not infer it', () => {
    const t = new ContextTracker()
    t.observeScreenPercent(40)
    expect(t.snapshot()?.inferred).toBe(false)
  })

  it('stays right when the window ratchets under it', () => {
    const t = new ContextTracker()
    t.observeScreenPercent(25)
    t.observeUsage({ input_tokens: 900_000 })
    // The window has grown; a quarter of it is still a quarter.
    expect(t.snapshot()?.remainingPct).toBe(75)
  })

  it('yields to a real statusline, which carries the window too', () => {
    const t = new ContextTracker()
    t.observeScreenPercent(90)
    t.observeStatusline(10, 200_000)
    expect(t.snapshot()?.remainingPct).toBe(90)
  })
})

/**
 * Reading the agent's own figure off a screen that has things UNDER it.
 *
 * The case that broke: Claude Code prints its running agents below its own
 * status line, one row each, so a session with four of them buried the figure
 * seven lines deep and a six-line tail never saw it. The rail fell back to
 * inferring and showed 92 next to a terminal printing 10% used.
 */
describe('contextPercentFromScreen, under a running agent list', () => {
  const statusline =
    'kettle-songs │ ⎇ master │ Opus 5 (1M context) │ @player │ Ctx: 10% │ Usage: 4% · Wk: 20% 21h left'
  const agentRows = [
    '● main',
    '○ research-kettle      You are listening for the first kettle to sing  4m 28s · ↓ 142.8k tokens',
    '○ research-libs        You are sorting the tea by its colour          4m 13s · ↓ 147.4k tokens',
    '○ research-bar-sample  You are counting the cups on the upper shelf  3m 59s · ↓ 80.7k tokens',
    '○ research-saucers     You are looking for the OTHER SAUCERS          3m 47s · ↓ 76.0k tokens',
    '  board',
  ]
  const screen = ['> keep going', statusline, '▶▶ auto mode on (shift+tab to cycle)', ...agentRows].join('\n')

  it('finds the figure however many rows sit below it', () => {
    expect(contextPercentFromScreen(screen)).toBe(10)
  })

  it('is not fooled by the other percentages on the same line', () => {
    // Usage and the weekly figure are both percentages and neither is context.
    expect(contextPercentFromScreen(statusline)).toBe(10)
  })

  it('takes the LOWEST match, so a status line beats prose above it', () => {
    // An agent quoting a context figure in its own output must not win over the
    // real one printed underneath.
    const withProse = ['I measured Ctx: 77% earlier in the run.', statusline].join('\n')
    expect(contextPercentFromScreen(withProse)).toBe(10)
  })

  it('still reads the counts-down spelling', () => {
    expect(contextPercentFromScreen(['some output', 'Context left until auto-compact: 88%'].join('\n'))).toBe(12)
  })

  it('reads a field, not a sentence', () => {
    // Scanning whole lines gave back the buried figure and gave up the tail's
    // protection; the field boundary is what buys it back.
    expect(contextPercentFromScreen('The build was Ctx: 90% faster after the change.')).toBeNull()
    expect(contextPercentFromScreen('we cut Ctx: 40% off the prompt and moved on')).toBeNull()
    // ...while every shape a real status line takes still reads.
    expect(contextPercentFromScreen('Ctx: 10%')).toBe(10)
    expect(contextPercentFromScreen('repo │ main │ Ctx: 10% │ Usage: 4%')).toBe(10)
    expect(contextPercentFromScreen('repo · Ctx: 33%')).toBe(33)
  })

  it('answers null when the screen carries no figure at all', () => {
    expect(contextPercentFromScreen(agentRows.join('\n'))).toBeNull()
    expect(contextPercentFromScreen('Opus 5 (1M context) · no numbers here')).toBeNull()
  })
})
