/**
 * WHAT harNES SAVED BEFORE THERE WAS A DATABASE: helpers in quests.json, shells
 * and hired jobs under their features' keys in layout.json. Read only. Nothing
 * here moves, repairs or writes either file.
 */

import fs from 'node:fs'
import path from 'node:path'
import { cleanRecords, questKey, type QuestRecord, type Teardown } from '@core/quests'
import { parseQuestStore } from '../quests'

export interface LegacySource {
  name: 'quests.json' | 'layout.json'
  /** `unreadable`: there, and could not be read or understood. Not marked as done, so it is tried again next launch. */
  state: 'read' | 'none' | 'unreadable'
  records: QuestRecord[]
  teardowns?: Teardown[]
  /** The project folder of each pane on the saved board. */
  folders?: Record<string, string>
  /** Entries that were in the file and are not in `records`: not a record, or the same quest twice. */
  left: number
}

/** A feature's saved data as quest records, including marks with no record of their own (FeatureSlice.questRecords). */
export type SavedRecordsOf = (feature: string, saved: unknown) => QuestRecord[] | null

function readJson(file: string): { state: 'read'; text: string } | { state: 'none' | 'unreadable' } {
  try {
    return { state: 'read', text: fs.readFileSync(file, 'utf8') }
  } catch (err) {
    return { state: (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'none' : 'unreadable' }
  }
}

const asObject = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

export function readLegacy(home: string, savedRecords?: SavedRecordsOf): LegacySource[] {
  const out: LegacySource[] = []

  const quests = readJson(path.join(home, 'quests.json'))
  const data = quests.state === 'read' ? parseQuestStore(quests.text) : null
  if (quests.state !== 'read' || !data) out.push({ name: 'quests.json', state: quests.state === 'none' ? 'none' : 'unreadable', records: [], left: 0 })
  else {
    const had = asObject(JSON.parse(quests.text))?.['records']
    out.push({ name: 'quests.json', state: 'read', records: data.records, teardowns: data.teardowns, left: (Array.isArray(had) ? had.length : 0) - data.records.length })
  }

  const layout = readJson(path.join(home, 'layout.json'))
  let features: Record<string, unknown> | null = null
  let parsed = false
  const folders: Record<string, string> = {}
  if (layout.state === 'read') {
    try {
      const o = asObject(JSON.parse(layout.text))
      parsed = o !== null
      features = asObject(o?.['features'])
      for (const p of Array.isArray(o?.['panes']) ? (o['panes'] as unknown[]) : []) {
        const pane = asObject(p)
        if (typeof pane?.['id'] === 'string' && typeof pane['cwd'] === 'string') folders[pane['id']] = pane['cwd']
      }
    } catch {
      // Not a layout.
    }
  }
  if (layout.state !== 'read' || !parsed) out.push({ name: 'layout.json', state: layout.state === 'none' ? 'none' : 'unreadable', records: [], left: 0 })
  else {
    const byKey = new Map<string, QuestRecord>()
    let left = 0
    for (const [key, saved] of Object.entries(features ?? {})) {
      const raw = asObject(saved)?.['records']
      const own = Array.isArray(raw) ? cleanRecords(raw) : []
      if (Array.isArray(raw)) left += raw.length - own.length
      for (const r of savedRecords?.(key, saved) ?? []) byKey.set(questKey(r), r)
      // The record itself outranks a mark made from a list of ids.
      for (const r of own) byKey.set(questKey(r), r)
    }
    out.push({ name: 'layout.json', state: 'read', records: [...byKey.values()], left, folders })
    if (out[0]) out[0].folders = folders
  }
  return out
}
