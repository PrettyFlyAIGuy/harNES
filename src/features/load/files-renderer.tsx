/**
 * FILES in the window, besides the MAC tile and its panel (renderer.tsx), which
 * say how full the Mac's file table is: a flagged pane's reading on its card
 * in place of its preview line; and processes a pane left running, under its NEEDS ATTENTION in the quest log,
 * with END ALL, LIST and KEEP RUNNING. A pane that has closed keeps its
 * leftovers listed in the log's PANE CLOSED box.
 */

import { useEffect, useState } from 'react'
import { ORPHAN_DETACHED } from '@core/quests'
import type { AppSnapshot } from '@shared/ipc'
import type { FeatureUi, RendererFeature } from '../../renderer/feature'
import {
  FILES_KEY, ageWords, climbLine, climbOther, formatCount,
  type FilesLevel, type FilesView, type LeftoverGroup, type PaneCounts,
} from './files'
import type { EndResult, FilesApi } from './ipc'
import { REASON_LONG, REASON_SHORT } from './leftovers'
import './files.css'

const api = () => window.harnes as unknown as FilesApi

/** How long a pressed END ALL waits for its CONFIRM, as EJECT does. */
const CONFIRM_MS = 3_000
/** Processes a leftover row's list shows before SHOW N MORE. */
const LIST_FIRST = 5

/** "P7 MOONSTONE": an open pane as the panels name it. */
export function paneName(snap: AppSnapshot, id: string | null): string | null {
  if (!id) return null
  const p = snap.sessions.find((s) => s.id === id) ?? snap.terminals.find((t) => t.id === id)
  return p ? `P${p.slot} ${(p.label || p.title).toUpperCase()}` : null
}

/** The slot alone, "P8". */
const slotOf = (label: string): string => label.split(' ')[0] ?? label
/** The name without the slot, or null. */
const nameOf = (label: string): string | null => label.split(' ').slice(1).join(' ') || null

/** A pane's programs, most first, count first: "46 chrome-headless-shell". Names only, never arguments. */
const topWords = (p: PaneCounts): string[] => p.top.map((t) => `${t.count} ${t.name}`)

/** The tooltip on a flagged pane's reading. */
function climbTitle(p: PaneCounts, label: string | null): string {
  const programs = topWords(p)
  return [label, climbOther(p), ...(programs.length ? ['MOST COMMON PROGRAMS', ...programs] : [])].filter(Boolean).join('\n')
}

/** A flagged pane's reading, in place of its card's preview line. */
function ClimbReading({ p, label, level }: { p: PaneCounts; label: string | null; level: FilesLevel }) {
  const line = climbLine(p)
  const cut = line.lastIndexOf(' ')
  return (
    <span className={`files-climb silk lvl-${level}`} title={climbTitle(p, label)}>
      <span className="files-climb-word">{line.slice(0, cut)}</span>
      <span className="files-climb-n">{line.slice(cut + 1)}</span>
    </span>
  )
}

