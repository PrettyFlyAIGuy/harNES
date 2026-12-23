/**
 * Background shells in the window: running ones under a pane's ACTIVE, failed
 * ones, unseen restart stops and lost ones under NEEDS ATTENTION (seen, a
 * restart stop is DONE and a lost one HISTORY), one that ran to its own time
 * limit under DONE, one of unknown outcome under HISTORY, a closed pane's in
 * the board's DETACHED window, as utility rows (a terminal mark, the
 * word SHELL, OUTPUT rather than REPORT); a chip on the pane's card and a line
 * in its band while one runs. Never counted as mercs. See core.ts.
 */

import { GAP } from '@core/gap'
import { atTime, sinceTime } from '@core/questPlain'
import { ORPHAN_DETACHED, ORPHAN_UNKNOWN, checkedText } from '@core/quests'
import { ageLabel, runningLabel } from '@core/stage'
import type { Mercenary } from '@shared/types'
import type { FeatureUi, QuestCamp, RendererFeature } from '../../renderer/feature'
import { SHELLS_KEY, asMerc, shellWord, isLive, needsAttention, reasonText, seenMatters, shellWorkList, type ShellView, type ShellsView } from './core'

export { asMerc, shellWord }
import type { ShellDetail, ShellsApi } from './ipc'
import './styles.css'

const api = () => window.harnes as unknown as ShellsApi

/**
 * THE TERMINAL MARK, in the gutter where an agent's mark goes: a frame and a
 * prompt, so a shell row is told from a quest by its shape before its words.
 * The prompt is lit while the command runs.
 */
export function ShellMark({ live, size = 19 }: { live: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 19 19" shapeRendering="crispEdges" role="img" aria-label="Background shell" className="shell-mark">
      <rect x="0.5" y="2.5" width="18" height="14" fill="none" stroke="var(--hn-text-dim)" />
      <path d="M4 6 L8 9.5 L4 13" fill="none" stroke={live ? 'var(--hn-working-text)' : 'var(--hn-text-dim)'} strokeWidth="2" />
      <path d="M10 13 H15" fill="none" stroke={live ? 'var(--hn-working-text)' : 'var(--hn-text-dim)'} strokeWidth="2" />
    </svg>
  )
}

/** The chip's glyph: the prompt alone, in the chip's colour. */
function PromptGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 13 13" shapeRendering="crispEdges" aria-hidden="true">
      <path d="M2 3 L6 6.5 L2 10" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M7 10 H12" fill="none" stroke="currentColor" strokeWidth="2" />
    </svg>
  )
}

const upper = (s: string | null): string => (s ? s.toUpperCase() : '')



/** The line under an UNCONFIRMED row: when a look last found it running, or that none has yet. */
export function unconfirmedText(at: number | null, now = Date.now()): string {
  return at !== null ? `last seen running ${atTime(at, now)}, not confirmed since` : 'not checked yet'
}

/**
 * THE HOVER ON A ROW'S TIME, by the same rule as its end line: an
 * end ("Failed", "Killed", "Stopped", "Ran to its limit", "Done") only when a
 * record proves it then (a notice, the output's end mark, the limit's proof, a
 * teardown); otherwise what is known, labelled (the last look that saw it
 * running, its last proof of life). Never a bare date. Judged from the same
 * record live and restored, so both say the same.
 */
