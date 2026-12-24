/**
 * What a whole-transcript scan for helper records found, kept so that a restart
 * only has to read what was written since.
 *
 * A CACHE, NOTHING MORE, kept as a checkpoint (main/checkpoint): the facts and the
 * cursor in one file, tied to the transcript's identity. Deleting the folder costs
 * one full scan. A file that is unreadable, malformed, from an older shape, or
 * describes a transcript that has since shrunk or been rewritten reads as none.
 *
 * NOTICE_FACTS names the shape of the facts. `notices-v5` holds
 * TYPED notices (core/subagents ParentFacts): each helper's newest notice with
 * its status, the call that started its attempt and the producer's time, the
 * launches, and the teammates' idle and shutdown messages. Every v3 index (bare
 * keys and delivery times) reads as none, and one scan rebuilds it. v5 adds the
 * `interim` flag of a completed notice whose helper still waits on its own work.
 * v6: each helper's NEWEST launch, not its first, and teammate idle
 * messages only from rows that are nothing but envelopes.
 * v7: the SendMessage calls that continued each helper (`sends`),
 * which link a notice naming another call than the launch; teammate messages
 * only from rows Claude Code delivered (no prompt fields).
 *
 * CHILD_FACTS is the same for one helper's own record (core/subagents
 * AgentFacts): what it last did, kept beside how far it was read, so an
 * oversized line can never hide its newest work again. v2: a handback is the
 * call joined to its successful result, not the call alone.
 *
 * Both are saved against the descriptor that was read (checkpoint readId).
 */

import { isAgentFacts, isParentFacts, type AgentFacts, type ParentFacts } from '@core/subagents'
import { loadCheckpoint, saveCheckpoint, type FileIdentity } from './checkpoint'
import type { SourceFiles } from './recordFile'

/** v8: sends with their times, every launch under a name, team events per launch. */
// v9: each notice keeps when it was DELIVERED to the parent (`deliveredAt`), the
// receipt the always-active quest log reads; a v8 index merged that away and is read afresh.
// v10: a notice taken into a running turn is a delivery too (core/delivery); a v9 index passed those rows over.
// v11: a teammate stopped with TaskStop, by the description its launch gave; a v10 index passed those rows over.
// v12: every stop of a helper (`stops`), and a report handed back inside its lead's own call; a v11 index passed both over.
export const NOTICE_FACTS = 'notices-v12'
// v3: the facts carry the record's first and newest later delivery; a v2 checkpoint lacks them and is read afresh.
// v4: tokens once per assistant message id, with the newest message's count to resume by; a v3 count summed every row.
// v5: the helpers it ran in the foreground, and how each came back (`returned`).
export const CHILD_FACTS = 'helper-child-v5'

export interface NoticeIndex {
  /** How far into the transcript this covers: just past a complete line. */
  through: number
  facts: ParentFacts
  /** The file it describes (on load). */
  id?: FileIdentity
}

export async function loadNoticeIndex(dir: string, transcript: string, files?: SourceFiles): Promise<NoticeIndex | null> {
  const c = await loadCheckpoint(dir, transcript, NOTICE_FACTS, isParentFacts, files)
  return c ? { through: c.through, facts: c.facts, id: c.id } : null
}

/** Whole or not at all: a crash mid-write leaves the last good index in place. */
export async function saveNoticeIndex(dir: string, transcript: string, index: NoticeIndex, readId?: FileIdentity | null, files?: SourceFiles): Promise<void> {
  return saveCheckpoint(dir, transcript, NOTICE_FACTS, index.through, index.facts, readId, files)
}

/** One helper's own record, reduced: its facts, and whether it has ever answered. */
export interface ChildFacts {
  facts: AgentFacts
  sawAssistant: boolean
  /** Its token count covers the whole record (main/watcher ChildState.tokensWhole); absent before round 12. */
  tokensWhole?: boolean
}

function isChildFacts(x: unknown): x is ChildFacts {
  return !!x && typeof x === 'object' && typeof (x as ChildFacts).sawAssistant === 'boolean' && isAgentFacts((x as ChildFacts).facts)
}

export async function loadChildFacts(dir: string, record: string, files?: SourceFiles): Promise<{ through: number; facts: ChildFacts; id: FileIdentity } | null> {
  return loadCheckpoint(dir, record, CHILD_FACTS, isChildFacts, files)
}

export async function saveChildFacts(dir: string, record: string, through: number, facts: ChildFacts, readId?: FileIdentity | null, files?: SourceFiles): Promise<void> {
  return saveCheckpoint(dir, record, CHILD_FACTS, through, facts, readId, files)
}