/** END ALL, LIST and KEEP RUNNING for one pane's leftovers. */
export function Leftovers({ g, label }: { g: LeftoverGroup; label: string }) {
  const [arming, setArming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [list, setList] = useState(false)
  const [all, setAll] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    if (!arming) return
    const t = setTimeout(() => setArming(false), CONFIRM_MS)
    return () => clearTimeout(t)
  }, [arming])
  const now = Date.now()
  const procs = `${g.count} ${g.count === 1 ? 'PROCESS' : 'PROCESSES'}`
  const programs = g.byName.map((n) => `${n.count} ${n.name}`).join(', ')
  const more = g.list.length - LIST_FIRST
  const rows = all ? g.list : g.list.slice(0, LIST_FIRST)
  const fold = (top: boolean) => (
    <button type="button" className={`qcard-more silk ${top ? 'top' : ''}`} onClick={() => setAll((x) => !x)}>
      {all ? 'SHOW FEWER ▴' : `SHOW ${more} MORE ▾`}
    </button>
  )
  return (
    <div className="qcard q-util q-stalled files-left">
      <div className="qbody">
        <div className="qcard-head">
          {/* THE QUESTION TAKES THE HEADING'S PLACE while END ALL is armed, so nothing moves under the pointer. */}
          {arming ? (
            <span className="qcard-name files-left-ask" role="alert">END {g.count} FROM {slotOf(label)}?</span>
          ) : (
            <span className="qcard-name">{procs} STILL RUNNING</span>
          )}
        </div>
        <div className="qcard-meta qcard-line files-left-meta">
          <span className="qword" style={{ color: 'var(--hn-danger-text)' }} title={g.reasons.map((r) => REASON_LONG[r]).join('\n')}>
            {REASON_SHORT[g.reasons[0] ?? 'outlived']}
          </span>
          <span className="qage" title="How long the oldest has run">OLDEST {ageWords(g.oldest, now)}</span>
        </div>
        {g.fds > 0 ? <div className="files-left-fds silk">{formatCount(g.fds)} OPEN FILES</div> : null}
        <div className="files-left-acts">
          <button
            type="button"
            className={`files-end silk ${arming ? 'confirm' : ''}`}
            disabled={busy}
            aria-label={arming ? `Confirm: end ${g.count} processes started by ${slotOf(label)}` : `End all ${g.count} processes`}
            title={arming ? 'Press again to end them' : 'End them: each is checked against its start time first. SIGTERM, then SIGKILL. Press twice.'}
            onClick={() => {
              if (!arming) return setArming(true)
              setArming(false)
              setBusy(true)
              void api()
                .filesEnd(g.paneId)
                .then(
                  (r: EndResult) => setNote(r.ok ? `ENDED ${r.ended}` : r.why ?? 'Could not end them.'),
                  () => setNote('Could not end them.'),
                )
                .finally(() => setBusy(false))
            }}
          >
            {/* Both words share one cell, so the button keeps its width. */}
            <span className="files-armword">
              <span className={arming ? 'off' : ''}>END ALL</span>
              <span className={arming ? '' : 'off'}>CONFIRM</span>
            </span>
          </button>
          <button type="button" className="files-word files-list-btn silk" aria-expanded={list} onClick={() => setList((x) => !x)}>
            {list ? 'LIST ▾' : 'LIST ▸'}
          </button>
          <button type="button" className="files-word silk" title="Keep running and hide this group" onClick={() => void api().filesKeep(g.paneId)}>
            KEEP RUNNING
          </button>
        </div>
        {note ? <div className="files-left-note silk" role="status">{note}</div> : null}
        {list ? (
          <div className="files-left-detail">
            <div className="files-left-term" title={programs}>{programs}</div>
            {g.starters.map((s) => (
              <div key={s} className="files-left-term dim">
                <span className="files-left-k silk">STARTED BY </span>
                {s}
              </div>
            ))}
            {g.reasons.map((r) => (
              <div key={r} className="files-left-why">{REASON_LONG[r]}</div>
            ))}
            {all && more > 0 ? fold(true) : null}
            <div className="files-left-list" role="table" aria-label="The processes">
              <div className="files-left-row files-left-head silk" role="row">
                <span>PID</span>
                <span>PROGRAM</span>
                <span>AGE</span>
                <span>FILES</span>
              </div>
              {rows.map((x) => (
                <div key={x.pid} className="files-left-row" role="row">
                  <span className="files-left-pid">{x.pid}</span>
                  <span className="files-left-name" title={x.name}>{x.name}</span>
                  <span className="files-left-n silk">{ageWords(x.started, now)}</span>
                  <span className="files-left-n silk">{x.fds === null ? '—' : formatCount(x.fds)}</span>
                </div>
              ))}
            </div>
            {more > 0 ? fold(false) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export const filesRenderer: RendererFeature = {
  key: FILES_KEY,
  label: 'THE OPEN FILES WARNING',
  useFeature({ snap }): FeatureUi {
    const v = (snap.features[FILES_KEY] ?? null) as FilesView | null
    if (!v || v.max <= 0) return {}
    const byPane = new Map(v.leftovers.map((g) => [g.paneId, g]))
    // A leftover whose pane is no longer on the board: listed in the log's PANE CLOSED box.
    const gone = v.leftovers.filter((g) => !g.paneOpen || !paneName(snap, g.paneId))
    return {
      cardAlert: (paneId) => {
        const p = v.panes[paneId]
        if (!p?.climbing) return null
        return <ClimbReading p={p} label={paneName(snap, paneId)} level={v.level} />
      },
      questAttention: (paneId) => {
        // CLOSED PANES' PROCESSES, with the quests closed panes left (the log's PANE CLOSED box), each naming its pane.
        if (paneId === ORPHAN_DETACHED) {
          return gone.length > 0 ? gone.map((g) => (
            <div key={g.paneId}>
              <Leftovers g={g} label={g.paneLabel} />
              <div className="qowner files-gone-tag">
                <span className="qpane"><b>{slotOf(g.paneLabel)}</b>{nameOf(g.paneLabel) ? <span className="qpane-n">{nameOf(g.paneLabel)}</span> : null}</span>
              </div>
            </div>
          )) : null
        }
        const g = byPane.get(paneId)
        const label = paneName(snap, paneId)
        return g && label && !gone.includes(g) ? <Leftovers g={g} label={label} /> : null
      },
      // One for each pane's processes, however many: END ALL is one decision.
      questAttentionCount: (paneId) => {
        if (paneId === ORPHAN_DETACHED) return gone.length
        const g = byPane.get(paneId)
        return g && paneName(snap, paneId) && !gone.includes(g) ? 1 : 0
      },
    }
  },
}
