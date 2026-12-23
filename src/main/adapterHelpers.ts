/**
 * THE HELPERS OF AN AGENT THAT IS NOT CLAUDE CODE (a Codex pane's subagents),
 * onto the same records as every other helper's. Its adapter reads
 * them from its own record; what it read goes through QuestStore.settle, and
 * the rows drawn are the records'. Nothing else puts a row on the board, so a
 * helper that is drawn is on record, whatever then becomes of its pane.
 */
import { SESSION_ENDED_CAUSE, addEvidence, helperId, isActive, isCleared, newRecord, questKey, quitWithSession, teardownCovers, type QuestRecord } from '@core/quests'
import { isActiveMerc } from '@core/subagents'
import type { Mercenary } from '@shared/types'
import { isOwnerMark, type QuestStore } from './quests'
import { helperState, settledRow, type HelperOwner } from './watcher'

export interface AdapterSession {
  /** The conversation its record is of: the record file's own name. */
  sessionId: string
  agentId: string
  owner: HelperOwner
  /** When the agent process there now started: null not known, +Infinity none runs (main/reading agentSince). */
  agentSince: number | null
}

function recordOf(m: Mercenary, s: AdapterSession, quests: QuestStore, now: number): QuestRecord {
  const o = s.owner
  const state = helperState(m)
  const r = newRecord('helper', helperId(m.agentId), {
    profile: o.profile,
    attemptId: m.attempt ?? null,
    parentKey: m.parentKey ?? null,
    paneId: o.paneId,
    sessionId: s.sessionId,
    generation: o.generation,
    ownerProof: o.paneId ? (o.proof ?? 'transcript') : 'ambiguous',
    ownerLabel: o.label,
    title: m.label,
    state,
    startedAt: m.startedAt ?? null,
    lastObservedAt: now,
    endedAt: isActiveMerc(m) ? null : (m.finishedAt ?? null),
    cause: isActiveMerc(m) || state === 'done' ? null : `its record says ${state}`,
    evidence: [{ source: 'subagent', fileId: s.sessionId, offset: null, eventId: null, eventAt: null }],
    extra: {
      agentId: m.agentId, adapter: s.agentId, statusOnly: true, aliveAt: m.startedAt ?? null,
      ...(m.agentType ? { agentType: m.agentType } : {}), ...(m.model ? { model: m.model } : {}),
      ...(m.receipt ? { receipt: m.receipt.state, receiptAt: m.receipt.at } : {}),
    },
  })
  // IT RUNS INSIDE THE PANE'S AGENT, and that is not the process that started it: it went with that one.
  if (!isActive(r) || s.agentSince === null || r.startedAt === null || r.startedAt >= s.agentSince) return r
  const key = questKey(r)
  const quit = quests.teardowns().find((t) => r.startedAt! <= t.at && teardownCovers(t, key, r.attemptId)) ?? quitWithSession(r, quests.teardowns())
  if (quit) return { ...r, state: 'stopped-on-quit', cause: 'harNES quit', endedAt: quit.at, extra: { ...r.extra, receipt: 'delivered', receiptAt: quit.at } }
  return addEvidence(
    { ...r, state: 'stopped', cause: SESSION_ENDED_CAUSE, extra: { ...r.extra, endedAfter: r.startedAt, receipt: 'none', receiptAt: null } },
    { source: 'process', fileId: null, offset: null, eventId: `session-ended:${s.agentSince}`, eventAt: null },
  )
}

/**
 * CUT OFF WITH ITS AGENT, THEN ASKED AGAIN by the one that opened the chat again: a run of its own. The record says
 * nothing of the cut, so it reads as one run from the start; the first ask after the agent came back begins the new
 * one, and once that is on record it stays that one.
 */
function runNow({ asks, ...m }: Mercenary, s: AdapterSession, quests: QuestStore): Mercenary {
  if (!asks?.length) return m
  const named = (at: number) => `uuid:${m.agentId}@${at}`
  const have = quests.sessionRecords(s.sessionId, s.owner.profile).find((r) => r.nativeId === helperId(m.agentId))?.attemptId
  const since = s.agentSince
  const kept = asks.find((a) => named(a) === have)
  // Cut off again since that run began: the first ask of the agent there now begins the next one.
  const at = (since !== null && (kept ?? m.startedAt ?? since) < since ? asks.find((a) => a >= since && (m.finishedAt ?? a) >= a) : undefined) ?? kept
  return at === undefined ? m : { ...m, startedAt: at, attempt: named(at) }
}

/** Put what the adapter read on record, and return the rows as the records hold them (cleared ones left out). */
export function settleAdapterHelpers(read: readonly Mercenary[], s: AdapterSession, quests: QuestStore, now = Date.now()): Mercenary[] {
  const all = read.map((m) => runNow(m, s, quests))
  // A RESUMED CONVERSATION may be written to a new record that begins with the old one's: a child already on
  // record there, on that very run, is that quest and no second one. A thread's id is its own.
  const here = new Set(quests.sessionRecords(s.sessionId, s.owner.profile).map((r) => r.nativeId))
  const elsewhere = all.some((m) => !here.has(helperId(m.agentId)))
    ? new Set([...quests.all(), ...quests.marks()].filter((r) => r.kind === 'helper' && r.sessionId !== s.sessionId && (r.extra?.['adapter'] === s.agentId || isOwnerMark(r)))
      // One the owner cleared or opened may be on record by that mark alone (QuestStore.drop).
      .flatMap((r) => [r.attemptId, r.clearedAttempt, r.seenAttempt].map((a) => `${r.nativeId}|${a}`)))
    : new Set<string>()
  const mercs = all.filter((m) => here.has(helperId(m.agentId)) || !elsewhere.has(`${helperId(m.agentId)}|${m.attempt ?? null}`))
  const records = mercs.map((m) => recordOf(m, s, quests, now))
  if (records.length || quests.sessionRecords(s.sessionId, s.owner.profile).length) quests.settle(s.sessionId, records, true, s.owner.profile)
  return mercs.flatMap((m, i) => {
    const r = quests.get(questKey(records[i]!))
    if (r && isCleared(r)) return []
    return [settledRow({ ...m, session: s.sessionId, profile: s.owner.profile }, r)]
  })
}
