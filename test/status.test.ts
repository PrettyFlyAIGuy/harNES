import { describe, it, expect } from 'vitest'
import {
  looksWaiting,
  menuOpen,
  looksErrored,
  stripAnsi,
  OutputRhythm,
  triage,
  statusLabel,
  statusShort,
  statusGlyph,
  computeStatus,
  refreshSeen,
  DEFAULT_STATUS_CONFIG,
  BlockedGate,
  WorkHold,
  DEFAULT_BLOCK_DWELL_MS,
  ScreenSettle,
  evidenceTail,
  settleRegion,
} from '@core/status'

const { quietMs, streakMs } = DEFAULT_STATUS_CONFIG

describe('stripAnsi', () => {
  it('removes colour codes that sit between the glyphs', () => {
    expect(stripAnsi('\u001b[38;5;5m\u203a\u001b[0m 1. Yes')).toBe('\u203a 1. Yes')
  })

  it('removes cursor moves and erases', () => {
    expect(stripAnsi('\u001b[2J\u001b[H\u001b[Kclean')).toBe('clean')
  })

  it('removes OSC sequences such as window titles', () => {
    expect(stripAnsi('\u001b]0;title\u0007body')).toBe('body')
  })

  it('leaves plain text untouched', () => {
    expect(stripAnsi('nothing to strip')).toBe('nothing to strip')
    expect(stripAnsi('')).toBe('')
    expect(stripAnsi(null as unknown as string)).toBe('')
  })
})

describe('looksWaiting - the double gate', () => {
  it('fires on a numbered option list AND a decision phrase', () => {
    expect(looksWaiting('Do you want to proceed?\n ❯ 1. Yes\n   2. No')).toBe(true)
  })

  it('does NOT fire on a numbered list alone - that is just output', () => {
    expect(looksWaiting('Results:\n ❯ 1. foo.ts\n   2. bar.ts')).toBe(false)
  })

  it('does NOT fire on a question alone - that is just prose', () => {
    expect(looksWaiting('Do you want me to explain how this works?')).toBe(false)
  })

  it('is case-insensitive on the phrase', () => {
    expect(looksWaiting('WOULD YOU LIKE to continue\n ❯ 1. Yes')).toBe(true)
  })

  it('catches the REAL folder-trust prompt, which uses a different caret', () => {
    // Missed by the first cut: Claude Code renders this one with a chevron, not ❯,
    // and none of the original phrases matched it. Seen live in the running app.
    const real =
      'Quick safety check: Is this a project you created or one you trust?\n' +
      '\u203a 1. Yes, I trust this folder\n  2. No, exit\n' +
      'Enter to confirm \u00b7 Esc to cancel'
    expect(looksWaiting(real)).toBe(true)
  })

  it('sees through ANSI colour codes in RAW pty output', () => {
    // The exact failure seen in the running app: the rendered line reads
    // "> 1. Yes, I trust this folder" but the bytes carry colour codes between
    // every glyph, so a pattern written against the rendered text never matched.
    const raw =
      'Quick safety check: Is this a project you created or one you \u001b[1mtrust\u001b[0m?\r\n' +
      '\u001b[38;5;5m\u203a\u001b[39m \u001b[1m1.\u001b[0m Yes, I trust this folder\r\n' +
      '  \u001b[1m2.\u001b[0m No, exit\r\n\u001b[2mEnter to confirm\u001b[0m'
    expect(looksWaiting(raw)).toBe(true)
  })

  it('sees an error through ANSI codes too', () => {
    expect(looksErrored('\u001b[31mError:\u001b[0m cannot find module')).toBe(true)
  })

  it('treats an explicit keypress prompt as a decision', () => {
    expect(looksWaiting('\u203a 1. Yes\n  2. No\nEnter to confirm')).toBe(true)
  })

  it('still refuses a numbered list with no decision language', () => {
    expect(looksWaiting('\u203a 1. foo.ts\n  2. bar.ts')).toBe(false)
  })

  it('handles empty and missing buffers', () => {
    expect(looksWaiting('')).toBe(false)
    expect(looksWaiting(null)).toBe(false)
    expect(looksWaiting(undefined)).toBe(false)
  })
})

