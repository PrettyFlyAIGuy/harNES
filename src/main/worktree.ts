/**
 * The git half of isolated working copies. The rules are in core/worktree;
 * this file only runs the commands.
 *
 * BLOCKING, and that is deliberate. This happens once, between choosing a
 * cartridge and the PTY existing, and `git worktree add` on a warm repository
 * is tens of milliseconds. Making it async would spread a single decision
 * across the spawn path for no gain.
 *
 * NEVER THROWS, and never refuses to launch. Every failure here - not a
 * repository, no commits yet, a name that will not free up, git missing -
 * returns null, and the caller opens the console in the folder you chose. An
 * isolation feature that could stop you starting work would be worse than the
 * conflicts it prevents.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { isWorktreePath, pickWorktree, type Worktree } from '@core/worktree'
import { log } from './log'

const GIT = '/usr/bin/git'

/** One git command in one directory. Null when it fails for any reason at all. */
function git(cwd: string, args: string[]): string | null {
  try {
    return execFileSync(GIT, args, {
      cwd,
      encoding: 'utf8',
      timeout: 15_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim()
  } catch {
    return null
  }
}

/** The top of the repository this directory is in, or null if it is not in one. */
export function repoRoot(cwd: string): string | null {
  const out = git(cwd, ['rev-parse', '--show-toplevel'])
  return out && out.startsWith('/') ? out : null
}

/**
 * Does this folder look like the top of a repository? A STAT, not a git call.
 *
 * This is asked once per cartridge every time the drawer opens, and there are
 * 162 cartridges on the machine this was written on. Measured there: `git
 * rev-parse` is 12.8ms, so the exact answer costs two seconds of dead drawer;
 * the stat costs a third of a millisecond for all of them.
 *
 * The trade is a false negative on a project that is a SUBDIRECTORY of a
 * repository - it has no `.git` of its own, so the choice is not offered, even
 * though `ensureWorktree` would have found the root and worked. That is the
 * right way round: the cheap check only decides whether to show a control, and
 * the expensive one still runs, once, when the control is used.
 *
 * `.git` is a file rather than a directory inside a worktree or a submodule,
 * which is why this asks whether it exists rather than what it is.
 */
export function looksLikeRepo(cwd: string): boolean {
  try {
    return fs.existsSync(`${cwd.replace(/\/+$/, '')}/.git`)
  } catch {
    return false
  }
}

/**
 * A repository with no commits cannot have a worktree: `worktree add -b` needs
 * something to branch FROM. Checked separately so the log can say which of the
 * two reasons it was.
 */
function hasCommits(root: string): boolean {
  return git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']) !== null
}

function branchExists(root: string, branch: string): boolean {
  return git(root, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]) !== null
}

/**
 * Make this console its own copy of the repository, and answer where it is.
 *
 * Null means "open where you asked", which is always a legitimate outcome:
 * the folder is not a repository, it has no commits to branch from, it is
 * already one of our copies, every name is taken, or git said no. Each of
 * those is logged with its reason, because a console that quietly opened
 * somewhere other than you expected would be the worst version of this.
 */
export function ensureWorktree(cwd: string): string | null {
  // A copy of a copy is a directory name nobody can read and a branch off a
  // branch nobody asked for. Loading from inside one just opens there.
  if (isWorktreePath(cwd)) {
    log.info('worktree-skipped', { cwd, reason: 'already a worktree' })
    return null
  }
  const root = repoRoot(cwd)
  if (!root) {
    log.info('worktree-skipped', { cwd, reason: 'not a git repository' })
    return null
  }
  if (!hasCommits(root)) {
    log.info('worktree-skipped', { cwd, root, reason: 'no commits to branch from' })
    return null
  }
  const pick = pickWorktree(root, (w: Worktree) => fs.existsSync(w.path) || branchExists(root, w.branch))
  if (!pick) {
    log.warn('worktree-skipped', { cwd, root, reason: 'no free name' })
    return null
  }
  // -b creates the branch from whatever the repository has checked out. It
  // refuses rather than overwriting if either the branch or the path appeared
  // between the check above and now, which is the behaviour we want from a
  // race: no console, rather than the wrong console.
  const added = git(root, ['worktree', 'add', '-b', pick.branch, pick.path])
  if (added === null || !fs.existsSync(pick.path)) {
    log.warn('worktree-failed', { cwd, root, path: pick.path, branch: pick.branch })
    return null
  }
  log.info('worktree-added', { root, path: pick.path, branch: pick.branch })
  return pick.path
}

