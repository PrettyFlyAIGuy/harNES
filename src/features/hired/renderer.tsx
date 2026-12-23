/**
 * Hired mercs in the window: each pane's Codex jobs and Claude background jobs
 * in its quest journal, drawn by the host with the same rows as the pane's
 * own mercs under their agent's mark, and counted on the pane's card and the
 * HUD (through the camp; see core/subagents mercTally). Work no board pane is
 * proved to own goes in the board's OWNER UNKNOWN and DETACHED windows. See
 * core.ts.
 */

import { ORPHAN_IDS, checkedText, ownerText, uncertainText } from '@core/quests'
import { runningLabel } from '@core/stage'
import { outcomeText, stoppedText } from '@core/subagents'
import type { Mercenary } from '@shared/types'
import type { MercReport } from '@shared/ipc'
import type { FeatureUi, QuestCamp, RendererFeature } from '../../renderer/feature'
import {
  HIRED_KEY, asMerc, clearableJob, hiredWord, hiredWorkList, isCodexJob, snapshotJobs, snapshotTotals,
  type HiredJob, type HiredTotal, type HiredView,
} from './core'
import { CLAUDE_JOBS_KEY, claudeJobMerc, claudeJobWorkList } from './claudeJobs'

export { asMerc }
import type { HiredApi } from './ipc'

const api = () => window.harnes as unknown as HiredApi

/** What the report says of a job whose writer went with no end written. */
export const LOST_TEXT =
  'Its record has no end, and nothing is writing it any more, so harNES cannot say how it ended. Its record shows how far it got.'
/** What the report says of a run that left no record and no answer. */
export const UNKNOWN_TEXT = 'It left no record of how it ended.'

/**
 * The band's lines for a pane's running jobs, oldest first. Past two, the
 * oldest stands for them all with "+N": the band is a glance, the log lists them.
 */
export function bandJobs(list: readonly HiredJob[]): { shown: HiredJob[]; more: number } {
  const byAge = (a: HiredJob, b: HiredJob) => (a.startedAt ?? 0) - (b.startedAt ?? 0)
  // CONFIRMED FIRST: a held job (not read again yet) never stands for the ones proved at work.
  const working = list.filter((j) => j.state === 'working')
  const running = [...working.filter((j) => !heldJob(j)).sort(byAge), ...working.filter(heldJob).sort(byAge)]
  return running.length > 2 ? { shown: running.slice(0, 1), more: running.length - 1 } : { shown: running, more: 0 }
}

/** Held, not confirmed at work: a saved job not read again yet. Never drawn live. */
export const heldJob = (j: Pick<HiredJob, 'checkedAt'>): boolean => j.checkedAt !== undefined

/**
 * A COMMAND'S FIRST LINE, saying how much is left out: a preview is
 * a true prefix and says it is one.
 */
export function firstLine(text: string): string {
  const lines = text.split('\n')
  const rest = lines.length - 1
  return rest > 0 ? `${lines[0]} (+${rest} more line${rest === 1 ? '' : 's'})` : lines[0]!
}

/** The line under a row: whose it was, why its end is not known, what stopped it, or what it is doing. */
function peekOf(j: HiredJob, m: Mercenary): string | null {
  if (m.owner) return ownerText(m.owner)
  if (j.checkedAt !== undefined) return checkedText(j.checkedAt)
  if (j.unverified) return 'its process could not be checked'
  if (m.uncertain) return uncertainText(m.uncertain)
  // How it stopped, in the host's words for the same fact: "stopped at HH:MM" from its own record.
  if (j.state === 'stopped' && m.stopped) return stoppedText(m.stopped)
  if (j.state === 'stopped' && m.outcome) return outcomeText(m.outcome)
  if (j.state === 'stopped') return 'stopped'
  if (j.state === 'needs-input' || j.state === 'failed') return j.lastCommand ? firstLine(j.lastCommand) : null
  if (j.state === 'working' && j.lastCommand) return isCodexJob(j) ? `$ ${firstLine(j.lastCommand)}` : firstLine(j.lastCommand)
  return null
}

