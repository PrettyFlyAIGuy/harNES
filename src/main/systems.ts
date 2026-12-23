/**
 * Loading user themes from ~/.harnes/systems/.
 *
 * THE LOADER THE VALIDATOR NEVER HAD. `validateSystem` was written when the
 * theme engine was, and nothing ever called it - a validator with no loader,
 * which is a promise the app made in its types and never kept. This is that
 * promise.
 *
 * A theme is now a JSON file. No fork, no build step, no TypeScript: write a
 * palette, drop it in the folder, restart. That is the difference between "the
 * engine is theoretically pluggable" and "someone who is not a programmer can
 * make one and send it to a friend".
 *
 * NOTHING HERE THROWS. A directory that does not exist is the normal case, and
 * one bad file must not stop the other five loading - a theme folder is a place
 * people will put half-finished work.
 */

import fs from 'node:fs'
import path from 'node:path'
import type { System } from '@core/theme'
import { validateSystem } from '../systems/validate'
import { harnesHome } from './profiles'
import { log } from './log'

export function systemsDir(): string {
  return path.join(harnesHome(), 'systems')
}

export interface LoadResult {
  systems: System[]
  /** File name to the reasons it was refused, so the log can be specific. */
  rejected: Array<{ file: string; errors: string[] }>
}

export function loadUserSystems(dir = systemsDir()): LoadResult {
  const out: LoadResult = { systems: [], rejected: [] }
  let names: string[]
  try {
    names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'))
  } catch {
    return out // no directory yet, which is what most installs look like
  }
  for (const name of names.sort()) {
    const file = path.join(dir, name)
    let raw: unknown
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (err) {
      out.rejected.push({ file: name, errors: [`not valid JSON: ${String(err)}`] })
      continue
    }
    const v = validateSystem(raw)
    if (v.ok) out.systems.push(v.system)
    else out.rejected.push({ file: name, errors: v.errors })
  }
  return out
}

/**
 * Load, register, and SAY WHAT HAPPENED.
 *
 * Every outcome is logged, including the boring one. Silently ignoring a file
 * someone wrote is the single most frustrating way for an extension point to
 * fail: the theme does not appear, nothing says why, and the only debugging tool
 * is guessing.
 */
export function installUserSystems(register: (s: System[]) => string[]): System[] {
  const { systems, rejected } = loadUserSystems()
  const added = register(systems)
  if (added.length > 0) log.info('systems-loaded', { dir: systemsDir(), added })
  for (const r of rejected) log.error('system-rejected', { file: r.file, errors: r.errors })
  // A theme whose id collides with a built-in is dropped by the registry, not
  // here - but the author still deserves to know why it did not show up.
  const shadowed = systems.map((s) => s.id).filter((id) => !added.includes(id))
  if (shadowed.length > 0) log.error('system-shadowed', { ids: shadowed, why: 'id is built in' })
  // Handed back so main can pass them to the renderer, which holds its OWN copy
  // of the registry - see ipc.listUserSystems.
  return systems.filter((s) => added.includes(s.id))
}