export function shellTimeTitle(s: ShellView): string | undefined {
  const when = (t: number) => new Date(t).toLocaleString()
  const at = s.endedAt
  /** "<word> <when>[; <tail>]", or with no time on record, saying so. */
  const ended = (word: string, tail = '') => (at !== null ? `${word} ${when(at)}${tail}` : `${word.replace(/,$/, '')}${tail}; when is not on record`)
  const r = s.reason
  switch (s.state) {
    case 'running':
      if (isLive(s)) return s.startedAt !== null ? `Running since ${when(s.startedAt)}` : undefined
      return typeof s.checkedAt === 'number' ? `Last seen running ${when(s.checkedAt)}, not confirmed since` : 'Not seen running in this run'
    case 'done':
      return ended('Done')
    case 'failed':
      return ended('Failed')
    case 'time-limit':
      return ended('Ran to its limit')
    case 'ended':
      return ended('Exited', '; exit code unknown')
    case 'lost-contact':
      return r?.kind === 'lost' && r.since !== null ? `No word since ${when(r.since)}` : 'No word from it; how it ended is not on record'
    case 'outcome-unknown':
      return 'How it ended is not on record'
    default:
      break
  }
  // STOPPED, by what its record says.
  if (r?.kind === 'restart') {
    if (r.by === 'harNES') return ended('Stopped when harNES restarted,')
    if (r.at === null) return typeof r.after === 'number' ? `Last seen alive ${when(r.after)}; its session ended after` : 'Its session ended; when is not on record'
    return ended('Stopped when its session ended,')
  }
  if (r?.kind === 'closed') return ended('Stopped when its pane was closed,')
  if (r?.kind === 'killed') return ended(r.by === 'agent' ? 'Stopped by its agent' : 'Killed')
  return ended('Stopped')
}

/** The opened panel's first line: "STARTED 12:35 · LAST OUTPUT 22M AGO". */
export function shellFacts(s: ShellView, now: number): string {
  const started = s.startedAt !== null ? `STARTED ${sinceTime(s.startedAt, now).toUpperCase()}` : null
  const quiet = s.lastOutputAt !== null ? ageLabel(s.lastOutputAt, now) : null
  const last = s.lastOutputAt === null ? null : quiet ? `LAST OUTPUT ${upper(quiet)} AGO` : 'LAST OUTPUT JUST NOW'
  const ended = s.state !== 'running' && s.endedAt !== null ? `ENDED ${sinceTime(s.endedAt, now).toUpperCase()}` : null
  const helper = s.helper ? `BY HELPER ${upper(s.helper)}` : null
  return [started, s.state === 'running' ? last : ended, helper].filter(Boolean).join(GAP)
}

