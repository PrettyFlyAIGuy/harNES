import { useEffect, useState } from 'react'
import type { ReviewPlan, ReviewPreview } from '../handoff'
import { BRIEF_LIMIT, FOCUS_LIMIT } from '../handoff'
import type { SummonApi } from '../ipc'
import type { WatchView } from '../watch'

export type Choice = ReviewPlan['mode'] | 'custom'
export const reviewMode = (working: boolean, state: ReviewPreview['state']): Choice =>
  working || state !== 'finished' ? 'watch' : 'review'

/** What somebody typed that closing would lose. Emptying a field is not a loss, nor is the text it opened with. */
export function draftChanged(brief: string | null, shown: string, focus: string): boolean {
  return (brief !== null && brief.trim() !== '' && brief !== shown) || focus.trim() !== ''
}

/**
 * CURRENT TASK, edited. Null is AUTO, the text harNES worked out. It came back
 * the moment the field was emptied, in the way of whoever was about to write
 * their own; now an empty field stays empty until it is left.
 */
export function nextBrief(text: string, when: 'typing' | 'left'): string | null {
  return when === 'left' && text.trim() === '' ? null : text
}

/** The button that starts it, named for what will be looked at. */
export function goLabel(mode: Choice, state: ReviewPreview['state'] | undefined, busy: boolean): string {
  if (busy) return 'SUMMONING\u2026'
  if (mode === 'custom') return 'LINK PARTNER'
  if (mode === 'watch') return 'SUMMON AND WATCH'
  return state === 'finished' ? 'REVIEW LAST REPLY' : 'REVIEW NEXT REPLY'
}

/** Only invoked with the picker open. Changing panes drops its previous preview. */
export function usePreview(id: string, working: boolean) {
  const [preview, setPreview] = useState<ReviewPreview | null>(null)
  const [error, setError] = useState(false)
  const [choice, choose] = useState<Choice | null>(null)
  const [wasWorking] = useState(working)
  const [brief, edit] = useState<string | null>(null)
  const [focus, setFocus] = useState('')
  useEffect(() => {
    let live = true
    if (!id) return
    const api = window.harnes as unknown as SummonApi
    api.summonPreview(id).then(p => { if (live) setPreview(p) })
      .catch(() => { if (live) { setError(true); choose('custom') } })
    return () => { live = false }
  }, [id])
  const mode = choice ?? reviewMode(wasWorking, preview?.state ?? 'empty')
  const plan: ReviewPlan | undefined = mode === 'custom' ? undefined :
    { mode, focus, auto: brief === null, brief: brief ?? preview?.brief ?? '' }
  return { mode, choose, preview, error, plan, edit, setFocus, changed: draftChanged(brief, preview?.brief ?? '', focus) }
}

export function ReviewSetup({ setup, reviewer }: { setup: ReturnType<typeof usePreview>; reviewer: string }) {
  const { mode, choose, preview, error, plan, edit, setFocus } = setup
  return <>
    <div className="sm-row sm-modes" role="group" aria-label="Review mode">
      {(['watch', 'review', 'custom'] as const).map(key =>
        <button type="button" key={key} aria-pressed={mode === key} disabled={error && key !== 'custom'}
          onClick={() => choose(key)} className={'shelf-btn' + (mode === key ? ' on' : '')}>
          {key === 'watch' ? 'WATCH' : key === 'review' ? 'REVIEW ONCE' : 'CUSTOM QUEST'}
        </button>)}
    </div>
    {error && <div role="alert" className="sm-hint">Couldn’t read this session. You can still link a partner and write a quest.</div>}
    {!plan ? <div className="sm-hint">Link the pair now. Write a task and an optional check in the Quest Log, then press START for a build, review and fix cycle.</div>
    : !preview ? <div role="status" className="sm-hint">Reading recent work…</div>
    : <>
      <div className="sm-hint" aria-live="polite">
        {mode === 'watch'
          ? preview.state === 'empty' ? 'Watch starts with your first prompt. QA then reviews each completed reply, using your agent allowance until you stop it.'
          : 'QA catches up now, then reviews each completed reply, using your agent allowance until you stop it. Findings go back to DEV.'
          : preview.state === 'finished' ? 'QA checks the latest reply once. Findings stay in the Quest Log.'
          : 'QA checks the next completed reply once. Findings stay in the Quest Log.'}
      </div>
      <label className="pq-field">
        <span className="sm-k">CURRENT TASK <b>{plan.auto ? 'AUTO' : 'EDITED'}</b></span>
        <textarea className="pq-input" rows={2} value={plan.brief} maxLength={BRIEF_LIMIT} onChange={e=>edit(nextBrief(e.target.value, 'typing'))}
          onBlur={e=>{ if (!plan.auto) edit(nextBrief(e.target.value, 'left')) }}
          placeholder={preview.state === 'empty' ? 'Waiting for your first prompt' : 'Review the latest work in this folder'} />
      </label>
      <label className="pq-field">
        <span className="sm-k">REVIEW FOCUS <span>OPTIONAL</span></span>
        <input className="pq-input" value={plan.focus} maxLength={FOCUS_LIMIT} onChange={e=>setFocus(e.target.value)}
          placeholder="e.g. Check for missing customer instructions" />
      </label>
      {preview.reply && (preview.state === 'finished' || mode === 'watch') && <details className="sm-excerpt">
        <summary>{preview.state === 'finished' ? 'Preview latest reply' : 'Preview progress excerpt'}</summary><div className="pq-v">{preview.reply}</div>
      </details>}
      <div className="sm-hint sm-disclosure">
        {reviewer} can read this folder and receives {plan.auto ? 'task excerpts' : 'your edited brief'}, focus, {mode === 'watch' ? 'progress and reply excerpts' : 'a reply excerpt'} and changed file names. Each review uses your agent allowance.
      </div>
    </>}
  </>
}

export function BriefPanel({ w, onSave }: { w: WatchView; onSave?: (brief: string, focus: string) => void }) {
  const [draft, setDraft] = useState<{brief: string; focus: string} | null>(null)
  const h = w.handoff!
  if (!draft) return <div className="pq-field">
    <div className="sm-row pq-brief-head">
      <span className="pq-k">{h.auto ? 'AUTO BRIEF' : 'BRIEF'}</span>
      {onSave && !w.wrapping && (h.mode === 'watch' || !w.inFlight) &&
        <button type="button" className="railbtn" onClick={()=>setDraft({brief:w.task, focus:h.focus})}>EDIT</button>}
    </div>
    <div className="pq-v">{w.task || 'Send your first prompt to DEV.'}</div>
    {h.focus && <div className="pq-v"><span className="pq-k">FOCUS </span>{h.focus}</div>}
  </div>
  return <div className="pq-field">
    <label className="pq-field"><span className="pq-k">BRIEF</span>
      <textarea className="pq-input" rows={3} value={draft.brief} maxLength={BRIEF_LIMIT}
        onChange={e=>setDraft({...draft,brief:e.target.value})}/></label>
    <label className="pq-field"><span className="pq-k">REVIEW FOCUS</span>
      <input className="pq-input" value={draft.focus} maxLength={FOCUS_LIMIT} onChange={e=>setDraft({...draft,focus:e.target.value})}/></label>
    <div className="sm-hint">Applies to the next review. Clear the brief to follow your prompts again.</div>
    <div className="sm-row">
      <button type="button" className="railbtn primary" onClick={()=>{onSave?.(draft.brief, draft.focus);setDraft(null)}}>SAVE</button>
      <button type="button" className="railbtn" onClick={()=>setDraft(null)}>CANCEL</button>
    </div>
  </div>
}