/**
 * THE HOVER ON A JOB'S TIME, where the job knows what that time is:
 * a Claude job's recorded failure is its end; a run that left no record ended
 * by the look that found its process gone, which is all that is known.
 * Anything else: the host's rule (QuestRail endTitle).
 */
export function timeTitleOf(j: HiredJob, m: Mercenary): string | undefined {
  if (m.owner || m.checkedAt !== undefined || m.uncertain || j.finishedAt == null) return undefined
  const when = new Date(j.finishedAt).toLocaleString()
  if (j.state === 'failed') return `Failed ${when}`
  if (j.state === 'ended-unknown') return `Found ended ${when}; outcome not on record`
  return undefined
}

/** What a job with no end on record says in place of an answer. */
function noEndText(j: Pick<HiredJob, 'state'>): string | null {
  if (j.state === 'lost-contact') return LOST_TEXT
  if (j.state === 'outcome-unknown') return UNKNOWN_TEXT
  return null
}

/**
 * RESULT, READ WHOLE WHEN OPENED: main reads the request and the
 * answer from the record, of the job and the attempt this row was drawn at.
 * The snapshot's own texts are never shown here: they are cut for size. With
 * no reply (no bridge), only what the row's state says on its own.
 */
export async function hiredReportOf(j: HiredJob): Promise<MercReport> {
  const a = typeof window === 'undefined' ? undefined : (api() as Partial<HiredApi> | undefined)
  const got = j.key && typeof a?.hiredReport === 'function' ? await a.hiredReport(j.key, j.attempt ?? null).catch(() => null) : null
  // NO END ON RECORD: its state is the whole story, said in place of an answer, never as one (COPY copies answers only).
  const fixed = noEndText(j)
  if (!got) return { text: null, file: j.file || null, asked: null, status: 'not-found', ...(fixed ? { none: fixed } : {}) }
  if (got.text || got.status || !fixed) return got
  return { ...got, none: fixed }
}

/** The two camps for one list of rows: Claude's background jobs, then Codex's. */
export function campsFor(all: readonly HiredJob[], byId: ReadonlyMap<string, HiredJob>, total: HiredTotal | null): QuestCamp[] {
  const jobs = all.filter(isCodexJob)
  const claude = all.filter((j) => !isCodexJob(j))
  const camps: QuestCamp[] = []
  const seen = (j: HiredJob | undefined) => {
    // The attempt shown: a newer turn of the same job is not marked by this look.
    if (j?.key && !j.seen && j.state !== 'working') void api().hiredSeen([j.key], [j.attempt ?? null])
  }
  // ONE CLEAR RULE: main's (clearableJob); a row whose job is not here is not offered.
  const clearable = (m: Mercenary): boolean => {
    const j = byId.get(m.agentId)
    return j ? clearableJob(j) : false
  }
  if (claude.length > 0) {
    const list = claudeJobWorkList(claude)
    camps.push({
      key: CLAUDE_JOBS_KEY,
      title: 'CLAUDE JOBS',
      agentId: 'claude',
      mercs: list.mercs,
      outlives: true,
      word: (m) => {
        const j = byId.get(m.agentId)
        return j ? hiredWord(j) : null
      },
      stalled: list.stalled,
      clearable,
      open: list.open,
      peek: (m) => {
        const j = byId.get(m.agentId)
        return j ? peekOf(j, m) : null
      },
      timeTitle: (m) => {
        const j = byId.get(m.agentId)
        return j ? timeTitleOf(j, m) : undefined
      },
      report: async (m, look) => {
        const j = byId.get(m.agentId)
        if (!j) return null
        const got = await hiredReportOf(j)
        if (look !== false && got.text) seen(j)
        return { ...got, lastRan: null }
      },
      reveal: (m) => void api().hiredReveal(m.agentId),
    })
  }
  // A pane with Codex jobs on record but none in the last day keeps its camp and count.
  if (jobs.length === 0 && !(total && total.count > 0)) return camps
  const list = hiredWorkList(jobs)
  camps.push({
    key: HIRED_KEY,
    title: 'CODEX MERCS',
    agentId: 'codex',
    // The same list main counts (core hiredWorkList), so the two cannot disagree.
    mercs: list.mercs,
    word: (m) => {
      const j = byId.get(m.agentId)
      return j ? hiredWord(j) : null
    },
    stalled: list.stalled,
    clearable,
    open: list.open,
    peek: (m) => {
      const j = byId.get(m.agentId)
      return j ? peekOf(j, m) : null
    },
    timeTitle: (m) => {
      const j = byId.get(m.agentId)
      return j ? timeTitleOf(j, m) : undefined
    },
    report: async (m, look) => {
      const j = byId.get(m.agentId)
      if (!j) return null
      const got = await hiredReportOf(j)
      // OPENED IS COLLECTED only once there was something to read, as for a helper and a command.
      if (look !== false && got.text) seen(j)
      return {
        ...got,
        // While it works, the last command it ran is its latest doing (TASK ▾); once lost, where it stopped.
        lastRan: (j.state === 'lost-contact' || j.state === 'working') && j.lastCommand ? firstLine(j.lastCommand) : null,
      }
    },
    reveal: (m) => void api().hiredReveal(m.agentId),
    // Every Codex job the pane has had, not only the rows listed: N IN ALL, or N RECORDED while its history is still being read.
    ...(total ? { total } : {}),
    // Model, effort and (off the default) provider ride on the merc
    // itself, so the host's run line and report draw them like any other.
  })
  return camps
}

