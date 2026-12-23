/**
 * The naming rules for isolated working copies. No repository, no git: the
 * point of keeping these pure is that "which name is free" can be tested
 * against a fake without anything being created on disk.
 */

import { describe, it, expect } from 'vitest'
import {
  BRANCH_NAMESPACE,
  MAX_WORKTREES,
  isWorktreePath,
  pickWorktree,
  repoNameOf,
  worktreeFor,
} from '@core/worktree'

const REPO = '/Users/you/projects/emberly'

describe('worktreeFor', () => {
  it('puts the copy beside the repository, named after it', () => {
    expect(worktreeFor(REPO, 1)).toEqual({
      path: '/Users/you/projects/emberly-wt1',
      branch: 'harnes/wt1',
    })
    expect(worktreeFor(REPO, 12).path).toBe('/Users/you/projects/emberly-wt12')
  })

  it('namespaces the branch, so it is obvious who made it', () => {
    expect(worktreeFor(REPO, 3).branch.startsWith(`${BRANCH_NAMESPACE}/`)).toBe(true)
  })

  it('survives a trailing slash and a repository at the root', () => {
    expect(worktreeFor('/Users/you/projects/emberly/', 1).path).toBe('/Users/you/projects/emberly-wt1')
    expect(worktreeFor('/emberly', 1).path).toBe('/emberly-wt1')
  })
})

describe('pickWorktree', () => {
  it('takes the first free name', () => {
    expect(pickWorktree(REPO, () => false)?.path).toBe('/Users/you/projects/emberly-wt1')
  })

  it('skips a name whose folder OR whose branch is already taken', () => {
    // A folder left behind by a copy whose branch was deleted still blocks the
    // name, and so does a branch whose folder was removed.
    const folderTaken = new Set(['/Users/you/projects/emberly-wt1'])
    const branchTaken = new Set(['harnes/wt2'])
    const got = pickWorktree(REPO, (w) => folderTaken.has(w.path) || branchTaken.has(w.branch))
    expect(got?.path).toBe('/Users/you/projects/emberly-wt3')
  })

  it('gives up rather than looping when every name is taken', () => {
    expect(pickWorktree(REPO, () => true)).toBeNull()
    // The ceiling is the ceiling: the last name is tried, the one past it is not.
    const tried: number[] = []
    pickWorktree(REPO, (w) => { tried.push(Number(w.branch.split('wt')[1])); return true })
    expect(tried[tried.length - 1]).toBe(MAX_WORKTREES)
  })
})

describe('recognising a copy', () => {
  it('knows one of its own by name', () => {
    expect(isWorktreePath('/Users/you/projects/emberly-wt1')).toBe(true)
    expect(isWorktreePath('/Users/you/projects/emberly-wt24')).toBe(true)
    expect(isWorktreePath('/Users/you/projects/emberly')).toBe(false)
    // Not everything with a dash and letters is one of ours.
    expect(isWorktreePath('/Users/you/projects/reel-cutter')).toBe(false)
    expect(isWorktreePath('/Users/you/projects/emberly-wt')).toBe(false)
  })

  it('names the repository a copy came from', () => {
    expect(repoNameOf('/Users/you/projects/emberly-wt2')).toBe('emberly')
    expect(repoNameOf('/Users/you/projects/emberly')).toBe('emberly')
  })
})