describe('looksErrored', () => {
  it('catches the errors worth interrupting you for', () => {
    expect(looksErrored('bash: foo: command not found')).toBe(true)
    expect(looksErrored('Error: cannot find module')).toBe(true)
    expect(looksErrored('fatal: not a git repository')).toBe(true)
    expect(looksErrored('permission denied')).toBe(true)
  })

  it('does not fire on the word error in ordinary prose', () => {
    expect(looksErrored('I fixed the error handling in that function')).toBe(false)
    expect(looksErrored('')).toBe(false)
    expect(looksErrored(null)).toBe(false)
  })

  // The real screen of a brand-new console whose SessionStart hook could not
  // find node. Claude Code says NON-BLOCKING and carries on; the rail used to
  // greet that session with FAILED and hold it there.
  it('ignores a hook failure Claude Code itself calls non-blocking', () => {
    const banner = [
      'Claude Code v2.1.251',
      '  \u2514 SessionStart:startup hook error',
      '  \u2514 Failed with non-blocking status code: /bin/sh: node: command not found',
    ].join('\n')
    expect(looksErrored(banner)).toBe(false)
  })

  // ...and only that line is forgiven. A real failure printed underneath the
  // banner must still reach you.
  it('still fires on a real error sharing the screen with a benign one', () => {
    const screen = [
      '  \u2514 Failed with non-blocking status code: /bin/sh: node: command not found',
      'bash: cargo: command not found',
    ].join('\n')
    expect(looksErrored(screen)).toBe(true)
  })
})

describe('OutputRhythm', () => {
  it('is not working before anything has been printed', () => {
    expect(new OutputRhythm().isWorking(1000)).toBe(false)
  })

  it('needs a sustained streak before it calls it work', () => {
    const r = new OutputRhythm()
    r.onOutput(0)
    expect(r.isWorking(streakMs - 1)).toBe(false) // a blip is not work
    r.onOutput(streakMs)
    expect(r.isWorking(streakMs)).toBe(true)
  })

  it('goes quiet once output stops for a full turn of silence', () => {
    const r = new OutputRhythm()
    r.onOutput(0)
    r.onOutput(streakMs)
    expect(r.isWorking(streakMs)).toBe(true)
    expect(r.isWorking(streakMs + quietMs)).toBe(false)
    expect(r.isQuiet(streakMs + quietMs)).toBe(true)
  })

  it('IGNORES echo of your own typing, or an idle pane would look busy', () => {
    const r = new OutputRhythm()
    for (let t = 0; t <= streakMs * 2; t += 50) r.onOutput(t, true)
    expect(r.isWorking(streakMs * 2)).toBe(false)
    expect(r.isQuiet(streakMs * 2)).toBe(true)
  })

  it('starts a NEW streak after silence, so a later blip is not credited', () => {
    const r = new OutputRhythm()
    r.onOutput(0)
    r.onOutput(streakMs) // first streak qualifies
    const afterGap = streakMs + quietMs + 1
    r.onOutput(afterGap) // fresh burst, streak clock restarts
    expect(r.isWorking(afterGap)).toBe(false)
    expect(r.isWorking(afterGap + streakMs)).toBe(false) // no further output
    r.onOutput(afterGap + streakMs)
    expect(r.isWorking(afterGap + streakMs)).toBe(true)
  })

  it('tracks a spinner repainting several times a second as continuous work', () => {
    const r = new OutputRhythm()
    for (let t = 0; t <= 5000; t += 200) r.onOutput(t)
    expect(r.isWorking(5000)).toBe(true)
    expect(r.isQuiet(5000)).toBe(false)
  })

  it('resets cleanly', () => {
    const r = new OutputRhythm()
    r.onOutput(0)
    r.onOutput(streakMs)
    r.reset()
    expect(r.isWorking(streakMs)).toBe(false)
    expect(r.lastOutput).toBeNull()
  })
})

