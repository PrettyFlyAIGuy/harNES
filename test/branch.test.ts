import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { branchFromHead, branchTags, gitDirFromFile, sharedProjects } from '@core/branch'
import { readBranch } from '../src/main/git'
import { activityMoved, createReader, type ReaderDeps } from '../src/main/reading'
import { buildSessions, layoutPanes } from '../src/main/snapshot'
import type { SessionReading } from '../src/main/watcher'
import type { Pane } from '../src/main/panes'
import { makePane } from './helpers/pane'

describe('reading a HEAD', () => {
  it('names the branch, slashes and all', () => {
    expect(branchFromHead('ref: refs/heads/feat/x\n')).toBe('feat/x')
  })
  it('a detached head is its short hash', () => {
    expect(branchFromHead('0123456789abcdef0123456789abcdef01234567\n')).toBe('0123456')
  })
  it.each([[''], ['garbage'], ['ref: refs/tags/v1']])('%j is nothing', (t) => expect(branchFromHead(t)).toBeNull())
  it('finds where a worktree keeps its git', () => {
    expect(gitDirFromFile('gitdir: /r/.git/worktrees/x\n')).toBe('/r/.git/worktrees/x')
    expect(gitDirFromFile('nonsense')).toBeNull()
  })
})

describe('in a real folder', () => {
  let dir: string
  beforeEach(() => { dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'branch-'))) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))
  const write = (p: string, t: string) => { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), t) }

  it('a repository', async () => {
    write('.git/HEAD', 'ref: refs/heads/main\n')
    expect(await readBranch(dir)).toBe('main')
  })
  it('from a folder inside it', async () => {
    write('.git/HEAD', 'ref: refs/heads/main\n')
    fs.mkdirSync(path.join(dir, 'a/b'), { recursive: true })
    expect(await readBranch(path.join(dir, 'a/b'))).toBe('main')
  })
  it('a worktree, absolute or relative', async () => {
    write('real/.git/worktrees/w/HEAD', 'ref: refs/heads/wt\n')
    write('w1/.git', `gitdir: ${dir}/real/.git/worktrees/w\n`)
    write('w2/.git', 'gitdir: ../real/.git/worktrees/w\n')
    expect(await readBranch(path.join(dir, 'w1'))).toBe('wt')
    expect(await readBranch(path.join(dir, 'w2'))).toBe('wt')
  })
  it('no repository, or a broken one, is nothing', async () => {
    expect(await readBranch(dir)).toBeNull()
    write('x/.git', 'nonsense')
    expect(await readBranch(path.join(dir, 'x'))).toBeNull()
    write('y/.git', 'gitdir: /nowhere')
    expect(await readBranch(path.join(dir, 'y'))).toBeNull()
  })
})

describe('when a branch is worth showing', () => {
  const p = (id: string, project: string, branch: string | null) => ({ id, project, branch })
  it('on one project, on different branches: all of them', () => {
    expect([...branchTags([p('a', 'x', 'main'), p('b', 'x', 'fix')])]).toEqual([['a', 'main'], ['b', 'fix']])
  })
  it('on the same branch it tells nothing apart', () => {
    expect(branchTags([p('a', 'x', 'main'), p('b', 'x', 'main')]).size).toBe(0)
  })
  it('a lone pane on its project shows none', () => {
    expect(branchTags([p('a', 'x', 'main'), p('b', 'y', 'fix')]).size).toBe(0)
  })
  it('a pane with no branch shows nothing, and its partner still does', () => {
    expect([...branchTags([p('a', 'x', 'main'), p('b', 'x', null)])]).toEqual([['a', 'main']])
  })
  it('only panes sharing a project are read', () => {
    expect(sharedProjects([p('a', 'x', null), p('b', 'x', null), p('c', 'y', null)]).map((x) => x.id)).toEqual(['a', 'b'])
  })
})

describe('on the board', () => {
  const sessions = (panes: Pane[]) => buildSessions({ panes, parked: () => false, contestedExempt: new Set(), forcedContextPct: NaN })
  it('a card carries the tag only when it tells panes apart', () => {
    const a = makePane({ id: 'a', cwd: '/w/x', branch: 'main' })
    const b = makePane({ id: 'b', cwd: '/z/x', branch: 'fix' })
    expect(sessions([a, b]).map((s) => s.branch)).toEqual(['main', 'fix'])
    expect(sessions([a]).map((s) => s.branch)).toEqual([null])
  })
  it('a plain terminal is not on the party, so it does not count', () => {
    const a = makePane({ id: 'a', cwd: '/w/x', branch: 'main' })
    const t = makePane({ id: 't', cwd: '/z/x', branch: 'fix', kind: 'shell' })
    expect(sessions([a, t]).map((s) => s.branch)).toEqual([null])
  })
  it('the activity clock is on the card and is saved', () => {
    const a = makePane({ id: 'a', lastActivityAt: 7 })
    expect(sessions([a])[0]!.lastActivityAt).toBe(7)
    expect(layoutPanes([a])[0]!.lastActivityAt).toBe(7)
  })
})

describe('reading branches', () => {
  const reader = (panes: Pane[], readBranch: ReaderDeps['readBranch']) => createReader({
    panes: new Map(panes.map((p) => [p.id, p])), readBranch,
  } as unknown as ReaderDeps)
  it('asks only for panes sharing a project, and says when one moved', async () => {
    const ask = vi.fn(async () => 'main')
    const [a, b, c] = [makePane({ id: 'a', cwd: '/w/x' }), makePane({ id: 'b', cwd: '/z/x' }), makePane({ id: 'c', cwd: '/w/y' })]
    const r = reader([a, b, c], ask)
    expect(await r.refreshBranches()).toBe(true)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(a.branch).toBe('main')
    expect(await r.refreshBranches()).toBe(false)
  })
  it('a demo pane is never read', async () => {
    const ask = vi.fn(async () => 'main')
    await reader([makePane({ id: 'a', cwd: '/w/x', demo: {} as never }), makePane({ id: 'b', cwd: '/z/x', demo: {} as never })], ask).refreshBranches()
    expect(ask).not.toHaveBeenCalled()
  })
})

describe('what counts as activity', () => {
  const r = (over: Partial<SessionReading> = {}) => ({ lastTurnId: 't1', mercs: [], ...over }) as unknown as SessionReading
  const merc = (agentId: string, state: string) => ({ agentId, state }) as never
  it('the first reading never does: that is a resume, replaying', () => {
    expect(activityMoved(null, r())).toBe(false)
  })
  it('the same reading does not', () => expect(activityMoved(r(), r())).toBe(false))
  it('a new turn does', () => expect(activityMoved(r(), r({ lastTurnId: 't2' }))).toBe(true))
  it('a subagent starting or finishing does', () => {
    expect(activityMoved(r(), r({ mercs: [merc('a', 'running')] }))).toBe(true)
    expect(activityMoved(r({ mercs: [merc('a', 'running')] }), r({ mercs: [merc('a', 'done')] }))).toBe(true)
  })
  it('the order subagents are listed in does not', () => {
    expect(activityMoved(r({ mercs: [merc('a', 'x'), merc('b', 'x')] }), r({ mercs: [merc('b', 'x'), merc('a', 'x')] }))).toBe(false)
  })
})
