/**
 * WORKING BLIPS: an idle pane reading WORKING for six seconds with nothing
 * happening in it, and then DONE.
 *
 * Every case here is a shape measured in a real run: most WORKING spells
 * under twelve seconds, many exactly 5.9s; some within 3s of selecting the
 * pane and more about eight seconds after that; one from typing a question
 * without sending it; idle panes
 * that came out of a blip as DONE. In that log the idle panes printed bytes
 * on nearly every tick, so these tests keep the byte rhythm busy throughout:
 * the screen is the only thing that can tell work from a blip.
 */
import { describe, it, expect } from 'vitest'
import {
  BlockedGate,
  OutputRhythm,
  ScreenSettle,
  WorkHold,
  computeStatus,
  inputCause,
  composerDraft,
  isTerminalReport,
  refreshSeen,
  CAUSE_WINDOW_MS,
} from '@core/status'
import type { NeedsReason } from '@shared/types'

type NeedsReasonLike = NeedsReason | null

const RULE = '─'.repeat(84)
/** A Claude Code screen: what is above the input box, the box, the hint row, the status line. */
const screen = (above: string[], draft = '', hint = '? for shortcuts') =>
  [...above, '', RULE, `❯ ${draft}`, RULE, `  ⏵⏵ auto mode on · ${hint}`, 'harNES | Opus | Ctx: 9%'].join('\n')
const IDLE = screen(['⏺ Done. All 42 tests pass.'])
/** One change above the box and then nothing: the measured blip. */
const NUDGED = screen(['⏺ Done. All 42 tests pass.', '  Image in clipboard · ctrl+v to paste'])
const QUESTION = screen(['⏺ Bash(rm -rf build)', 'Do you want to proceed?', '❯ 1. Yes', '  2. No'])
const spinner = (i: number) => screen(['⏺ Done. All 42 tests pass.', '> next', `${'✻✶✳✢'[i % 4]} Cogitating… (${Math.floor(i / 7)}s · esc to interrupt)`])

const TICK = 150

/**
 * One pane, ticked the way main ticks it. Bytes arrive on every tick, as they
 * did on the measured board. `at` schedules what happens to the pane.
 */
function pane(opts: { visible?: boolean; buffer?: string } = {}) {
  const rhythm = new OutputRhythm()
  const settle = new ScreenSettle()
  const gate = new BlockedGate()
  const hold = new WorkHold()
  let buffer = opts.buffer ?? IDLE
  let shown: { status: string; needsReason: NeedsReasonLike } = { status: 'idle', needsReason: null }
  let stateSince: number | null = null
  let seenAt: number | null = 0
  let t = 0
  const events: Array<[number, () => void]> = []
  const history: Array<{ t: number; status: string; needsReason: NeedsReasonLike; why?: string }> = []

  const api = {
    settle,
    at(when: number, fn: () => void) {
      events.push([when, fn])
      events.sort((a, b) => a[0] - b[0])
      return api
    },
    show(b: string) {
      buffer = b
    },
    /** Tick until `until`, recording every change of word. */
    run(until: number) {
      for (; t <= until; t += TICK) {
        while (events.length > 0 && events[0]![0] <= t) events.shift()![1]()
        rhythm.onOutput(t)
        settle.observe(buffer, t)
        seenAt = refreshSeen(opts.visible === true, t, seenAt)
        const out = computeStatus({ rhythm, settle, hold, gate, buffer, now: t, stateSince, seenAt, wasWorking: shown.status === 'working' })
        stateSince = out.stateSince
        if (out.status !== shown.status || out.needsReason !== shown.needsReason) {
          history.push({ t, status: out.status, needsReason: out.needsReason, why: out.why })
        }
        shown = { status: out.status, needsReason: out.needsReason }
      }
      return api
    },
    get shown() {
      return shown
    },
    history,
    everWorking: () => history.some((h) => h.status === 'working'),
    firstWorking: () => history.find((h) => h.status === 'working')?.t ?? null,
  }
  // The pane has sat idle a while before the story starts, as every measured one had.
  api.run(10_000)
  return api
}