describe('triage - priority order', () => {
  const base = { waiting: false, errored: false, working: false, stateSince: null, seenAt: null }

  it('a question outranks everything', () => {
    expect(triage({ ...base, waiting: true, errored: true, working: true })).toEqual({
      status: 'needs-you',
      needsReason: 'asked',
    })
  })

  it('an error outranks work in flight', () => {
    expect(triage({ ...base, errored: true, working: true }).needsReason).toBe('failed')
  })

  it('work in flight beats resting states', () => {
    expect(triage({ ...base, working: true, stateSince: 100, seenAt: 0 })).toEqual({
      status: 'working',
      needsReason: null,
    })
  })

  it('a pane that finished while you looked away needs you (DONE)', () => {
    expect(triage({ ...base, stateSince: 500, seenAt: 100 })).toEqual({
      status: 'needs-you',
      needsReason: 'done',
    })
  })

  it('a pane you have already seen finish is merely idle', () => {
    expect(triage({ ...base, stateSince: 100, seenAt: 500 })).toEqual({
      status: 'idle',
      needsReason: null,
    })
  })

  it('is idle, not needs-you, when nothing has ever happened', () => {
    // Guards the cold-start false positive the transient stamps exist to prevent.
    expect(triage(base)).toEqual({ status: 'idle', needsReason: null })
  })

  it('treats a never-seen pane that finished as needing you', () => {
    expect(triage({ ...base, stateSince: 10, seenAt: null }).needsReason).toBe('done')
  })

  it('does NOT alert for a pane you have been watching since before it settled', () => {
    // The cold-start false positive seen in the real app: a freshly summoned pane
    // repaints while booting, that repaint reads as work, and its ending looked like
    // a completed turn. Stamping seenAt at birth is what makes this idle.
    const born = 1000
    expect(triage({ ...base, stateSince: born + 500, seenAt: born + 900 })).toEqual({
      status: 'idle',
      needsReason: null,
    })
  })
})

describe('refreshSeen', () => {
  it('keeps the stage pane current - you are looking at it', () => {
    expect(refreshSeen(true, 5000, 1000)).toBe(5000)
  })

  it('counts a PINNED pane as seen too - it is on screen', () => {
    // Alerting about a pane the user is looking at is the false positive this
    // guards; keying on `active` alone let pinned panes shout for attention.
    expect(refreshSeen(true, 5000, 1000)).toBe(5000)
    const seen = refreshSeen(true, 9000, 1000)
    expect(triage({ waiting: false, errored: false, working: false, stateSince: 8000, seenAt: seen })).toEqual({
      status: 'idle',
      needsReason: null,
    })
  })

  it('leaves a backgrounded pane alone, so its completion still alerts', () => {
    expect(refreshSeen(false, 5000, 1000)).toBe(1000)
  })

  it('stamps a never-seen pane the moment it reaches the stage', () => {
    expect(refreshSeen(true, 5000, null)).toBe(5000)
    expect(refreshSeen(false, 5000, null)).toBeNull()
  })

  it('keeps a booting stage pane out of needs-you, end to end', () => {
    // The real-app regression: summon at t=0, boot repaint until t=4000, settle.
    let seenAt: number | null = 0
    for (let t = 0; t <= 4000; t += 1000) seenAt = refreshSeen(true, t, seenAt)
    const stateSince = 4000
    expect(triage({ waiting: false, errored: false, working: false, stateSince, seenAt })).toEqual({
      status: 'idle',
      needsReason: null,
    })
  })
})

describe('status presentation - triple encoding', () => {
  it('gives every status distinct text', () => {
    expect(statusLabel('working', null)).toBe('WORKING')
    // ONE WORD. Colour and glyph already say "needs you"; the label says which.
    expect(statusLabel('idle', null)).toBe('IDLE')
    expect(statusLabel('needs-you', 'asked')).toBe('HELP')
    expect(statusLabel('needs-you', 'failed')).toBe('FAILED')
    expect(statusLabel('needs-you', 'done')).toBe('DONE')
  })

  it('gives every status a distinct glyph so colour is never alone', () => {
    const glyphs = (['working', 'idle', 'needs-you'] as const).map(statusGlyph)
    expect(new Set(glyphs).size).toBe(3)
  })

  it('a needs-you with no known reason says HELP, on the card and the stage: NEEDS YOU is retired', () => {
    expect(statusLabel('needs-you', null)).toBe('HELP')
    expect(statusShort('needs-you', null)).toBe('HELP')
  })
})

