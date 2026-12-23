/**
 * THE CHARACTER SHEET: who a party member is, on hovering its
 * character or name. Only what its card cuts short or leaves out: never the
 * status or CTX, and no age or waiting time (the owner's rule). A row with
 * nothing to say is not there. Pure, and all of it is already in the window.
 */

import type { Session, Terminal } from '@shared/types'
import { ARCHETYPE_PARTS, displayArchetype, type Archetype } from './archetypes'
import { effortName, modelWords } from './runsOn'

export interface PaneSheet {
  slot: number
  title: string
  /** The owner's name for the pane, in full. */
  label: string | null
  /** Null for a plain terminal. */
  agentId: string | null
  class: Archetype | null
  rows: Array<{ k: string; v: string }>
}

/** `/Users/me/projects/x` as `~/projects/x`, cut in the middle past `max`: the start says whose, the end says which. */
export function sheetFolder(cwd: string, max = 30): string {
  const p = cwd.replace(/^\/Users\/[^/]+(?=\/|$)/, '~')
  if (p.length <= max) return p
  const last = p.slice(p.lastIndexOf('/'))
  const tail = last.length > max - 8 ? last.slice(-(max - 8)) : last
  return `${p.slice(0, max - tail.length - 1).replace(/\/[^/]*$/, '/')}…${tail}`
}

type ClassOpts = Parameters<typeof displayArchetype>[1]

export function paneSheet(p: Session | Terminal, opts: { classes: ClassOpts; weapons: boolean }): PaneSheet {
  const head = { slot: p.slot, title: p.title, label: p.label ?? null }
  const rows = (list: Array<[string, string | null | undefined]>) => list.filter((r): r is [string, string] => !!r[1]).map(([k, v]) => ({ k, v }))
  if (p.kind === 'shell') {
    const runs = [...new Set(p.ports.map((x) => (x.label ? `${x.label} on ${x.port}` : `port ${x.port}`)))].join(', ')
    return { ...head, agentId: null, class: null, rows: rows([['FOLDER', sheetFolder(p.cwd)], ['RUNS', runs]]) }
  }
  const arch = displayArchetype(p, opts.classes)
  return {
    ...head, agentId: p.agentId, class: arch,
    rows: rows([
      ['MODEL', modelWords(p.model ?? p.launchModel)],
      ['EFFORT', effortName(p.effort)?.toUpperCase()],
      ['CLASS', ARCHETYPE_PARTS[arch].name],
      ['WEAPON', opts.weapons ? ARCHETYPE_PARTS[arch].weapon : null],
      ['FOLDER', sheetFolder(p.cwd)],
      ['BRANCH', p.branch],
      ['LOGIN', p.account],
    ]),
  }
}