/** Bytes in the console's words: 812 B, 16 KB, 2.3 MB. */
export function sizeText(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`
  return `${(n / (1024 * 1024 * 1024)).toFixed(1).replace(/\.0$/, '')} GB`
}

/**
 * WHAT OUTPUT SAYS OF WHAT IT READ, by one rule: a text is a claim.
 * `none` is the panel's line when there is no text to show; `note` the facts
 * line's word for what the read found (a cut tail, a missing or unreadable
 * file). "Nothing printed yet." only after a read of a file that is there and
 * holds nothing, for a shell still running; finished, it printed nothing.
 */
export function outputWords(d: ShellDetail): { none: string; note: string | null; status?: 'not-found' | 'unavailable' } {
  switch (d.read) {
    case 'no-file':
      return { none: 'Output unavailable: no output file is on record.', note: 'NO OUTPUT FILE ON RECORD', status: 'not-found' }
    case 'not-found':
      return { none: 'Output unavailable: its file was not found.', note: 'OUTPUT FILE NOT FOUND', status: 'not-found' }
    case 'unreadable':
      return { none: 'Output unavailable: its file could not be read.', note: 'OUTPUT FILE COULD NOT BE READ', status: 'unavailable' }
    case 'empty':
      return d.running ? { none: 'Nothing printed yet.', note: 'NOTHING PRINTED YET' } : { none: 'It printed nothing.', note: 'PRINTED NOTHING' }
    case 'blank':
      return d.running
        ? { none: 'It has printed only blank lines or control codes so far.', note: 'NOTHING READABLE PRINTED YET' }
        : { none: 'It printed only blank lines or control codes.', note: 'PRINTED NOTHING READABLE' }
    case 'ok':
      // A CUT TAIL SAYS SO: how much of the file is shown, and that the rest is in it.
      return { none: 'No output to show.', note: d.omitted && d.size ? `FIRST ${sizeText(d.omitted)} CUT, LAST ${sizeText(d.size - d.omitted)} SHOWN` : null }
    default:
      return { none: 'No output to show.', note: null }
  }
}

/** The facts line's word on the last OUTPUT read of each shell, by id: drawn in its open panel. */
const outputNotes = new Map<string, string>()

/**
 * The band's lines for a pane's running shells, oldest first. Past two, the
 * oldest stands for them all with "+N": the band is a glance, the log lists them.
 */
export function bandShells(list: readonly ShellView[]): { shown: ShellView[]; more: number } {
  const byAge = (a: ShellView, b: ShellView) => (a.startedAt ?? 0) - (b.startedAt ?? 0)
  // CONFIRMED FIRST: a held one (UNCONFIRMED) is listed, never live, and never stands for the ones proved at work.
  const atWork = list.filter((s) => s.state === 'running' && !s.detached)
  const running = [...atWork.filter(isLive).sort(byAge), ...atWork.filter((s) => !isLive(s)).sort(byAge)]
  return running.length > 2 ? { shown: running.slice(0, 1), more: running.length - 1 } : { shown: running, more: 0 }
}

export const shellsRenderer: RendererFeature = {
  key: SHELLS_KEY,
  label: 'BACKGROUND SHELLS',
  useFeature({ snap }): FeatureUi {
    const view = (snap.features[SHELLS_KEY] ?? null) as ShellsView | null
    if (!view) return {}
    const byId = new Map<string, ShellView>()
    for (const list of Object.values(view)) for (const s of list) byId.set(s.id, s)
    // RUNNING, CONFIRMED (core isLive): the chip counts what the rows call RUNNING.
    const runningIn = (paneId: string) => (view[paneId] ?? []).filter(isLive)
    const camps = (paneId: string): QuestCamp[] => {
        const list = view[paneId] ?? []
        if (list.length === 0) return []
        return [
          {
            key: SHELLS_KEY,
            title: 'SHELLS',
            mercs: list.map(asMerc),
            // Not agent work: left out of the pane's legend and head count.
            counts: false,
            // A running one keeps the pane at work unless it serves a port; the same rule as main's.
            holds: shellWorkList(list).holds,
            word: (m) => shellWord(byId.get(m.agentId)),
            // NEEDS ATTENTION: a failure, or a restart's stop or a lost one not yet seen. See core needsAttention.
            stalled: (m) => {
              const s = byId.get(m.agentId)
              return s ? Boolean(s.detached) || needsAttention(s) : false
            },
            seen: (mercs) => {
              const ids = mercs.map((m) => byId.get(m.agentId)).filter((s): s is ShellView => !!s && seenMatters(s) && !s.seen).map((s) => s.id)
              if (ids.length) void api().shellsSeen(ids)
            },
            facts: (m) => {
              const s = byId.get(m.agentId)
              if (!s) return null
              // WHAT THE OUTPUT READ FOUND, where the panel's head says what is known of it.
              const note = outputNotes.get(m.agentId)
              return [shellFacts(s, Date.now()), note].filter(Boolean).join(GAP)
            },
            // What the row's time is: an end only when its record proves it.
            timeTitle: (m) => {
              const s = byId.get(m.agentId)
              return s ? shellTimeTitle(s) : undefined
            },
            // A SAVED ROW NOT CONFIRMED YET: when harNES last checked it, in the helpers' and Codex rows' words.
            // A running one no look this run has confirmed: when it was last seen running.
            peek: (m) => {
              const s = byId.get(m.agentId)
              if (!s || s.checkedAt === undefined) return null
              return s.state === 'running' ? unconfirmedText(s.checkedAt) : checkedText(s.checkedAt)
            },
            utility: {
              mark: (m) => {
                const s = byId.get(m.agentId)
                return <ShellMark live={!!s && isLive(s)} />
              },
              // A Monitor watcher or a Workflow run reads as one; its row is a shell's in every other way.
              tag: (m) => {
                const k = byId.get(m.agentId)?.kind
                return k === 'monitor' ? 'MONITOR' : k === 'workflow' ? 'WORKFLOW' : 'SHELL'
              },
              action: 'OUTPUT',
              why: (m) => reasonText(byId.get(m.agentId)?.reason ?? null, Date.now()),
              // NONE IS NO CLAIM: the facts line says what the read found (outputWords).
              labels: { asked: 'COMMAND', answered: 'OUTPUT', whole: 'WHOLE COMMAND', reveal: 'SHOW FILE', none: 'No output to show.' },
            },
            report: async (m, look) => {
              outputNotes.delete(m.agentId)
              const d = await api().shellsDetail(m.agentId)
              if (!d) return null
              // OPENED IS COLLECTED, as RESULT is for a helper and a Codex job: the owner has read how it ended.
              // An output that could not be read is not (as a RESULT with no answer): the row stays, with DISMISS.
              const s = byId.get(m.agentId)
              if (look !== false && (d.output !== null || d.read === 'empty') && s && seenMatters(s) && !s.seen) void api().shellsSeen([s.id])
              const words = outputWords(d)
              if (words.note) outputNotes.set(m.agentId, words.note)
              return {
                text: d.output,
                file: d.file,
                asked: d.command || null,
                // A CUT COMMAND IS NEVER CALLED WHOLE: the panel says how much is cut.
                // Nothing here opens the rest (SHOW FILE opens the output), so no button is named.
                ...(d.commandCut ? { askedCut: d.commandCut, askedRest: null } : {}),
                askedNone: 'No command on record.',
                // THE BODY'S OWN CLAIM: what the read found, when there is no text.
                ...(d.output === null && d.read ? { none: words.none } : {}),
                ...(words.status ? { status: words.status } : {}),
              }
            },
            reveal: (m) => void api().shellsReveal(m.agentId),
          },
        ]
    }
    return {
      questCamps: (paneId): QuestCamp[] => (paneId === ORPHAN_DETACHED || paneId === ORPHAN_UNKNOWN ? [] : camps(paneId)),
      // A closed pane's shells, in the board's DETACHED window; a guessed session's, in OWNER UNKNOWN.
      questOrphanCamps: (orphanId): QuestCamp[] => (orphanId === ORPHAN_DETACHED || orphanId === ORPHAN_UNKNOWN ? camps(orphanId) : []),
      cardChip: (paneId) => {
        const live = runningIn(paneId)
        if (live.length === 0) return null
        return (
          <span
            className="merc-chip shell-chip"
            title={`${live.length} background task${live.length === 1 ? '' : 's'} running:\n${live.map((s) => s.description).join('\n')}`}
          >
            <PromptGlyph />
            {live.length}
          </span>
        )
      },
      bandLines: (paneId, show) => {
        const { shown, more } = bandShells(view[paneId] ?? [])
        // Nothing rather than an empty list: an empty piece would still draw the band's rule.
        if (shown.length === 0) return null
        const now = Date.now()
        return shown.map((s) => {
          // HELD: not confirmed in this run, dim, no running square and no running time, the log's held words.
          const held = !isLive(s)
          return (
            <button
              key={s.id}
              type="button"
              className={`merc ${held ? 'held' : 'working'} camp-band shell-band`}
              onClick={() => show(asMerc(s))}
              title={`${s.description}${held ? ` - ${unconfirmedText(s.checkedAt ?? null)}` : ''} - show in the quest log`}
            >
              <span className="elbow" />
              <span className="nm">{!held && <span className="run-sq" aria-hidden="true" />}{s.kind ?? 'shell'}</span>
              <span className="sub camp-band-what">{s.description}</span>
              <span className="sub camp-band-age">
                {held ? 'not confirmed' : runningLabel(s.startedAt, now) ?? ''}
                {more > 0 ? ` +${more}` : ''}
              </span>
            </button>
          )
        })
      },
      // Only this camp's rows the log showed, when it names them.
      onClearQuests: (paneIds, picks) =>
        void api().shellsClear(paneIds, picks ? picks.filter((p) => p.camp === SHELLS_KEY).map(({ pane, id, attempt }) => ({ pane, id, attempt })) : undefined),
    }
  },
}