describe('computeStatus', () => {
  it('does not read a prompt as a question while output is still pouring out', () => {
    const r = new OutputRhythm()
    for (let t = 0; t <= 2000; t += 100) r.onOutput(t)
    const s = computeStatus({
      rhythm: r,
      buffer: 'Do you want to proceed?\n ❯ 1. Yes',
      now: 2000,
      stateSince: null,
      seenAt: null,
    })
    expect(s.status).toBe('working')
  })

  it('surfaces the question once the pane settles', () => {
    const r = new OutputRhythm()
    r.onOutput(0)
    r.onOutput(streakMs)
    const s = computeStatus({
      rhythm: r,
      buffer: 'Do you want to proceed?\n ❯ 1. Yes',
      now: streakMs + quietMs,
      stateSince: streakMs,
      seenAt: 0,
    })
    expect(s).toMatchObject({ status: 'needs-you', needsReason: 'asked' })
  })

  it('reports a plain finished turn as done-unseen', () => {
    const r = new OutputRhythm()
    r.onOutput(0)
    r.onOutput(streakMs)
    const s = computeStatus({
      rhythm: r,
      buffer: 'All 42 tests passed.',
      now: streakMs + quietMs,
      stateSince: streakMs,
      seenAt: 0,
    })
    expect(s).toMatchObject({ status: 'needs-you', needsReason: 'done' })
  })

  it('goes straight from WORKING to DONE on the tick the turn ends - no IDLE flash', () => {
    const r = new OutputRhythm()
    for (let t = 0; t <= 2000; t += 100) r.onOutput(t)
    const common = { rhythm: r, buffer: 'All 42 tests passed.', seenAt: 0 }
    const during = computeStatus({ ...common, now: 2500, stateSince: null })
    expect(during.status).toBe('working')
    // The first tick with no work: the stamp moves here, and triage reads it here.
    const after = computeStatus({ ...common, now: 2000 + quietMs, stateSince: during.stateSince, wasWorking: true })
    expect(after).toEqual({ status: 'needs-you', needsReason: 'done', stateSince: 2000 + quietMs })
  })

  it('a pane you watched finish is idle, not done, on that same tick', () => {
    const r = new OutputRhythm()
    for (let t = 0; t <= 2000; t += 100) r.onOutput(t)
    const now = 2000 + quietMs
    const s = computeStatus({ rhythm: r, buffer: 'ok', now, stateSince: null, seenAt: now, wasWorking: true })
    expect(s.status).toBe('idle')
  })

  // The hold counts from the last tick that SAW work, so these tick the way the
  // app does - several times a second - rather than jumping between instants.
  const ticker = (r: OutputRhythm, hold: WorkHold) => {
    let shown = false
    let since: number | null = null
    let last = 0
    return (until: number) => {
      let s = computeStatus({ rhythm: r, hold, buffer: 'thinking', now: last, stateSince: since, seenAt: 0, wasWorking: shown })
      for (let t = last; t <= until; t += 250) {
        s = computeStatus({ rhythm: r, hold, buffer: 'thinking', now: t, stateSince: since, seenAt: 0, wasWorking: shown })
        shown = s.status === 'working'
        since = s.stateSince
      }
      last = until
      return s
    }
  }

  it('holds WORKING through a short silence inside a turn', () => {
    const r = new OutputRhythm()
    const tick = ticker(r, new WorkHold(3000))
    for (let t = 0; t <= 2000; t += 100) r.onOutput(t)
    expect(tick(2000).status).toBe('working')
    // Quiet for a full turn window, which used to end the turn...
    expect(tick(2000 + quietMs + 500).status).toBe('working')
    // ...and output resumes before the hold runs out: it never read IDLE.
    for (let t = 6000; t <= 7000; t += 100) r.onOutput(t)
    expect(tick(7000).status).toBe('working')
  })

  it('lets WORKING go once the hold has run out, straight to DONE', () => {
    const r = new OutputRhythm()
    const tick = ticker(r, new WorkHold(3000))
    for (let t = 0; t <= 2000; t += 100) r.onOutput(t)
    const end = 2000 + quietMs
    expect(tick(end + 2500).status).toBe('working')
    expect(tick(end + 3250)).toMatchObject({ status: 'needs-you', needsReason: 'done' })
  })

  it('never holds back a question - it outranks work', () => {
    const r = new OutputRhythm()
    const hold = new WorkHold(60_000)
    for (let t = 0; t <= 2000; t += 100) r.onOutput(t)
    computeStatus({ rhythm: r, hold, buffer: 'x', now: 2000, stateSince: null, seenAt: 0 })
    const s = computeStatus({
      rhythm: r,
      hold,
      buffer: 'Do you want to proceed?\n ❯ 1. Yes',
      now: 2000 + quietMs,
      stateSince: null,
      seenAt: 0,
    })
    expect(s.status).toBe('needs-you')
    expect(s.needsReason).toBe('asked')
  })
})

