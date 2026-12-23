/**
 * WATCH's file delta, against a real throwaway repository: modified, staged,
 * untracked, deleted, committed in between, binary, ignored, and a folder
 * that is not a repository at all. And the record reader the turn cursor
 * stands on.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describeDelta, readRecordFrom, takeSnapshot, unifiedDiff } from '../workspace'

let dir: string
const git = (...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const write = (rel: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), text)
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-watch-')))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function repo() {
  git('init', '-q')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 't')
  git('config', 'commit.gpgsign', 'false')
  write('a.ts', 'one\ntwo\nthree\n')
  write('gone.ts', 'bye\n')
  write('.gitignore', 'secret.log\n')
  git('add', '.')
  git('commit', '-q', '-m', 'init')
}

describe('snapshots and the delta', () => {
  it('sees modified, staged, untracked and deleted files, and only what changed since the last snapshot', async () => {
    repo()
    const start = await takeSnapshot(dir, 1)
    expect(start.git).toBe(true)
    expect(start.files).toEqual({})

    write('a.ts', 'one\nTWO\nthree\n')
    write('new.ts', 'fresh\n')
    write('staged.ts', 'in the index\n')
    git('add', 'staged.ts')
    fs.unlinkSync(path.join(dir, 'gone.ts'))
    write('secret.log', 'ignored, never read\n')
    const mid = await takeSnapshot(dir, 2)
    expect(Object.keys(mid.files).sort()).toEqual(['a.ts', 'gone.ts', 'new.ts', 'staged.ts'])
    expect(mid.files['gone.ts']?.note).toBe('deleted')

    const d1 = await describeDelta(start, mid)
    expect(d1).toContain('4 files changed.')
    expect(d1).toContain('-two')
    expect(d1).toContain('+TWO')
    expect(d1).toContain('+fresh')
    expect(d1).toContain('--- a/gone.ts')
    expect(d1).toContain('+++ /dev/null')
    expect(d1).not.toContain('secret')

    // Nothing moved since: the next review is told so.
    const same = await takeSnapshot(dir, 3)
    expect(await describeDelta(mid, same)).toBe('No file changes since the last review.')

    // One more edit: only that one shows.
    write('new.ts', 'fresh\nand more\n')
    const later = await takeSnapshot(dir, 4)
    const d2 = await describeDelta(mid, later)
    expect(d2).toContain('1 file changed.')
    expect(d2).toContain('+and more')
    expect(d2).not.toContain('TWO')

    // WRAP UP compares with the starting snapshot: everything.
    expect(await describeDelta(start, later)).toContain('4 files changed.')
  })

  it('catches a file changed and committed between two snapshots', async () => {
    repo()
    const before = await takeSnapshot(dir, 1)
    write('a.ts', 'one\ntwo\nthree\nfour\n')
    git('commit', '-q', '-am', 'four')
    const after = await takeSnapshot(dir, 2)
    expect(after.files).toEqual({})
    const d = await describeDelta(before, after)
    expect(d).toContain('+four')
  })

  it('names a binary file and does not show it', async () => {
    repo()
    const before = await takeSnapshot(dir, 1)
    write('img.png', Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]))
    const d = await describeDelta(before, await takeSnapshot(dir, 2))
    expect(d).toContain('img.png: binary file changed (not shown)')
  })

  it('a folder that is not a repository gets no diff, and says so', async () => {
    write('notes.txt', 'hello\n')
    const s = await takeSnapshot(dir, 1)
    expect(s.git).toBe(false)
    expect(await describeDelta(s, s)).toMatch(/No diff is available: this folder is not a git repository/)
  })
})

describe('unifiedDiff', () => {
  it('shows the change with a little context, and shrinks long unchanged runs', () => {
    const a = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
    const b = a.replace('line 3', 'LINE 3').replace('line 25', 'LINE 25')
    const d = unifiedDiff('f.ts', a, b)
    expect(d).toContain('-line 3')
    expect(d).toContain('+LINE 3')
    expect(d).toContain('+LINE 25')
    expect(d).toContain(' …')
    expect(d).not.toContain('line 14')
  })
  it('is empty for no change', () => {
    expect(unifiedDiff('f', 'x', 'x')).toBe('')
  })
})

describe('readRecordFrom: the turn cursor\'s reader', () => {
  it('starts at the end, then hands over whole lines only', async () => {
    const f = path.join(dir, 'r.jsonl')
    fs.writeFileSync(f, '{"old":1}\n')
    const a = await readRecordFrom(f, null)
    expect(a.text).toBe('')
    fs.appendFileSync(f, '{"n":1}\n{"n":2')
    const b = await readRecordFrom(f, a.cursor)
    expect(b.text).toBe('{"n":1}\n')
    fs.appendFileSync(f, '}\n')
    const c = await readRecordFrom(f, b.cursor)
    expect(c.text).toBe('{"n":2}\n')
    expect(c.fresh).toBe(false)
  })
  it('reads a different record from its start, flagged fresh', async () => {
    const f = path.join(dir, 'r.jsonl')
    const g = path.join(dir, 's.jsonl')
    fs.writeFileSync(f, 'x\n')
    fs.writeFileSync(g, '{"new":1}\n')
    const a = await readRecordFrom(f, null)
    const b = await readRecordFrom(g, a.cursor)
    expect(b).toMatchObject({ text: '{"new":1}\n', fresh: true })
  })
})
