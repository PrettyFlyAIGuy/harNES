/**
 * Isolated working copies, so several consoles on one repository stop editing
 * one tree.
 *
 * THE FAILURE THIS ENDS. Load two agents into a project and they share every
 * file. They overwrite each other's edits, they collide on whatever router or
 * schema both features need, and what you gained in parallelism you pay back
 * in conflicts - discovered afterwards, in the diff, rather than at the moment
 * you made the choice. `git worktree` is the standard answer: one folder and
 * one branch per agent, one repository underneath.
 *
 * Everything here is pure - the naming, and which name is free. main/worktree
 * runs the git. That split is what lets the rules be tested without a
 * repository, and it keeps the one destructive-adjacent thing in this feature
 * (creating a branch) in a file that does nothing else.
 *
 * A SIBLING OF THE REPOSITORY, named after it. `emberly` gets `emberly-wt1`
 * beside it, and the pane is titled by that folder - so the rail says which
 * copy you are looking at without anything new having to be displayed. Inside
 * `~/.harnes` would have been tidier and would have lied: the pane's title,
 * its cartridge and its place on the world map are all derived from where it
 * IS, and hiding the real location would have made all three wrong.
 */

import { GAP } from './gap'

/** How a copy is named. Short, because it lands in the pane's title. */
export const WORKTREE_SUFFIX = 'wt'
/** Branches are namespaced, so it is obvious who made them and what to delete. */
export const BRANCH_NAMESPACE = 'harnes'
/**
 * A ceiling, so a loop looking for a free name cannot run away. Twenty-four
 * copies of one repository is far past the point where review is the
 * bottleneck; if you are there, the number is not the problem.
 */
export const MAX_WORKTREES = 24

export interface Worktree {
  /** The folder the console runs in. A sibling of the repository. */
  path: string
  /** The branch it is on, created from whatever the repository had checked out. */
  branch: string
}

function baseOf(path: string): string {
  const parts = path.replace(/\/+$/, '').split('/')
  return parts[parts.length - 1] ?? ''
}

function parentOf(path: string): string {
  const trimmed = path.replace(/\/+$/, '')
  const cut = trimmed.lastIndexOf('/')
  return cut <= 0 ? '/' : trimmed.slice(0, cut)
}

/** The nth copy of a repository: where it goes and what branch it is on. */
export function worktreeFor(repoRoot: string, n: number): Worktree {
  const base = baseOf(repoRoot)
  const parent = parentOf(repoRoot)
  const name = `${base}-${WORKTREE_SUFFIX}${n}`
  return {
    path: parent === '/' ? `/${name}` : `${parent}/${name}`,
    branch: `${BRANCH_NAMESPACE}/${WORKTREE_SUFFIX}${n}`,
  }
}

/**
 * The first copy whose folder and branch are both free.
 *
 * BOTH, because either one existing means the name is spoken for: a folder
 * left behind by a copy you removed the branch from is still a folder git
 * will refuse to write into, and a branch with no folder is still a branch
 * `worktree add -b` will refuse to create. Null when every name up to the
 * ceiling is taken, which the caller reports rather than working around.
 */
export function pickWorktree(
  repoRoot: string,
  taken: (candidate: Worktree) => boolean,
  max = MAX_WORKTREES,
): Worktree | null {
  for (let n = 1; n <= max; n++) {
    const candidate = worktreeFor(repoRoot, n)
    if (!taken(candidate)) return candidate
  }
  return null
}

/**
 * Does this path look like a copy harNES made?
 *
 * Used to keep the feature from compounding: loading from inside a copy
 * makes another console in that copy rather than a copy of a copy, which is
 * a directory name nobody could read and a branch off a branch nobody asked
 * for.
 */
export function isWorktreePath(path: string): boolean {
  return new RegExp(`-${WORKTREE_SUFFIX}\\d+$`).test(baseOf(path))
}

/**
 * The repository a copy belongs to, by name only - `emberly-wt2` came from
 * `emberly`. A guess from the path, which is all the interface needs to say
 * "this is that project"; anything that has to be RIGHT asks git.
 */
export function repoNameOf(path: string): string {
  return baseOf(path).replace(new RegExp(`-${WORKTREE_SUFFIX}\\d+$`), '')
}

/**
 * Said on the pane when its separate copy could not be made.
 *
 * main/worktree never refuses a launch: whatever goes wrong, the console opens
 * in the folder you chose. That is the right call and it used to be silent -
 * only the log knew - so a cartridge set to SEPARATE COPY could put you in the
 * shared folder while you believed you were alone in a copy. The pane says so
 * on its own header, in words that name both halves: what you asked for, and
 * where you actually are.
 */
export const COPY_FAILED_NOTICE = `SEPARATE COPY FAILED${GAP}working in the shared folder`
