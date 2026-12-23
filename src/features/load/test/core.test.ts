import { describe, expect, it } from 'vitest'
import { ownerOf, parsePs, selfPids, shortCommand, treeOf, type PaneProc } from '../core'

describe('whose process it is', () => {
  it('reads ps rows, names with spaces kept', () => {
    expect(parsePs(['  12   1 501  33.5 Fri Dec 11 10:52:06 2026     /Applications/Google Chrome.app/Contents/MacOS/Google Chrome', 'junk', ''])).toEqual([
      { pid: 12, ppid: 1, uid: 501, cpu: 33.5, birth: Date.UTC(2026, 11, 11, 10, 52, 6), comm: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
    ])
  })
  it('orders a tree leaves first', () => {
    const rows = [{ pid: 1, ppid: 0 }, { pid: 2, ppid: 1 }, { pid: 3, ppid: 2 }, { pid: 4, ppid: 1 }, { pid: 9, ppid: 0 }]
    expect(treeOf(1, rows)).toEqual([3, 2, 4, 1])
  })
  it('shortens a command line to the program name and its first arguments', () => {
    expect(shortCommand('/usr/local/bin/node /Users/me/very/long/path/to/some/script/index.js --watch')).toBe('node index.js --watch')
    expect(shortCommand('x '.repeat(60)).length).toBe(48)
  })
  it('walks up to the pane, and tells its agent from what it started', () => {
    const rows = new Map([[200, { ppid: 100, comm: 'claude' }], [201, { ppid: 200, comm: 'cargo' }], [900, { ppid: 1, comm: 'x' }]])
    const panes: PaneProc[] = [{ id: 'a', pid: 200, kind: 'agent' }]
    expect(ownerOf(200, rows, panes)).toEqual({ paneId: 'a', role: 'agent' })
    expect(ownerOf(201, rows, panes)).toEqual({ paneId: 'a', role: 'child' })
    expect(ownerOf(900, rows, panes)).toBeNull()
  })
  it('counts what harNES runs inside as its own', () => {
    expect([...selfPids(5, new Map([[5, { ppid: 4 }], [4, { ppid: 1 }]]))]).toEqual([5, 4])
  })
})
