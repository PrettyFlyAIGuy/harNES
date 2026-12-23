/**
 * PANES THAT BELONG TOGETHER. A host concept, so the host can keep one set of
 * rules without knowing what made the group: a feature contributes groups, and
 * with none contributed each of these answers as if groups did not exist.
 */

export interface PaneGroup {
  id: string
  label: string
  memberIds: readonly string[]
  /** Work is under way even with every member idle, so the Mac must stay awake. */
  active: boolean
  /** Members allowed to share a folder without the two-writers warning. */
  contestedExempt: readonly string[]
  /**
   * The members share the stage: whichever of them is active, the others are
   * split in beside it, and none is held there on its own. See core/stage
   * withCompanions. A summon's duo; absent means the group is rail-only.
   */
  sharesStage?: boolean
}

export function groupOf(groups: readonly PaneGroup[], paneId: string): PaneGroup | null {
  return groups.find((g) => g.memberIds.includes(paneId)) ?? null
}

/** The panes that move together with this one: its group, or itself alone. */
export function membersWith(groups: readonly PaneGroup[], paneId: string): readonly string[] {
  return groupOf(groups, paneId)?.memberIds ?? [paneId]
}

export function contestedExemptIds(groups: readonly PaneGroup[]): Set<string> {
  return new Set(groups.flatMap((g) => g.contestedExempt))
}

export function anyGroupActive(groups: readonly PaneGroup[]): boolean {
  return groups.some((g) => g.active)
}

export interface GroupRun<T, G> {
  group: G | null
  items: T[]
}

/**
 * Split a rail's cards into runs: adjacent cards of one group together, every
 * other card alone. The rail never reorders itself, so a group dragged apart
 * simply stops being a run. Pure, so the renderer only draws what this returns.
 */
export function groupRuns<T extends { id: string }, G extends Pick<PaneGroup, 'id' | 'memberIds'>>(
  items: readonly T[],
  groups: readonly G[],
): GroupRun<T, G>[] {
  const out: GroupRun<T, G>[] = []
  for (const item of items) {
    const group = groups.find((g) => g.memberIds.includes(item.id)) ?? null
    const last = out[out.length - 1]
    if (group && last && last.group?.id === group.id) {
      last.items.push(item)
      continue
    }
    out.push({ group, items: [item] })
  }
  return out
}

/**
 * A section of the rail: a named run of cards a feature draws a header over. Purely
 * how the rail is drawn. Which panes are running, and everything else about them,
 * is untouched by it.
 */
export interface RailSection {
  id: string
  memberIds: readonly string[]
  collapsed: boolean
}

export function sectionOf<S extends Pick<RailSection, 'memberIds'>>(sections: readonly S[], paneId: string): S | null {
  return sections.find((s) => s.memberIds.includes(paneId)) ?? null
}

/**
 * The order the rail draws: favorites first as ever, then each section's cards, then
 * the rest, keeping their seat order inside each. With no sections it hands the list
 * back untouched. Dragging and the keyboard use this too, so what you see is what
 * they move through.
 */
export function arrangeBySections<T extends { id: string; railPinned: boolean }>(
  members: readonly T[],
  sections: readonly Pick<RailSection, 'memberIds'>[],
): readonly T[] {
  if (sections.length === 0) return members
  const rank = (m: T): number => {
    if (m.railPinned) return -1
    const at = sections.findIndex((s) => s.memberIds.includes(m.id))
    return at < 0 ? sections.length : at
  }
  return [...members].sort((a, b) => rank(a) - rank(b))
}

/**
 * Where a dragged card lands: the id of the section it joins, null for leaving them
 * all, or undefined for no change. It takes the section of the card it lands on.
 * Favorites live above every section, so landing among them says nothing about one.
 */
export function dropTarget(
  sections: readonly Pick<RailSection, 'id' | 'memberIds'>[],
  from: string,
  onto: string,
  isPinned: (id: string) => boolean,
): string | null | undefined {
  if (isPinned(from) || isPinned(onto)) return undefined
  const target = sectionOf(sections, onto)
  return target === sectionOf(sections, from) ? undefined : (target?.id ?? null)
}

/**
 * Where several dragged cards land when let go on `onto`: that card's section, null
 * for none, or undefined for no change. Favorites stay out of it: landing among
 * them says nothing about a section, and a favorite being carried is not moved
 * into one. With one card this is `dropTarget`.
 */
export function dropTargetMany(
  sections: readonly Pick<RailSection, 'id' | 'memberIds'>[],
  carried: readonly string[],
  onto: string,
  isPinned: (id: string) => boolean,
): string | null | undefined {
  if (isPinned(onto) || carried.includes(onto)) return undefined
  const target = sectionOf(sections, onto)?.id ?? null
  const movers = carried.filter((id) => !isPinned(id))
  return movers.some((id) => (sectionOf(sections, id)?.id ?? null) !== target) ? target : undefined
}

/**
 * Sections a feature made that have no cards yet, placed among the drawn blocks
 * where the feature's order puts them, so an empty group still has a bar to drop
 * on. `drawn` names the sections that already have a block, in order.
 */
export function emptySectionSlots(
  sections: readonly Pick<RailSection, 'id' | 'memberIds'>[],
  drawn: readonly string[],
): Array<{ id: string; before: string | null }> {
  const out: Array<{ id: string; before: string | null }> = []
  sections.forEach((s, i) => {
    if (drawn.includes(s.id) || s.memberIds.length > 0) return
    const next = sections.slice(i + 1).find((x) => drawn.includes(x.id))
    out.push({ id: s.id, before: next?.id ?? null })
  })
  return out
}

/** The sections as they will be once these cards, which move together, land in `target`. */
export function previewSections<S extends RailSection>(
  sections: readonly S[],
  moving: readonly string[],
  target: string | null,
): readonly S[] {
  return sections.map((s) => {
    const memberIds = s.memberIds.filter((id) => !moving.includes(id))
    return { ...s, memberIds: s.id === target ? [...memberIds, ...moving] : memberIds }
  })
}
