import { describe, it, expect } from 'vitest'
import type { PaneProc } from '../core'
import {
  OUTLIVE_MS, admit, findNew, groupLeftovers, isWatched, leftoverReason, parsePsStart, refresh, starterWords, trackKey,
  verifiedPids, type ProcStart, type Tracked,
} from '../leftovers'

const T1 = 'Thu Dec 10 11:00:00 2026'
const T2 = 'Thu Dec 10 11:05:00 2026'
const row = (pid: number, ppid: number, comm: string, start = T1, uid = 501): ProcStart => ({ pid, ppid, uid, start, comm })

/** Pane a's agent (200) ran a shell (210) running npx (211) that started a browser (212) with a helper (213); and ffmpeg (220) directly. */
const ROWS: ProcStart[] = [
  row(1, 0, '/sbin/launchd'),
  row(100, 1, '/Applications/harNES.app/Contents/MacOS/harNES'),
  row(200, 100, '/Users/me/.local/bin/claude'),
  row(210, 200, '/bin/zsh'),
  row(211, 210, '/usr/local/bin/node'),
  row(212, 211, '/Users/me/Library/Caches/ms-playwright/chromium_headless_shell-1/chrome-mac/chrome-headless-shell'),
  row(213, 212, '/Users/me/Library/Caches/ms-playwright/chromium_headless_shell-1/chrome-mac/chrome-headless-shell'),
  row(220, 200, '/opt/homebrew/bin/ffmpeg'),
  row(300, 1, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
]
const PANES: PaneProc[] = [{ id: 'a', pid: 200, kind: 'agent' }]
const ARGS = new Map<number, string>([
  [210, "/bin/zsh -c source /Users/me/.claude/shell-snapshots/s.sh && eval 'npx playwright test --project=chromium' < /dev/null"],
  [211, 'node /Users/me/proj/node_modules/.bin/playwright test'],
])
const label = () => 'P8 SPOT'

function track(rows = ROWS, now = 0) {
  const t = new Map<string, Tracked>()
  admit(t, findNew(rows, PANES, t), rows, ARGS, now, label)
  return t
}

describe('the processes watched', () => {
  it('by name, and by arguments where the name alone does not say', () => {
    expect(isWatched('chrome-headless-shell', null)).toBe(true)
    expect(isWatched('ffmpeg', null)).toBe(true)
    expect(isWatched('Google Chrome', '/Applications/Google Chrome.app/... --profile-directory=Default')).toBe(false)
    expect(isWatched('Google Chrome', 'Google Chrome --headless=new --remote-debugging-port=9222')).toBe(true)
    expect(isWatched('node', 'node server.js')).toBe(false)
    expect(isWatched('node', 'node node_modules/.bin/playwright test')).toBe(true)
    expect(isWatched('node', null)).toBe(false)
    expect(isWatched('zsh', null)).toBe(false)
  })

  it('reads ps with start times', () => {
    const rows = parsePsStart([
      '  212   211   501 Thu Dec 10 11:00:00 2026     /x/chrome-headless-shell',
      '    9     1     0 Wed Dec  9 08:01:02 2026     /usr/libexec/Google Chrome Helper (Renderer)',
      'junk',
    ])
    expect(rows).toEqual([
      { pid: 212, ppid: 211, uid: 501, start: 'Thu Dec 10 11:00:00 2026', comm: '/x/chrome-headless-shell' },
      { pid: 9, ppid: 1, uid: 0, start: 'Wed Dec 9 08:01:02 2026', comm: '/usr/libexec/Google Chrome Helper (Renderer)' },
    ])
  })

  it('says what started them: the command the agent ran', () => {
    expect(starterWords(ARGS.get(210)!)).toBe('npx playwright test --project=chromium')
    expect(starterWords("zsh -c eval 'echo '\\''hi'\\'''")).toBe("echo 'hi'")
  })
})

describe('remembering', () => {
  it('remembers the browser, its helper, ffmpeg and the playwright node, with their pane and starter; never your own Chrome', () => {
    const t = track()
    const pids = [...t.values()].map((x) => x.pid).sort()
    expect(pids).toEqual([211, 212, 213, 220])
    const b = t.get(trackKey({ pid: 212, start: T1 }))!
    expect(b).toMatchObject({ paneId: 'a', paneLabel: 'P8 SPOT', starter: { pid: 210, start: T1 }, starterLabel: 'npx playwright test --project=chromium' })
    // ffmpeg started straight from the agent is its own starter.
    expect(t.get(trackKey({ pid: 220, start: T1 }))!.starter).toEqual({ pid: 220, start: T1 })
  })

  it('forgets what stopped, and a reused PID is someone else', () => {
    const t = track()
    const later = ROWS.filter((r) => r.pid !== 213).map((r) => (r.pid === 212 ? { ...r, start: T2 } : r))
    refresh(t, later, 1, () => null)
    expect(t.has(trackKey({ pid: 212, start: T1 }))).toBe(false)
    expect(t.has(trackKey({ pid: 213, start: T1 }))).toBe(false)
    expect(t.has(trackKey({ pid: 220, start: T1 }))).toBe(true)
  })
})

describe('leftovers', () => {
  const open = new Set(['a'])

  it('none while everything is in its place', () => {
    const t = track()
    expect(groupLeftovers(t, ROWS, open, new Set(), new Map(), 0)).toEqual([])
  })

  it('flags them once their pane has closed', () => {
    const t = track()
    // The pane is gone; the browser lives on under launchd.
    const rows = ROWS.filter((r) => ![200, 210, 211, 220].includes(r.pid)).map((r) => (r.pid === 212 ? { ...r, ppid: 1 } : r))
    const g = groupLeftovers(t, rows, new Set(), new Set(), new Map([[212, 300], [213, 40]]), 0)
    expect(g).toHaveLength(1)
    expect(g[0]).toMatchObject({ paneId: 'a', paneLabel: 'P8 SPOT', paneOpen: false, count: 2, fds: 340, reasons: ['pane-closed'] })
    expect(g[0]!.byName).toEqual([{ name: 'chrome-headless-shell', count: 2 }])
    expect(g[0]!.starters).toEqual(['npx playwright test --project=chromium'])
  })

  it('flags one reparented to launchd while its pane is still open', () => {
    const t = track()
    const x = t.get(trackKey({ pid: 212, start: T1 }))!
    expect(leftoverReason(x, { ppid: 1 }, open, 0)).toBe('reparented')
  })

  it('flags one that outlived its starter by more than a few minutes, not before', () => {
    const t = track()
    // The shell that ran npx ended; the node and browser run on under something still alive.
    const rows = ROWS.filter((r) => r.pid !== 210).map((r) => (r.pid === 211 ? { ...r, ppid: 200 } : r))
    refresh(t, rows, 1_000, () => 'P8 SPOT')
    const x = t.get(trackKey({ pid: 212, start: T1 }))!
    expect(x.starterGoneAt).toBe(1_000)
    expect(leftoverReason(x, { ppid: 211 }, open, 1_000 + OUTLIVE_MS - 1)).toBeNull()
    expect(leftoverReason(x, { ppid: 211 }, open, 1_000 + OUTLIVE_MS)).toBe('outlived')
  })

  it('KEEP leaves them out', () => {
    const t = track()
    const rows = ROWS.map((r) => (r.pid === 212 ? { ...r, ppid: 1 } : r))
    const kept = new Set([trackKey({ pid: 212, start: T1 })])
    expect(groupLeftovers(t, rows, open, kept, new Map(), 0)).toEqual([])
  })
})

describe('ending', () => {
  const self = new Set([100, 200])
  it('only PIDs still running with the start time recorded, yours, and not harNES or a pane', () => {
    const targets = [
      { pid: 212, start: T1 }, // still the same
      { pid: 213, start: T1 }, // reused: started again later
      { pid: 214, start: T1 }, // gone
      { pid: 215, start: T1 }, // someone else's
      { pid: 200, start: T1 }, // the pane's agent
      { pid: 1, start: T1 },
    ]
    const rows = [row(212, 1, 'x'), row(213, 1, 'x', T2), row(215, 1, 'x', T1, 0), row(200, 100, 'claude'), row(1, 0, 'launchd')]
    expect(verifiedPids(targets, rows, 501, self)).toEqual([212])
  })
})