export const hiredRenderer: RendererFeature = {
  key: HIRED_KEY,
  label: 'CODEX MERCS',
  useFeature({ snap }): FeatureUi {
    const raw = snap.features[HIRED_KEY] ?? null
    const view = snapshotJobs(raw) as HiredView | null
    if (!view) return {}
    const totals = snapshotTotals(raw)
    const byId = new Map<string, HiredJob>()
    for (const list of Object.values(view)) for (const j of list) byId.set(j.id, j)
    return {
      questCamps: (paneId): QuestCamp[] => (ORPHAN_IDS.includes(paneId) ? [] : campsFor(view[paneId] ?? [], byId, totals[paneId] ?? null)),
      questOrphanCamps: (orphanId): QuestCamp[] => campsFor(view[orphanId] ?? [], byId, null),
      // A RUNNING JOB UNDER THE FOCUSED CARD. The band lists the pane's own
      // mercs only, so a Codex job at work showed nowhere on the card: the
      // pane read IDLE with nothing beside it to say otherwise.
      bandLines: (paneId, show) => {
        const { shown, more } = bandJobs(view[paneId] ?? [])
        const word = (j: HiredJob) => (isCodexJob(j) ? 'codex' : 'claude job')
        // Nothing rather than an empty list: an empty piece would still draw the band's rule.
        if (shown.length === 0) return null
        const now = Date.now()
        return shown.map((j) => {
          // HELD: dim, no running square and no running time, the held words.
          const held = heldJob(j)
          return (
            <button
              key={j.id}
              type="button"
              className={`merc ${held ? 'held' : 'working'} camp-band`}
              onClick={() => show(isCodexJob(j) ? asMerc(j) : claudeJobMerc(j))}
              title={`${j.task}${held ? ` - ${checkedText(j.checkedAt ?? null)}` : ''} - show in the quest log`}
            >
              <span className="elbow" />
              <span className="nm">{!held && <span className="run-sq" aria-hidden="true" />}{word(j)}</span>
              <span className="sub camp-band-what">{j.task}</span>
              <span className="sub camp-band-age">
                {held ? 'not confirmed' : runningLabel(j.startedAt, now) ?? ''}
                {more > 0 ? ` +${more}` : ''}
              </span>
            </button>
          )
        })
      },
      // Only these camps' rows the log showed, when it names them.
      onClearQuests: (paneIds, picks) =>
        void api().hiredClear(paneIds, picks
          ? picks.filter((p) => p.camp === HIRED_KEY || p.camp === CLAUDE_JOBS_KEY).map(({ pane, id, attempt }) => ({ pane, id, attempt }))
          : undefined),
    }
  },
}