describe('the measured blips no longer read as WORKING', () => {
  it('a single change on screen, with bytes flowing, is not work', () => {
    // The 5.9s spell: one change, 3s unsettled, 3s held. Some had no
    // switch near them at all.
    const p = pane()
    p.at(12_000, () => p.show(NUDGED)).run(30_000)
    expect(p.everWorking()).toBe(false)
  })

  it('typing a question without sending it is not work', () => {
    // The owner's report. A long draft wraps the box past the few lines the
    // settle region allows for it, so every key moves the region we read.
    const p = pane()
    const draft = 'can you check why the build is failing on the release branch and '
    for (let i = 0; i < 40; i++) {
      const at = 12_000 + i * 180
      p.at(at, () => {
        p.settle.caused('typing', at) // what main does with a key: see inputCause
        const lines = draft.slice(0, i + 1).match(/.{1,8}/g) ?? []
        p.show(['⏺ Done.', '', RULE, `❯ ${lines.join('\n')}`, RULE, '  ? for shortcuts'].join('\n'))
      })
    }
    p.run(30_000)
    expect(p.everWorking()).toBe(false)
  })

  it('selecting a pane: the repaint and the clipboard hint a second later are not work', () => {
    // The first burst: within 3s of the selection. Claude Code repaints on
    // focus, then shows "Image in clipboard" about a second later.
    const p = pane()
    p.at(12_000, () => p.settle.caused('redraw', 12_000)) // the focus report a selection sends
    p.at(12_100, () => p.show(screen(['⏺ Done. All 42 tests pass.'], '', '← for agents')))
    p.at(12_250, () => p.show(screen(['⏺ Done.  All 42 tests pass.'], '', '← for agents')))
    p.at(13_400, () => p.show(NUDGED))
    p.run(20_000)
    expect(p.everWorking()).toBe(false)
  })

  it('the second burst - the hint going away eight seconds later - is not work', () => {
    // Many began 8.7 to 9.7s after a selection, each exactly 8.0s
    // after the first blip on the same pane: Claude Code's clipboard hint has
    // a timeout of 8000ms. Its removal lands outside the redraw window.
    const p = pane()
    p.at(12_000, () => p.settle.caused('redraw', 12_000))
    p.at(13_400, () => p.show(NUDGED))
    p.at(21_400, () => p.show(IDLE))
    p.run(35_000)
    expect(21_400 - 12_000).toBeGreaterThan(CAUSE_WINDOW_MS.redraw)
    expect(p.everWorking()).toBe(false)
  })

  it('waking from STANDBY: the banner and the resumed conversation are not work', () => {
    const p = pane({ buffer: '' })
    p.at(12_000, () => p.settle.caused('boot', 12_000))
    for (let i = 0; i < 12; i++) p.at(12_700 + i * 150, () => p.show(screen([`resumed line ${i}`, 'more'])))
    p.run(30_000)
    expect(p.everWorking()).toBe(false)
  })

  it('an idle pane off stage never comes out of a blip as DONE', () => {
    // 25 times in the log: idle -> working -> needs-you(done), on a pane that
    // had done nothing.
    const p = pane({ visible: false })
    p.at(12_000, () => p.show(NUDGED)).run(30_000)
    expect(p.history.map((h) => h.needsReason)).not.toContain('done')
    expect(p.shown.status).toBe('idle')
  })
})

