/**
 * What the MAC tile and its panel show on the demo board: readings stated,
 * never the machine the pictures were taken on. HARNES_DEMO_MAC picks the
 * state: ok (when unset), busy, over, memory, files, files-over, or counting
 * (the panel before its first list).
 *
 * ONE SET OF NUMBERS for the tile, the panel, the cards and the leftovers, so no
 * picture can contradict itself. The board is calm unless a state is asked for.
 */

import { percent, type FilesLevel, type FilesView } from './files'
import {
  macState, type CpuLevel, type LoadView, type MacPanel, type MemLevel, type ProgRow, type SortBy, type UsageRow,
} from './mac'

const GB = 1024 ** 3

interface DemoWord {
  cpu: CpuLevel
  mem: MemLevel
  files: FilesLevel
}

export function demoWord(want: string | undefined): DemoWord {
  return {
    cpu: want === 'busy' || want === 'over' ? want : 'ok',
    mem: want === 'memory' ? 'warn' : 'ok',
    files: want === 'files' ? 'warn' : want === 'files-over' ? 'over' : 'normal',
  }
}

const prog = (pid: number, name: string, command: string, cpu: number, gb: number, role: ProgRow['role']): ProgRow => ({
  pid, birth: 1, name, command, cpu, mem: gb * GB, role, stoppable: role === 'child',
})
const row = (kind: UsageRow['kind'], name: string, cpu: number, gb: number, procs: number, top: ProgRow[] = [], paneId: string | null = null): UsageRow => ({
  key: kind === 'pane' ? `pane:${paneId}` : kind === 'app' ? `app:${name}` : kind, kind, paneId, name, cpu, trace: cpu === 0, mem: kind === 'untraced' ? null : gb * GB, procs, top,
})

/** Processes and open files of the panes the panel names. */
const PANES = { 'demo-1': { procs: 9, fds: 310 }, 'demo-5': { procs: 31, fds: 640 }, 'demo-8': { procs: 14, fds: 412 } }
const SELF = { procs: 6, fds: 168 }
/** What P1's test run left behind, in the files states alone. */
const LEFT = { browsers: 44, nodes: 2 }

const chrome = (cpu: number, gb: number) => row('app', 'Google Chrome', cpu, gb, 42, [
  prog(38811, 'Google Chrome Helper (Renderer)', '', cpu * 0.5, gb * 0.2, null),
  prog(38790, 'Google Chrome', '', cpu * 0.2, gb * 0.1, null),
  prog(38802, 'Google Chrome Helper (GPU)', '', cpu * 0.15, gb * 0.08, null),
])
const macos = (cpu: number) => row('macos', '', cpu, 4.1, 612, [
  prog(197, 'WindowServer', '', cpu * 0.6, 1.1, null),
  prog(353, 'coreaudiod', '', cpu * 0.1, 0.1, null),
  prog(128, 'fseventsd', '', cpu * 0.1, 0.1, null),
])
const cinder = (cpu: number) => row('pane', '', cpu, 2.4, PANES['demo-8'].procs, [
  prog(41207, 'ffmpeg', 'ffmpeg -i spot3.mov -r 30 out/spot3.mp4', cpu * 0.9, 1.2, 'child'),
  prog(41150, 'node', 'node scripts/render.mjs --all', cpu * 0.07, 0.4, 'child'),
  prog(30442, 'claude', 'claude --model opus', cpu * 0.03, 0.6, 'agent'),
], 'demo-8')
const emberly = (cpu: number) => row('pane', '', cpu, 1.6, PANES['demo-1'].procs, [
  prog(40210, 'claude', 'claude', cpu * 0.6, 0.7, 'agent'),
  prog(40388, 'node', 'node node_modules/.bin/vitest', cpu * 0.4, 0.5, 'child'),
], 'demo-1')
const dotfiles = (cpu: number) => row('pane', '', cpu, 2.9, PANES['demo-5'].procs, [
  prog(39008, 'next-server', 'next-server (v15.5.14)', cpu * 0.8, 1.4, 'child'),
  prog(39044, 'node', 'node watch.mjs', cpu * 0.2, 0.3, 'child'),
], 'demo-5')