/**
 * The dwell gate: looking blocked is not being blocked.
 *
 * This exists because Claude Code prints things that look like questions and
 * then answers them itself. Without the gate every one of those flickered the
 * rail to HELP and back — and an alert that retracts itself teaches you to
 * ignore alerts, so the one that mattered goes unread too.
 */
describe('BlockedGate', () => {
  it('does not claim a block the instant a prompt appears', () => {
    const g = new BlockedGate(5000)
    expect(g.observe(true, true, 1000)).toBe(false)
    expect(g.observe(true, true, 3000)).toBe(false)
    expect(g.observe(true, true, 5999)).toBe(false)
  })

  it('claims it once the pane has sat there, silent, for the dwell', () => {
    const g = new BlockedGate(5000)
    g.observe(true, true, 1000)
    expect(g.observe(true, true, 6000)).toBe(true)
  })

  it('OUTPUT IS THE DISPROOF - resuming resets the claim to zero', () => {
    // The exact case: Claude asks itself something, then answers it. The screen
    // looked like a prompt the whole time; the output proves it was never blocked.
    const g = new BlockedGate(5000)
    g.observe(true, true, 1000)
    g.observe(true, true, 4000)
    expect(g.observe(true, false, 4500)).toBe(false)  // output arrived: disproved
    // The clock restarts from the next SILENT look, not from when output stopped,
    // so the full dwell has to elapse again from 8000 - not 5000 from 4500.
    expect(g.observe(true, true, 8000)).toBe(false)
    expect(g.observe(true, true, 12_999)).toBe(false)
    expect(g.observe(true, true, 13_000)).toBe(true)
  })

  it('resets when the screen stops looking like a prompt', () => {
    const g = new BlockedGate(5000)
    g.observe(true, true, 1000)
    expect(g.observe(false, true, 2000)).toBe(false)
    expect(g.pendingSince).toBeNull()
    expect(g.observe(true, true, 3000)).toBe(false)
  })

  it('stays blocked once earned, for as long as the prompt stands', () => {
    const g = new BlockedGate(5000)
    g.observe(true, true, 0)
    expect(g.observe(true, true, 5000)).toBe(true)
    expect(g.observe(true, true, 60_000)).toBe(true)
  })

  it('a blip too short to be work does not retract a confirmed block', () => {
    // The real case: a pane sat on a question got a stray line of output about
    // once an hour. It dropped ASKED to DONE and re-notified eight seconds later.
    const g = new BlockedGate(5000)
    g.observe(true, true, 0)
    expect(g.observe(true, true, 5000)).toBe(true)
    expect(g.observe(true, false, 3_600_000)).toBe(true)
    expect(g.observe(true, true, 3_600_100)).toBe(true)
  })

  it('a confirmed block still ends when the prompt goes away', () => {
    const g = new BlockedGate(5000)
    g.observe(true, true, 0)
    g.observe(true, true, 5000)
    expect(g.observe(false, true, 6000)).toBe(false)
    // ...and has to be earned from zero again.
    expect(g.observe(true, true, 7000)).toBe(false)
  })

  it('reports what it is waiting on, for diagnosis', () => {
    const g = new BlockedGate(5000)
    expect(g.pendingSince).toBeNull()
    g.observe(true, true, 1234)
    expect(g.pendingSince).toBe(1234)
    g.reset()
    expect(g.pendingSince).toBeNull()
  })

  it('is longer than the turn-is-over window, because it is a bigger claim', () => {
    expect(DEFAULT_BLOCK_DWELL_MS).toBeGreaterThan(DEFAULT_STATUS_CONFIG.quietMs)
  })
})