describe('what must still read as WORKING, and how soon', () => {
  it('a sent prompt shows WORKING about as promptly as before', () => {
    const p = pane({ visible: false })
    p.at(12_000, () => p.settle.submitted(12_000))
    for (let i = 0; i < 80; i++) p.at(12_200 + i * 150, () => p.show(spinner(i)))
    p.run(35_000)
    // Bytes were already flowing, so the old rule fired on the first change.
    // The prompt keeps that: WORKING on the first changed screen.
    expect(p.firstWorking()).toBe(12_300)
    expect(p.history.find((h) => h.status === 'working')?.why).toBe('prompt')
    // ...and the end of a real turn off stage is still DONE.
    expect(p.history.at(-1)).toMatchObject({ status: 'needs-you', needsReason: 'done' })
  })

  it('an agent that starts on its own - a background task, a queued message - shows WORKING within 1.5s', () => {
    const p = pane()
    for (let i = 0; i < 80; i++) p.at(12_000 + i * 150, () => p.show(spinner(i)))
    p.run(30_000)
    const at = p.firstWorking()
    expect(at).not.toBeNull()
    expect(at! - 12_000).toBeLessThanOrEqual(1_500)
    expect(p.history.find((h) => h.status === 'working')?.why).toBe('motion')
  })

  it('a reduced-motion spinner, whose only movement is its counter, still shows within 2.5s', () => {
    const p = pane()
    for (let s = 0; s < 15; s++) p.at(12_000 + s * 1_000, () => p.show(screen(['⏺ ok', `✻ Cogitating… (${s}s · esc to interrupt)`])))
    p.run(30_000)
    expect(p.firstWorking()! - 12_000).toBeLessThanOrEqual(2_500)
  })

  it('a key that answers a menu starts work like a prompt', () => {
    expect(inputCause('1', true)).toBe('answer')
    expect(inputCause('1', false)).toBe('typing')
    expect(inputCause('\u001b[A', true)).toBe('typing') // an arrow only moves the caret
    expect(inputCause('\u001b[I\u001b[O', true)).toBe('redraw') // focus, not an answer
  })

  it('typing ahead while the agent works does not end the turn', () => {
    const p = pane()
    p.at(12_000, () => p.settle.submitted(12_000))
    for (let i = 0; i < 80; i++) {
      const at = 12_100 + i * 150
      p.at(at, () => {
        p.show(spinner(i))
        if (i > 10) p.settle.caused('typing', at)
      })
    }
    p.run(24_000)
    const working = p.history.filter((h) => h.status === 'working')
    expect(working).toHaveLength(1)
    expect(p.shown.status).toBe('working')
  })

  it('a question still reads HELP, and a blip under it does not retract it', () => {
    const p = pane({ buffer: QUESTION }).run(20_000)
    expect(p.shown).toEqual({ status: 'needs-you', needsReason: 'asked' })
    p.at(22_000, () => p.show(QUESTION + '\n')) // repaint, same question
    p.at(23_000, () => p.show(QUESTION.replace('2. No', '2. No, and tell Claude what to do differently')))
    p.run(40_000)
    expect(p.history.filter((h) => h.needsReason === 'asked')).toHaveLength(1)
  })
})

describe('a keep-alive turn never flags the pane', () => {
  // What a keep-alive looks like on screen: the line goes in, the spinner runs
  // for a few seconds on a cached request, "ok" comes back.
  const kept = (p: ReturnType<typeof pane>, at: number, seconds: number) => {
    p.at(at, () => p.settle.caused('keepalive', at))
    p.at(at + 100, () => p.show(screen(['⏺ Done. All 42 tests pass.', '> harNES keep-alive: holding this conversation’s cache.'])))
    const n = Math.round((seconds * 1000) / 150)
    for (let i = 0; i < n; i++) p.at(at + 200 + i * 150, () => p.show(spinner(i)))
    p.at(at + 300 + n * 150, () => p.show(screen(['⏺ Done. All 42 tests pass.', '> harNES keep-alive', '⏺ ok'])))
  }

  it('off stage: no WORKING, so no DONE, and the pane stays idle', () => {
    const p = pane({ visible: false })
    kept(p, 12_000, 8)
    p.run(40_000)
    expect(p.everWorking()).toBe(false)
    expect(p.history.map((h) => h.needsReason)).not.toContain('done')
    expect(p.shown).toEqual({ status: 'idle', needsReason: null })
  })

  it('a slow reply inside the window is still quiet', () => {
    const p = pane({ visible: false })
    kept(p, 12_000, 90)
    p.run(140_000)
    expect(p.everWorking()).toBe(false)
    expect(p.shown.status).toBe('idle')
  })

  it('a reply slower than the window shows as work: the stated limit', () => {
    const p = pane({ visible: false })
    kept(p, 12_000, CAUSE_WINDOW_MS.keepalive / 1000 + 20)
    p.run(12_000 + CAUSE_WINDOW_MS.keepalive + 40_000)
    expect(p.everWorking()).toBe(true)
  })

  it('the owner sending a prompt during the window is real work at once', () => {
    const p = pane({ visible: false })
    p.at(12_000, () => p.settle.caused('keepalive', 12_000))
    p.at(15_000, () => p.settle.submitted(15_000))
    for (let i = 0; i < 40; i++) p.at(15_200 + i * 150, () => p.show(spinner(i)))
    p.run(30_000)
    expect(p.firstWorking()).not.toBeNull()
    expect(p.history.find((h) => h.status === 'working')?.why).toBe('prompt')
  })

  it('a question during the window still reads HELP: a keep-alive hides work, never a need', () => {
    const p = pane({ visible: false })
    p.at(12_000, () => p.settle.caused('keepalive', 12_000))
    p.at(12_500, () => p.show(QUESTION))
    p.run(30_000)
    expect(p.shown).toEqual({ status: 'needs-you', needsReason: 'asked' })
  })
})