const PANELS: Record<CpuLevel, { share: number; rows: UsageRow[]; backingUp: boolean }> = {
  ok: {
    share: 0.18, backingUp: false,
    rows: [chrome(6, 3.8), macos(4), emberly(3), cinder(2), row('self', '', 1, 0.8, SELF.procs), dotfiles(0), row('app', 'Slack', 0, 0.8, 7), row('backup', '', 0, 0.3, 11), row('untraced', '', 2, 0, 0)],
  },
  busy: {
    share: 0.89, backingUp: false,
    rows: [cinder(46), chrome(12, 3.8), macos(8), emberly(6), dotfiles(4), row('self', '', 2, 0.8, SELF.procs), row('app', 'Slack', 1, 0.8, 7), row('backup', '', 0, 0.3, 11), row('untraced', '', 10, 0, 0)],
  },
  over: {
    share: 1, backingUp: true,
    rows: [cinder(38), macos(13), chrome(11, 3.8), row('backup', '', 8, 0.6, 24, [prog(302, 'backupd', '', 6, 0.2, null), prog(410, 'mds_stores', '', 2, 0.3, null)]), emberly(5), dotfiles(4), row('self', '', 2, 0.8, SELF.procs), row('app', 'Slack', 1, 0.8, 7), row('untraced', '', 18, 0, 0)],
  },
}

export function demoMac(want: string | undefined): { view(open: boolean, sort: SortBy, openKey: string | null): LoadView } {
  const w = demoWord(want)
  const p = PANELS[w.cpu]
  const overSince = w.cpu === 'over' ? Date.now() - 23 * 60_000 : null
  return {
    view(open, sort) {
      let rows = p.rows
      if (w.mem !== 'ok') rows = rows.map((r) => (r.name === 'Google Chrome' ? { ...r, mem: 21 * GB } : r))
      // The files states: what P1 left running is P1's here too.
      if (w.files !== 'normal') rows = rows.map((r) => (r.paneId === 'demo-1' ? { ...r, procs: r.procs + LEFT.browsers + LEFT.nodes } : r))
      const last = rows.filter((r) => r.kind === 'untraced')
      const named = rows.filter((r) => r.kind !== 'untraced')
      if (sort === 'mem') named.sort((a, b) => (b.mem ?? 0) - (a.mem ?? 0))
      const panel: MacPanel = {
        share: p.share, backingUp: p.backingUp,
        short: w.cpu === 'over' ? { seen: 41, count: 29, kind: 'pane', paneId: 'demo-1', name: '' } : null,
        rows: [...named, ...last],
      }
      return {
        state: macState(w.cpu, w.mem, w.files),
        cpuLevel: w.cpu, memLevel: w.mem, overSince, cores: 10,
        mem: { used: (w.mem === 'ok' ? 21 : 34) * GB, total: 36 * GB, pressure: w.mem === 'ok' ? 1 : 2 },
        panel: open && want !== 'counting' ? panel : null,
      }
    },
  }
}

/** The open files behind the same states. */
export function demoFiles(want: string | undefined, now: number): FilesView {
  const level = demoWord(want).files
  const calm = level === 'normal'
  const max = 491_520
  const open = level === 'over' ? 388_100 : level === 'warn' ? 262_000 : 9_480
  const rest = 7_600
  const left = LEFT.browsers + LEFT.nodes
  // P1 holds whatever nobody else does; its leftovers hold nearly all of that.
  const p1 = calm ? PANES['demo-1'].fds : open - rest - SELF.fds - PANES['demo-5'].fds - PANES['demo-8'].fds
  const each = Math.floor((p1 * 0.96) / left)
  const fds = PANES['demo-1'].fds + PANES['demo-5'].fds + PANES['demo-8'].fds + SELF.fds
  return {
    open, max, pct: percent(open, max), level, sampledAt: now,
    rise1h: calm ? 210 : Math.round(open * 0.35),
    panes: {
      'demo-8': { ...PANES['demo-8'], climbing: null, top: [{ name: 'node', count: 4 }, { name: 'ffmpeg', count: 1 }, { name: 'claude', count: 1 }] },
      'demo-5': { ...PANES['demo-5'], climbing: null, top: [{ name: 'node', count: 28 }, { name: 'claude', count: 1 }] },
      'demo-1': {
        procs: PANES['demo-1'].procs + (calm ? 0 : left),
        fds: p1,
        climbing: calm ? null : 'high',
        top: [...(calm ? [] : [{ name: 'chrome-headless-shell', count: LEFT.browsers }]), { name: 'node', count: 6 }, { name: 'claude', count: 1 }],
      },
    },
    self: SELF,
    rest: calm ? open - fds : rest,
    scannedAt: now,
    scanMs: 42,
    leftovers: calm
      ? []
      : [{
          paneId: 'demo-1', paneLabel: 'P1 EMBERLY', paneOpen: true, count: left,
          byName: [{ name: 'chrome-headless-shell', count: LEFT.browsers }, { name: 'node', count: LEFT.nodes }],
          oldest: now - 37 * 60_000,
          starters: ['npx playwright test --project=chromium'],
          fds: each * left,
          reasons: ['outlived'],
          list: Array.from({ length: left }, (_, i) => ({
            pid: 51000 + i, name: i < LEFT.browsers ? 'chrome-headless-shell' : 'node', started: now - (37 - (i % 30)) * 60_000, fds: each,
          })),
        }],
  }
}
