/**
 * WHICH BRANCH, for telling apart panes on one project. Two `fennel` cards look
 * identical otherwise, and grouping cannot help choose between them. A branch is only
 * shown where it does that job: on one project, when its panes are on different ones.
 */

/** The contents of a `.git/HEAD`, as a name. A detached head is its short hash. */
export function branchFromHead(text: string): string | null {
  const head = text.trim()
  const ref = /^ref:\s*refs\/heads\/(.+)$/.exec(head)
  if (ref) return ref[1]!
  return /^[0-9a-f]{7,64}$/i.test(head) ? head.slice(0, 7) : null
}

/** A `.git` file's pointer to the real directory, which is how a worktree does it. */
export function gitDirFromFile(text: string): string | null {
  return /^gitdir:\s*(.+)$/m.exec(text)?.[1]?.trim() ?? null
}

/** The panes whose branch tells them apart from another pane on their project. */
export function branchTags(
  panes: ReadonlyArray<{ id: string; project: string; branch: string | null }>,
): Map<string, string> {
  const byProject = new Map<string, Array<{ id: string; branch: string | null }>>()
  for (const p of panes) byProject.set(p.project, [...(byProject.get(p.project) ?? []), p])
  const out = new Map<string, string>()
  for (const group of byProject.values()) {
    if (new Set(group.map((p) => p.branch)).size < 2) continue
    for (const p of group) if (p.branch) out.set(p.id, p.branch)
  }
  return out
}

/** More than one pane on this project, so the branch is worth reading at all. */
export function sharedProjects<T extends { project: string }>(panes: readonly T[]): T[] {
  const counts = new Map<string, number>()
  for (const p of panes) counts.set(p.project, (counts.get(p.project) ?? 0) + 1)
  return panes.filter((p) => (counts.get(p.project) ?? 0) > 1)
}