describe('looksWaiting - the unnumbered option list', () => {
  /**
   * Captured verbatim from a live pane sitting on Claude Code's folder-trust
   * prompt. This exact screen was reported as IDLE by the shipping app: the
   * decision phrases matched, but the option marker demanded a number the prompt
   * does not have, so the double gate never closed.
   */
  const TRUST_PROMPT = [
    'Accessing workspace:',
    '',
    '/Users/me/projects/app',
    '',
    'Quick safety check: Is this a project you created or one you trust?',
    '',
    'Security guide',
    '',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    '',
    ' Enter to confirm · Esc to cancel',
  ].join('\n')

  it('catches the real trust prompt, which has no numbered options', () => {
    expect(looksWaiting(TRUST_PROMPT)).toBe(true)
  })

  it('still catches the numbered form', () => {
    expect(looksWaiting('Do you want to proceed?\n> 1. Yes\n  2. No')).toBe(true)
  })

  it('still refuses a question with no options - prose is not a prompt', () => {
    expect(looksWaiting('I wonder, do you want me to continue? I will assume yes.')).toBe(false)
  })

  it('still refuses options with no question - output is not a prompt', () => {
    expect(looksWaiting('❯ src/index.ts\n  src/app.ts')).toBe(false)
  })

  it('does not fire on a bare angle bracket, which is prose and shell alike', () => {
    // `>` without a number stays inert: it is a quote marker, a shell prompt and
    // an arrow, and treating it as an option would alert on ordinary output.
    expect(looksWaiting('Do you want to continue?\n> just a quoted line')).toBe(false)
  })
})

describe('ScreenSettle - bytes are not work', () => {
  const CODEX_PROMPT = [
    'Welcome to Codex, OpenAI’s command-line coding agent',
    '> You are in /Users/you/projects/harNES',
    'Do you trust the contents of this directory?',
    '› 1. Yes, continue',
    '  2. No, quit',
  ].join('\n')
  /** The animated splash - different every frame, ABOVE the question. */
  const frame = (n: number) => `${'~'.repeat(n)}░▒▓\n${CODEX_PROMPT}`

  it('reports a pane WORKING while the evidence region is still moving', () => {
    const rhythm = new OutputRhythm()
    const settle = new ScreenSettle()
    let t = 0
    for (let i = 0; i < 10; i++) {
      t += 200
      rhythm.onOutput(t)
      settle.observe(`line ${i}\nstill going`, t)
    }
    const out = computeStatus({ rhythm, settle, buffer: 'line 9\nstill going',
      now: t, stateSince: null, seenAt: t, gate: new BlockedGate() })
    expect(out.status).toBe('working')
  })

  it('sees through an animation that never touches the question', () => {
    // The reported failure, as a test. Output NEVER stops - the splash repaints
    // every frame - but the prompt at the bottom has not moved, so the pane is
    // waiting and the old byte-only rule could not tell.
    const rhythm = new OutputRhythm()
    const settle = new ScreenSettle()
    const gate = new BlockedGate()
    let t = 0
    let out = computeStatus({ rhythm, settle, buffer: null, now: t, stateSince: null, seenAt: 0, gate })
    for (let i = 0; i < 60; i++) {
      t += 200
      rhythm.onOutput(t)              // bytes keep arriving, forever
      settle.observe(frame(i), t)     // ...but only above the question
      // Polled every tick, as main polls it - the dwell gate accumulates.
      out = computeStatus({ rhythm, settle, buffer: frame(i), now: t, stateSince: null, seenAt: 0, gate })
    }
    expect(rhythm.isWorking(t)).toBe(true)          // the stream says busy
    expect(settle.settledFor(t, 3_000)).toBe(true)  // the evidence says otherwise
    expect(out.status).toBe('needs-you')
    expect(out.needsReason).toBe('asked')
  })

  it('does not fire until the evidence has held still long enough', () => {
    const rhythm = new OutputRhythm()
    const settle = new ScreenSettle()
    let t = 0
    for (let i = 0; i < 3; i++) { t += 200; rhythm.onOutput(t); settle.observe(frame(i), t) }
    const out = computeStatus({ rhythm, settle, buffer: frame(3),
      now: t, stateSince: null, seenAt: 0, gate: new BlockedGate() })
    expect(out.status).not.toBe('needs-you')
  })

  it('keeps the old behaviour when no tracker is supplied', () => {
    // Every existing caller and every existing test goes down this path.
    const rhythm = new OutputRhythm()
    let t = 0
    for (let i = 0; i < 10; i++) { t += 200; rhythm.onOutput(t) }
    expect(computeStatus({ rhythm, buffer: frame(1), now: t, stateSince: null, seenAt: t })
      .status).toBe('working')
  })
})