describe('an unsent draft in the box (composerDraft)', () => {
  it('a key starts one, and keeps its first time', () => {
    expect(composerDraft('h', null, 5)).toBe(5)
    expect(composerDraft('i', 5, 9)).toBe(5)
    expect(composerDraft('\u001b[A', null, 5)).toBe(5) // up recalls an old prompt into the box
  })
  it('a send or Ctrl-C ends it', () => {
    expect(composerDraft('\r', 5, 9)).toBeNull()
    expect(composerDraft('fix it\r', 5, 9)).toBeNull()
    expect(composerDraft('\u0003', 5, 9)).toBeNull()
  })
  it('focus and mouse reports and a menu answer are not text in the box', () => {
    expect(composerDraft('\u001b[I', null, 5)).toBeNull()
    expect(composerDraft('\u001b[<64;10;5M', null, 5)).toBeNull()
    expect(composerDraft('\u001b[M`!!', null, 5)).toBeNull()
    expect(composerDraft('1', null, 5, true)).toBeNull()
    expect(composerDraft('1', null, 5, false)).toBe(5)
  })
  it("the terminal's answers to the agent's questions are not typing and leave no draft", () => {
    // What xterm writes back when Claude Code asks, at start and every half hour after.
    const answers = [
      '\u001b]11;rgb:0000/0000/0000\u0007', // background colour
      '\u001b]11;rgb:0000/0000/0000\u001b\\', // the same, ended the other way
      '\u001b[?1;2c', // device attributes
      '\u001b[>0;276;0c', // secondary device attributes
      '\u001bP>|xterm.js(5.5.0)\u001b\\', // the terminal's name
      '\u001b[?0u', // keyboard protocol flags
      '\u001b[?12;1R', // cursor position, asked the DEC way
      '\u001b[12;1R', // cursor position
      '\u001b[?2026;2$y', // a mode report
      '\u001b[0n', // status
      '\u001b[8;40;120t', // window size
      '\u001b[?1;2c\u001bP>|xterm.js(5.5.0)\u001b\\\u001b[?12;1R', // several in one write
    ]
    for (const a of answers) {
      expect(isTerminalReport(a), JSON.stringify(a)).toBe(true)
      expect(composerDraft(a, null, 5), JSON.stringify(a)).toBeNull()
      expect(composerDraft(a, 3, 5)).toBe(3) // and a real draft is left as it was
      expect(inputCause(a)).toBe('redraw')
    }
    // Keys stay keys: arrows, function keys, a keyboard-protocol key, pasted text, a lone Esc.
    for (const key of ['\u001b[A', '\u001bOP', '\u001b[15~', '\u001b[97;5u', '\u001b[200~hello\u001b[201~', '\u001b', 'c', 'R']) {
      expect(isTerminalReport(key), JSON.stringify(key)).toBe(false)
      expect(composerDraft(key, null, 5), JSON.stringify(key)).toBe(5)
    }
    // An answer followed by a key in the same write is still a key.
    expect(composerDraft('\u001b[?1;2ch', null, 5)).toBe(5)
  })
})
