/**
 * The memory record - harNES's own processes and each pane's tree, as macOS
 * counts them.
 *
 * The "out of application memory" window named harNES at almost 9 GB and the
 * log had nothing that could say whose memory it was.
 */
import { describe, it, expect } from 'vitest'
import {
  parseMem,
  parseTop,
  treeMb,
  sampleMemory,
  shouldRecord,
  memoryRecord,
  appProcType,
  RECORD_EVERY_MS,
  RECORD_JUMP_MB,
} from '@core/memory'

/** The shape `top -l 1 -stats pid,ppid,mem` prints: a summary, then rows. */
const TOP = `Processes: 665 total, 2 running, 663 sleeping, 3489 threads
2026/10/11 09:58:01
Load Avg: 1.52, 1.61, 1.66
PhysMem: 31G used (3017M wired, 9154M compressor), 488M unused.

PID    PPID MEM
100    1    200M
101    100  300M+
102    100  60M
103    100  1024K-
200    100  170M
201    200  77M
202    201  6M
300    100  1.5G
900    1    430M
garbage line
`

describe('parseMem', () => {
  it('reads every unit top prints, with or without its trend sign', () => {
    expect(parseMem('173M')).toBe(173)
    expect(parseMem('6M+')).toBe(6)
    expect(parseMem('1024K-')).toBe(1)
    expect(parseMem('2G')).toBe(2048)
    expect(parseMem('1.5G')).toBe(1536)
    expect(parseMem('0B')).toBe(0)
  })

  it('refuses anything else rather than guessing', () => {
    expect(parseMem('')).toBeNull()
    expect(parseMem('MEM')).toBeNull()
    expect(parseMem('12X')).toBeNull()
  })
})

describe('parseTop', () => {
  it('skips the machine summary and keeps only rows that parse', () => {
    const table = parseTop(TOP)
    expect(table.size).toBe(9)
    expect(table.get(101)).toEqual({ ppid: 100, mb: 300 })
    expect(table.get(300)?.mb).toBe(1536)
    expect(parseTop('no header here\n1 0 5M')).toEqual(new Map())
  })
})

describe('treeMb', () => {
  it('adds a process to everything under it', () => {
    const table = parseTop(TOP)
    expect(treeMb(200, table)).toEqual({ mb: 253, procs: 3 })
    expect(treeMb(999, table)).toEqual({ mb: 0, procs: 0 })
  })
})

describe('sampleMemory', () => {
  const table = parseTop(TOP)
  const input = {
    mainPid: 100,
    appProcs: [
      { pid: 100, type: 'Browser' },
      { pid: 101, type: 'Tab' },
      { pid: 102, type: 'GPU' },
      { pid: 103, type: 'Utility' },
    ],
    panes: [
      { id: 'aaaaaaaa-1', slot: 1, pid: 200 },
      { id: 'bbbbbbbb-2', slot: 2, pid: 300 },
      { id: 'cccccccc-3', slot: 3, pid: null },
    ],
  }

  it('splits harNES from its panes, largest pane first', () => {
    const s = sampleMemory(table, input)
    expect(s.app).toEqual({ main: 200, renderer: 300, gpu: 60, other: 1 })
    expect(s.appMb).toBe(561)
    expect(s.panes.map((p) => p.slot)).toEqual([2, 1])
    expect(s.panesMb).toBe(1536 + 253)
    expect(s.idlePanes).toBe(1)
  })

  it('totals everything under main - what macOS charges to the app', () => {
    // A process outside harNES (900) is never counted.
    expect(sampleMemory(table, input).totalMb).toBe(561 + 253 + 1536)
  })

  it('never totals less than its parts when main is missing from the listing', () => {
    const s = sampleMemory(table, { ...input, mainPid: 4242 })
    expect(s.totalMb).toBe(s.appMb + s.panesMb)
  })
})

describe('shouldRecord', () => {
  it('writes the first sample, then every five minutes', () => {
    expect(shouldRecord(null, 100, 0)).toBe(true)
    expect(shouldRecord({ at: 0, totalMb: 100 }, 100, RECORD_EVERY_MS - 1)).toBe(false)
    expect(shouldRecord({ at: 0, totalMb: 100 }, 100, RECORD_EVERY_MS)).toBe(true)
  })

  it('writes a jump at once, in either direction', () => {
    expect(shouldRecord({ at: 0, totalMb: 1000 }, 1000 + RECORD_JUMP_MB, 1)).toBe(true)
    expect(shouldRecord({ at: 0, totalMb: 1000 }, 1000 - RECORD_JUMP_MB, 1)).toBe(true)
    expect(shouldRecord({ at: 0, totalMb: 1000 }, 1000 + RECORD_JUMP_MB - 1, 1)).toBe(false)
  })
})

describe('memoryRecord', () => {
  it('writes each pane as one short string', () => {
    const rec = memoryRecord(
      sampleMemory(parseTop(TOP), {
        mainPid: 100,
        appProcs: [{ pid: 100, type: 'Browser' }],
        panes: [{ id: 'aaaaaaaa-1', slot: 1, pid: 200 }],
      }),
    )
    expect(rec['panes']).toEqual(['P1 aaaaaaaa 253M 3p'])
    expect(rec['running']).toBe(1)
  })
})

describe('appProcType', () => {
  it('folds Electron process types into four', () => {
    expect(appProcType('Browser')).toBe('main')
    expect(appProcType('Tab')).toBe('renderer')
    expect(appProcType('GPU')).toBe('gpu')
    expect(appProcType('Utility')).toBe('other')
  })
})