describe('settleRegion - the chrome under the prompt is not evidence', () => {
  const RULE = '─'.repeat(84)
  /** A Claude Code screen: output, the framed prompt, then the hint row and the status line. */
  const screen = (above: string[], hint: string) => [
    ...above, '', RULE, '❯ ', RULE,
    `  ⏵⏵ auto mode on (shift+tab to cycle) · ${hint}`,
    'fennel | ⎇ main | Fable 5.1 | @player | Ctx: 9% | Usage: ~',
  ].join('\n')

  it('is what sits above the input box', () => {
    expect(settleRegion(screen(['⏺ Keep the Pixel 8a.'], '← for agents'))).toBe('⏺ Keep the Pixel 8a.')
  })

  it('does not move when the hint under the prompt rotates', () => {
    // The reported flicker, as a test: a pane nobody had typed into for days
    // read WORKING whenever the owner looked at it, because the hint row and the
    // status line repaint in a few chunks a second apart. None of that is work.
    const a = settleRegion(screen(['⏺ Keep the Pixel 8a.'], '← for agents'))
    const b = settleRegion(screen(['⏺ Keep the Pixel 8a.'], 'Image in clipboard · ctrl+v to paste'))
    const c = settleRegion(screen(['⏺ Keep the Pixel 8a.'], '◐ medium · /effort'))
    expect(a).toBe(b)
    expect(b).toBe(c)
  })

  it('still moves when the agent is working above the box', () => {
    const a = settleRegion(screen(['✻ Cogitating… (3s · esc to interrupt)'], '← for agents'))
    const b = settleRegion(screen(['✻ Cogitating… (4s · esc to interrupt)'], '← for agents'))
    expect(a).not.toBe(b)
  })

  it('keeps the whole prompt when the box is taller than a few lines', () => {
    const tall = ['done.', RULE, '❯ a long prompt', 'line 2', 'line 3', 'line 4', 'line 5', 'line 6', 'line 7', RULE, '  ⏵⏵ auto mode on'].join('\n')
    expect(settleRegion(tall)).toContain('❯ a long prompt')
    expect(settleRegion(tall)).not.toContain('auto mode')
  })

  it('is the plain tail when there is no input box on screen', () => {
    const codex = ['~~~░▒▓', '› 1. Yes, continue', '  2. No, quit'].join('\n')
    expect(settleRegion(codex)).toBe(evidenceTail(codex))
    expect(settleRegion('just a shell $ ')).toBe(evidenceTail('just a shell $ '))
    expect(settleRegion(null)).toBe('')
  })

  it('a hint repainting for a second does not make an idle pane WORKING', () => {
    const rhythm = new OutputRhythm()
    const settle = new ScreenSettle()
    const gate = new BlockedGate()
    const idle = screen(['⏺ Keep the Pixel 8a.'], '← for agents')
    settle.observe(idle, 0)
    let out = computeStatus({ rhythm, settle, buffer: idle, now: 0, stateSince: null, seenAt: 0, gate })
    // Focus comes back; Claude Code clears the hint row, polls the clipboard and
    // writes the new hint: 44 bytes, 44 bytes, 12 bytes, then 93 bytes 1.2s later.
    const hinted = screen(['⏺ Keep the Pixel 8a.'], 'Image in clipboard · ctrl+v to paste')
    for (const [t, buf] of [[5_000, idle], [5_040, idle], [5_160, idle], [6_200, hinted]] as const) {
      rhythm.onOutput(t)
      settle.observe(buf, t)
      out = computeStatus({ rhythm, settle, buffer: buf, now: t, stateSince: out.stateSince, seenAt: t, gate })
      expect(out.status).not.toBe('working')
    }
    expect(rhythm.isWorking(6_200)).toBe(true) // the stream alone would have said so
  })
})

describe('evidenceTail', () => {
  it('keeps the marked options in view however much blank padding precedes them', () => {
    const padded = 'QUESTION?\n' + '\n'.repeat(40) + '❯ Yes'
    expect(evidenceTail(padded)).toBe('❯ Yes')
  })

  it('falls back to the last lines when nothing is marked', () => {
    const plain = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n')
    expect(evidenceTail(plain)).toContain('line 39')
    expect(evidenceTail(plain)).not.toContain('line 5')
  })

  it('changes when the bottom changes and not when the top does', () => {
    const a = evidenceTail('banner A\n' + 'x\n'.repeat(20) + 'PROMPT')
    const b = evidenceTail('banner B\n' + 'x\n'.repeat(20) + 'PROMPT')
    const c = evidenceTail('banner A\n' + 'x\n'.repeat(20) + 'DIFFERENT')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })

  it('anchors on the marker, so distance to the animation does not matter', () => {
    // A fixed tail could only exclude a banner that happened to sit far enough
    // up. Anchoring excludes it at ANY distance, which is the difference between
    // a rule that works and one that works on the agent you tested.
    const near = (b: string) => `${b}\n❯ 1. Yes\n  2. No`
    const far = (b: string) => `${b}\n${'pad\n'.repeat(30)}❯ 1. Yes\n  2. No`
    expect(evidenceTail(near('frame 1'))).toBe(evidenceTail(near('frame 2')))
    expect(evidenceTail(far('frame 1'))).toBe(evidenceTail(far('frame 2')))
  })
})

/**
 * A MENU IS OPEN: the screen is a list waiting for a keypress, not a composer.
 *
 * Summons types a relayed message and presses Enter. Into a composer that is a
 * message; into a menu it is an ANSWER, chosen by whatever the menu defaults
 * to. Four menus seen on one afternoon, each with the relay's Enter picking:
 * trust this folder (Codex), `npm install -g @openai/codex` (Codex's update
 * menu), "No, exit" (Claude's folder trust) and a new renderer (Claude). The
 * screens below are those, copied off the panes.
 */
describe('menuOpen', () => {
  const codexUpdate = [
    '  ✨  Update available! 0.149.1 -> 0.157.0',
    '  Release notes: https://github.com/openai/codex/releases/latest',
    '› 1. Update now (runs `npm install -g @openai/codex`)',
    '  2. Skip',
    '  3. Skip until next version',
    '  Press enter to continue ',
  ].join('\n')
  const codexTrust = [
    '> You are in /Users/you/work/lab',
    '  Do you trust the contents of this directory? Working with untrusted contents comes with',
    '› 1. Yes, continue',
    '  2. No, quit',
    '  Press enter to continue ',
  ].join('\n')
  const claudeTrust = [
    " Claude Code'll be able to read, edit, and execute files here.",
    ' Security guide',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    ' Enter to confirm · Esc to cancel',
  ].join('\n')
  const claudeRenderer = [
    '  Try the new fullscreen renderer?',
    '  · Flicker-free output — fixes the flashing you see during long responses',
    '  ❯ 1. Yes, try it',
    '    2. Not now',
    '  Enter to confirm · Esc to cancel',
  ].join('\n')

  it('sees every menu the relay walked into', () => {
    for (const screen of [codexUpdate, codexTrust, claudeTrust, claudeRenderer]) expect(menuOpen(screen)).toBe(true)
  })

  it('sees one through the colour codes a raw screen carries', () => {
    expect(menuOpen(`\u001b[1m›\u001b[0m 1. Yes, continue\n  2. No, quit\n  \u001b[2mPress enter to continue\u001b[0m`)).toBe(true)
  })

  it('does not see one in an idle composer, even after a question', () => {
    // The C4 shape: Codex asked something, then sits at its composer. That is a
    // pane waiting for a message - exactly what the relay should deliver.
    const codexIdle = [
      '• I can also add tests for the edge cases. Would you like me to do that?',
      '› Ask Codex to do anything',
      '  gpt-5.6-sol default · ~/work/lab',
    ].join('\n')
    const claudeIdle = [
      '⏺ Done. Do you want me to run the full suite?',
      '──────────────────────────────',
      '❯ ',
      '──────────────────────────────',
      '  ⏵⏵ auto mode on (shift+tab to cycle)',
    ].join('\n')
    expect(menuOpen(codexIdle)).toBe(false)
    expect(menuOpen(claudeIdle)).toBe(false)
  })

  it('ignores a menu that has scrolled up out of the way', () => {
    const old = [claudeRenderer, ...Array.from({ length: 12 }, (_, i) => `line ${i}`), '› Ask Codex to do anything'].join('\n')
    expect(menuOpen(old)).toBe(false)
  })

  it('says nothing about an empty or missing screen', () => {
    expect(menuOpen('')).toBe(false)
    expect(menuOpen(null)).toBe(false)
  })
})

describe('looksWaiting and Codex', () => {
  it('reads Codex\'s "Press enter to continue" menus as waiting on you', () => {
    // The update menu read IDLE: its only decision phrase was this one.
    expect(looksWaiting('› 1. Update now\n  2. Skip\n  Press enter to continue')).toBe(true)
  })
})
