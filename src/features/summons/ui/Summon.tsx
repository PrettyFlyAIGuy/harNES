/**
 * Summons, on screen. See features/summons/core.ts for the rules and main/party.ts
 * for the relay; this file only draws what the snapshot says.
 *
 * FOUR PLACES, ONE OBJECT. A duo is a bracket in the rail, a chip on the
 * ledger, a card in the quest log and a stamp inside each terminal, all in the
 * same violet, so SUMMON A reads as one thing wherever you meet it. The controls
 * follow the app's own grammar: a box on the ledger like EJECT, a shelf of
 * harnesses like the cartridge drawer, a window in the quest log like every
 * other quest group, and two presses for anything that cannot be undone.
 *
 * Removable: this file, the three optional props it hangs on, and a block in
 * the stylesheet. Everything is gated on the SUMMONS setting upstream.
 */

import { modelButton } from '@core/loadBar'
import { modelWords } from '@core/runsOn'
import { useEffect, useRef, useState, type Ref } from 'react'
import { BriefPanel, ReviewSetup, goLabel, usePreview } from './ReviewSetup'
import { Part } from '../../../renderer/components/Part'
import { useDiscard } from '../../../renderer/components/DiscardAsk'
import type { ReviewPlan } from '../handoff'
import { createPortal } from 'react-dom'
import { ADAPTERS, getAdapter } from '../../../agents'
import { MAX_ROUNDS, PIPS, isActive, outcomeOf, phaseLabel, questPip, type SummonView } from '../core'
import { watchStatus, type WatchView } from '../watch'
import type { SummonRole } from '../core'
import type { Session } from '@shared/types'
import { HarnessMark } from '../../../renderer/components/HarnessMark'
import { CmdKey } from '../../../renderer/components/CmdKey'
import { AUTO, effortChoices, modelChoices, type ModelCatalog, type PartnerChoice } from '@core/models'

/** The stylesheet defines `--lc` per letter; every party element wears its class. */
export function sigilClass(label: string): string {
  return `sg-${label}`
}

function roleOf(party: SummonView, paneId: string): SummonRole | null {
  return party.members.find((m) => m.paneId === paneId)?.role ?? null
}

function partnerOf(party: SummonView, paneId: string): string | null {
  return party.members.find((m) => m.paneId !== paneId)?.paneId ?? null
}

function agentOf(sessions: readonly Session[], paneId: string | null): string | null {
  return (paneId ? sessions.find((x) => x.id === paneId)?.agentId : null) ?? null
}

/** An agent by the word people call it: CLAUDE, not CLAUDE CODE. */
export function agentShort(agentId: string): string {
  return getAdapter(agentId).label.split(/\s+/)[0]!.toUpperCase()
}

/**
 * WHO A MEMBER IS, BY PROJECT AND AGENT. The labels said `P11 DEV` and
 * `P12 CODEX QA`, and a P-number is shown nowhere but a pane's own title bar,
 * so it named the pane in a code the reader had to look up. The project and the
 * agent are what the rail card already says. The project is left out when it
 * is the other member's too - a summon is always in the same folder, so the
 * second mention would only repeat the first: DEV FERN-LAMPKEEPERS (CLAUDE),
 * QA CODEX.
 */
export function memberName(
  sessions: readonly Session[],
  paneId: string | null,
  otherId: string | null = null,
): { project: string | null; agent: string } {
  const s = paneId ? sessions.find((x) => x.id === paneId) : null
  if (!s) return { project: null, agent: '?' }
  const other = otherId ? sessions.find((x) => x.id === otherId) : null
  const project = s.title ? s.title.toUpperCase() : null
  return {
    project: other && other.title === s.title ? null : project,
    agent: agentShort(s.agentId),
  }
}

/** The same, as one line of text: `FERN-LAMPKEEPERS (CLAUDE)`, or `CODEX`. */
export function memberText(n: { project: string | null; agent: string }): string {
  return n.project ? `${n.project} (${n.agent})` : n.agent
}

/**
 * A member's name, drawn: the project truncates with an ellipsis, the agent
 * never does, so the line keeps to one row at any width and still says which
 * harness it is.
 */
function MemberName({ name }: { name: { project: string | null; agent: string } }) {
  return name.project ? (
    <span className="sm-member" title={memberText(name)}>
      <span className="sm-proj">{name.project}</span>
      <span className="sm-agent">({name.agent})</span>
    </span>
  ) : (
    <span className="sm-member" title={name.agent}><span className="sm-agent">{name.agent}</span></span>
  )
}

/**
 * WHAT DISMISS CLOSES: the summoned pane, which is the duo's QA (summonAdd
 * makes the asking pane DEV and the newcomer QA). `busy` says why closing it
 * deserves a second press - its agent is mid-turn, or work it started is still
 * running - or null when one press is enough.
 */
export function dismissTarget(
  party: SummonView,
  sessions: readonly Session[],
): { paneId: string; agent: string; busy: string | null } | null {
  const paneId = party.members.find((m) => m.role === 'reviewer')?.paneId ?? null
  const s = paneId ? sessions.find((x) => x.id === paneId) : null
  if (!s || !paneId) return null
  const agent = agentShort(s.agentId)
  const busy =
    (s.agentStatus ?? s.status) === 'working' ? `${agent} is still working`
    : s.status === 'working' ? `${agent} still has work running`
    : null
  return { paneId, agent, busy }
}

/**
 * DEV and QA: the two words a developer reads without being told. The first
 * cut said IMPL and REV, which needed explaining the first time anyone saw
 * them - and a tag you have to ask about is not doing its job.
 */
const ROLE_SHORT: Record<SummonRole, string> = { implementer: 'DEV', reviewer: 'QA' }
/** What each tag means, for its tooltip. */
const ROLE_HINT: Record<SummonRole, string> = {
  implementer: 'DEV - does the work and changes the code',
  // Not "read-only": that is true of Codex and not of Claude Code (AgentAdapter readOnlyWords).
  reviewer: 'QA - checks the work against the task',
}

/**
 * A WORD AND ITS ARMED FORM, IN ONE WIDTH: UNLINK and UNLINK?, DISMISS and
 * DISMISS?. Both are laid in one cell and the one not showing is hidden, so
 * the button is as wide as the longer either way and the second press lands
 * where the first did. It used to grow into DISMISS? PRESS AGAIN and move its
 * own edge out from under the pointer.
 */
function ArmWord({ word, armed }: { word: string; armed: boolean }) {
  return (
    <span className="sm-armword">
      <span aria-hidden={armed} className={armed ? 'off' : ''}>{word}</span>
      <span aria-hidden={!armed} className={armed ? '' : 'off'}>{word}?</span>
    </span>
  )
}

/** Two presses; the first disarms after four seconds. Shared by UNLINK and DISMISS wherever they appear. */
function useArmed(): [boolean, () => boolean] {
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4_000)
    return () => clearTimeout(t)
  }, [armed])
  return [armed, () => {
    if (armed) {
      setArmed(false)
      return true
    }
    setArmed(true)
    return false
  }]
}

/* ------------------------------------------------------------ SUMMON <AGENT> */

/** The ledger button's words: SUMMON and the harness it would bring in, or SUMMON alone when there is none. */
export function summonLabel(agentLabel: string | null): string {
  return agentLabel ? `SUMMON ${agentLabel.toUpperCase()}` : 'SUMMON'
}

export function SummonButton({
  pane,
  onAdd,
  catalog,
  remembered,
  missing,
}: {
  pane: Session
  /** Agents not on this Mac at all (AppSnapshot.startMissing). */
  missing?: Record<string, boolean>
  onAdd: (agentId: string, choice: PartnerChoice, plan?: ReviewPlan) => Promise<unknown>
  /** What each agent says it can run. See core/models. */
  catalog: ModelCatalog
  /** The MODEL and EFFORT chosen last time, per agent. */
  remembered: Record<string, PartnerChoice>
}) {
  const [open, setOpen] = useState(false)
  // ALWAYS THE OTHER HARNESS: Claude summons Codex, Codex summons Claude. With
  // two agents installed there is nothing to choose, so the picker shows the
  // answer; only a third adapter would put a choice back - and never this
  // pane's own harness (main refuses that too).
  const others = ADAPTERS.filter((a) => a.id !== pane.agentId)
  const [chosen, setPick] = useState<string | null>(null)
  const pick = others.some((a) => a.id === chosen) ? chosen! : ((others.find((a) => missing?.[a.id] !== true) ?? others[0])?.id ?? null)
  /** Said on the button: the window behind it could only fail. */
  const absent = pick !== null && missing?.[pick] === true
  const [busy, setBusy] = useState(false)
  const hostRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  /**
   * MODEL AND EFFORT, from the agent's own list. The window opens on what you
   * chose last time for this agent, so a reviewer you always run on `high` is
   * set once - and AUTO, the agent's own config, until you choose.
   */
  const [model, setModel] = useState(AUTO)
  const [effort, setEffort] = useState(AUTO)

  useEffect(() => {
    if (!open) return
    hostRef.current?.focus()
    // The list may have moved since the last read; main skips it if not.
    void window.harnes.refreshModels()
  }, [open])
  useEffect(() => {
    if (!open || !pick) return
    setModel(remembered[pick]?.model ?? AUTO)
    setEffort(remembered[pick]?.effort ?? AUTO)
    // Only on opening or changing harness: the remembered choice is where the
    // window starts, not something that should snap back while you choose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pick])

  const models = pick ? modelChoices(catalog, pick, getAdapter(pick).models) : [AUTO]
  // A remembered model the list does not carry today stays offered: a list
  // that failed to load is not evidence the model is gone.
  if (!models.includes(model)) models.push(model)
  const efforts = pick ? effortChoices(catalog, pick, model) : [AUTO]
  // An effort this model does not take falls back to AUTO rather than
  // launching with a level the agent would refuse.
  const shownEffort = efforts.includes(effort) ? effort : AUTO

  const [problem, setProblem] = useState(false)
  const link = async (plan?: ReviewPlan) => {
    if (busy || !pick) return
    setBusy(true)
    try {
      setProblem(false)
      const result = await onAdd(pick, { model, effort: shownEffort }, plan)
      if (result) setOpen(false)
      else setProblem(true)
    } catch {
      setProblem(true)
    } finally {
      setBusy(false)
    }
  }

  // SUMMON, NAMING WHO. It said ADD TO PARTY, and PARTY is the left column: the
  // button brings in a second agent to check this pane's work, which everything
  // else (the SUMMON tag on the cards, the setting, the booklet) calls a summon.
  const verb = summonLabel(pick ? getAdapter(pick).label : null)
  return (
    <span className="sm-anchor">
      <button
        ref={buttonRef}
        type="button"
        className="stage-eject"
        onClick={() => { setProblem(false); setOpen((o) => !o) }}
        title={absent ? `${getAdapter(pick!).label} isn’t installed on this Mac. Install it, and it can check this pane’s work.` : pick ? `${verb}: check this pane's work. This pane is DEV, ${getAdapter(pick).label} is QA. Summons is in ALPHA.` : 'No other agent to summon'}
        aria-label={absent ? `${verb}, not installed` : verb}
        disabled={!pick || absent}
      >
        {/* For the host's one-row ledger, as a narrow pane runs out of room:
            .ledger-tag (ALPHA) goes first, then .ledger-long (the harness's
            name, leaving SUMMON), then the whole button. The full label stays
            in the tooltip and the aria-label. */}
        {pick ? (
          <>
            SUMMON<span className="ledger-long"> {getAdapter(pick).label.toUpperCase()}</span>
          </>
        ) : (
          verb
        )}{' '}
        <span className="sm-alpha ledger-tag">{absent ? 'NOT INSTALLED' : 'ALPHA'}</span>
      </button>
      {/* A COMMAND WINDOW OVER THE BOARD, like CONFIG - not a popover under the
          button. It used to be drawn right here, inside the stage's header, and
          .overlay (inset: 0) filled the nearest positioned box - the stage -
          whose notched frame clipped its top away: the window began at EFFORT
          and read as a dropdown. So it goes, by portal, into the board itself
          (.body, where CONFIG's overlay lives) and covers and dims all of it. */}
      {open && createPortal(
        <Part as="screen" name="summons.window" what="SUMMON" onStopped={() => setOpen(false)}>
        <SummonWindow
          key={pane.id}
          problem={problem}
          verb={verb}
          pane={pane}
          others={others.map((a) => ({ id: a.id, label: a.label }))}
          pick={pick}
          onPick={setPick}
          models={models}
          model={model}
          onModel={setModel}
          efforts={efforts}
          effort={shownEffort}
          onEffort={setEffort}
          catalog={catalog}
          busy={busy}
          onLink={plan => void link(plan)}
          onClose={() => setOpen(false)}
          hostRef={hostRef}
        />
        </Part>,
        boardOf(buttonRef.current),
      )}
    </span>
  )
}

/** The board: the box CONFIG's overlay fills. Outside the app (a test), the page. */
function boardOf(el: HTMLElement | null): HTMLElement {
  return (el?.closest('.body') as HTMLElement | null) ?? document.querySelector<HTMLElement>('.app > .body') ?? document.body
}

/**
 * THE SUMMON WINDOW ITSELF: the overlay and the command window in it, with no
 * state of its own. SummonButton holds the choices and portals this onto the
 * board; a test can draw it straight.
 */
export function SummonWindow({
  verb, pane, others, pick, onPick, models, model, onModel, efforts, effort, onEffort,
  catalog, busy, onLink, onClose, hostRef, problem,
}: {
  verb: string
  pane: Session
  others: readonly { id: string; label: string }[]
  pick: string | null
  onPick: (id: string) => void
  models: readonly string[]
  model: string
  onModel: (m: string) => void
  efforts: readonly string[]
  effort: string
  onEffort: (e: string) => void
  catalog: ModelCatalog
  busy: boolean
  onLink: (plan?: ReviewPlan) => void
  problem?: boolean
  onClose: () => void
  hostRef?: Ref<HTMLDivElement>
}) {
  const setup = usePreview(pane.id, (pane.agentStatus ?? pane.status) === 'working')
  // EVERY WAY OUT asks first when a task or a focus was typed: ESC, ⌘W (sent here as ESC), a press outside, CANCEL.
  const { leave, ask } = useDiscard(setup.changed, onClose)
  const ready = !busy && (!setup.plan || !!setup.preview)
  const auto = pick ? catalog[pick]?.auto : undefined
  const limits = pick ? getAdapter(pick).readOnlyWords : undefined
  return (
    <div className="overlay" onMouseDown={leave}>
      <div
        className="sm-picker"
        role="dialog"
        aria-label={verb.charAt(0) + verb.slice(1).toLowerCase()}
        tabIndex={-1}
        ref={hostRef}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // THE KEYBOARD IS THIS WINDOW'S, as it is CHATS': no board shortcut
          // hears what is typed here. (Tab stays inside every window: renderer/keyboard.)
          e.stopPropagation()
          if (e.key === 'Escape') {
            e.preventDefault()
            leave()
          }
          if (e.key === 'Enter' && e.target === e.currentTarget && ready) {
            e.preventDefault()
            onLink(setup.plan)
          }
        }}
      >
        {/* A TITLE ROW, like CONFIG's, so it reads as a window and not as a
            menu hanging off the button: the verb in CONFIG's type, then which
            pane is asking. */}
        <div className="cfg-head sm-head">
          <span className="cfg-title silk">{verb}</span>
          <span className="sm-alpha">ALPHA</span>
        </div>
        <span className="sm-k sm-for">FOR {memberText(memberName([pane], pane.id))}</span>
        {others.length > 1 && (
          <>
            <span className="sm-k">AGENT</span>
            <div className="sm-row">
              {others.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`shelf-btn ${pick === a.id ? 'on' : ''}`}
                  onClick={() => onPick(a.id)}
                  title={`Review with ${a.label}`}
                >
                  <HarnessMark agentId={a.id} size={12} />
                  {a.label}
                </button>
              ))}
            </div>
          </>
        )}
        <span className="sm-k">MODEL</span>
        <div className="sm-row">
          {models.map((m) => (
            <button
              key={m}
              type="button"
              className={`shelf-btn ${model === m ? 'on' : ''}`}
              onClick={() => onModel(m)}
              title={
                m === AUTO
                  ? `Whatever ${pick ? getAdapter(pick).label : 'the agent'} is configured to use${auto?.model ? ` - ${modelWords(auto.model)} today` : ''}`
                  : (pick && catalog[pick]?.models.find((x) => x.id === m)?.label) || m
              }
            >
              {modelButton(m)}
            </button>
          ))}
        </div>
        {/* Shown only when the agent said which levels it takes. A row of
            AUTO alone would be a choice with nothing to choose. */}
        {efforts.length > 1 && (
          <>
            <span className="sm-k">EFFORT</span>
            <div className="sm-row">
              {efforts.map((e) => (
                <button
                  key={e}
                  type="button"
                  className={`shelf-btn ${effort === e ? 'on' : ''}`}
                  onClick={() => onEffort(e)}
                >
                  {e.toUpperCase()}
                </button>
              ))}
            </div>
          </>
        )}
        {/* WHAT AUTO WILL ACTUALLY DO, said where it is chosen. A config
            that runs every reviewer on low effort was invisible from
            here, and that is the setting that decides how hard QA looks. */}
        {auto && (auto.model || auto.effort) && (model === AUTO || effort === AUTO) ? (
          <div className="sm-hint">
            AUTO uses {pick ? getAdapter(pick).label : 'the agent'}’s own setting:{' '}
            {[modelWords(auto.model), auto.effort ? `${auto.effort} effort` : null].filter(Boolean).join(', ')}.
          </div>
        ) : null}
        <span className="sm-k" title={limits?.detail}>ROLES / {limits?.label ?? 'QA'}</span>
        <div className="sm-preview">
          {/* By project and agent, as the quest card names them: the
              P-number is on the pane's own title bar and nowhere else. */}
          <span className="sm-preview-k">DEV:</span>
          <span className="sm-pane"><HarnessMark agentId={pane.agentId} size={11} /><MemberName name={memberName([pane], pane.id)} /></span>
          <span className="sm-arrow">→</span>
          <span className="sm-preview-k">QA:</span>
          {pick ? <span className="sm-pane"><HarnessMark agentId={pick} size={11} /><span className="sm-agent">{agentShort(pick)}</span></span> : null}
        </div>
        <ReviewSetup setup={setup} reviewer={pick ? agentShort(pick) : 'QA'} />
        {problem && <div className="sm-hint" role="alert">Couldn’t open the partner. Check the folder and agent setup, then retry.</div>}
        <div className="sm-row sm-foot">
          <button type="button" className="railbtn primary sm-go" onClick={() => onLink(setup.plan)} disabled={!ready}>
            {goLabel(setup.mode, setup.preview?.state, busy)}
          </button>
          <button type="button" className="railbtn sm-go" onClick={leave}>CANCEL <span className="hk">ESC</span></button>
        </div>
      </div>
      {ask}
    </div>
  )
}

/* -------------------------------------------------------------- the chip */

/** `SUMMON A · DEV → P2 · BUILD · RND 1/2 · 3 MSGS`, on the ledger of both members. */
export function SummonChip({ party, paneId, sessions }: { party: SummonView; paneId: string; sessions: readonly Session[] }) {
  const role = roleOf(party, paneId)
  const partnerId = partnerOf(party, paneId)
  // THE PARTNER BY ITS AGENT: DEV → CODEX, not DEV → P12. The mark is there
  // too; the word says it for anyone who does not know the marks yet.
  const partner = memberName(sessions, partnerId).agent
  const partnerAgent = agentOf(sessions, partnerId)
  const msgs = party.messages.length
  // .ledger-long: what the host's one-row ledger drops from the chip in a
  // narrow pane (the word SUMMON, the status, the reason, the message count).
  // The letter, the role, the partner and the round stay.
  const parts: React.ReactNode[] = [<span key="l"><span className="sm-word ledger-long">SUMMON </span>{party.label}</span>]
  const once = party.watch?.handoff?.mode === 'review'
  const tone = once && party.watch?.reviewed ? party.watch.lastVerdict === 'approve' ? 'ok' : ''
    : party.phase === 'approved' ? 'ok' : party.phase === 'stopped' ? 'bad' : ''

  if (party.phase === 'approved' || party.phase === 'stopped') {
    // THE ROUND NEVER GIVES WAY: the phase and the reason truncate first.
    parts.push(<span key="p" className="sm-status">{once && party.watch?.reviewed ? "REVIEWED" : phaseLabel(party)}</span>)
    if (party.phase === 'stopped' && party.stopReason) parts.push(<span key="r" className="sm-reason sm-status ledger-long">{party.stopReason}</span>)
    if (!party.watch) parts.push(<span key="n" className="sm-rnd">RND <b>{party.round}</b>/{MAX_ROUNDS}</span>)
  } else if (role) {
    parts.push(
      <span key="r"><b>{ROLE_SHORT[role]}</b> {role === 'implementer' ? '→' : '←'} {partnerAgent ? <HarnessMark agentId={partnerAgent} size={11} /> : null}{partner}</span>,
    )
    const waiting =
      party.held ? `WAITING FOR ${memberName(sessions, party.held.paneId).agent}`
      : party.phase === 'watching' && party.watch ? watchStatus(party.watch)
      : (role === 'reviewer' && (party.phase === 'building' || party.phase === 'checking')) ? (party.round === 0 ? 'WAITING FOR REPORT' : 'WAITING FOR FIX')
      : (role === 'implementer' && party.phase === 'reviewing') ? 'WAITING FOR REVIEW'
      : null
    parts.push(<span key="p" className="sm-status ledger-long">{waiting ?? phaseLabel(party)}</span>)
    if (party.quest && party.phase !== 'linked' && party.phase !== 'watching') {
      parts.push(<span key="n" className="sm-rnd">RND <b>{party.round}</b>/{MAX_ROUNDS}</span>)
      if (msgs > 0) parts.push(<span key="m" className="sm-msgs ledger-long"><b>{msgs}</b> MSGS</span>)
    }
  }
  return <span className={`summonchip ${sigilClass(party.label)} ${tone}`} title={party.watch?.task || party.quest?.task || 'See the Quest Log for review options'}>{parts}</span>
}

/* ---------------------------------------------------------- the controls */

/**
 * UNLINK AND DISMISS, the two ways out of a duo, with one press-logic each so
 * the ledger and the quest card cannot drift apart.
 *
 *  - UNLINK stops the relay and keeps both panes. Two presses: the quest and
 *    its rounds end, and there is no relinking a duo.
 *  - DISMISS unlinks and closes the summoned pane (QA) through the same path
 *    EJECT takes. One press while that pane is quiet; two, saying why, while
 *    its agent is working or work it started is still running.
 *
 * DISMISS only unlinked, and the owner then ejected the Codex pane by hand
 * after every summon: "dismiss" reads as "send it away".
 */
function useExits(target: { agent: string; busy: string | null } | null, onUnlink: () => void, onDismiss: () => void) {
  const [unlinkArmed, pressUnlink] = useArmed()
  const [dismissArmed, pressDismiss] = useArmed()
  const busy = target?.busy ?? null
  const agent = target?.agent ?? 'the partner'
  return {
    unlinkArmed,
    dismissArmed,
    unlink: () => { if (pressUnlink()) onUnlink() },
    dismiss: () => { if (!target) return; if (!busy || dismissArmed || pressDismiss()) onDismiss() },
    unlinkTitle: unlinkArmed ? 'Press again to unlink. The relay stops; both panes stay.' : 'Unlink: the relay stops, both panes stay. Press twice.',
    dismissTitle: !target ? 'No summoned pane to close'
      : dismissArmed ? `${busy ?? `${agent} is busy`}. Press again to unlink and close the ${agent} pane anyway.`
      : busy ? `Unlink and close the ${agent} pane. ${busy}, so it asks twice.`
      : `Unlink and close the ${agent} pane, the way EJECT does.`,
  }
}

export function SummonActions({
  party, paneId, target, onSend, onStop, onUnlink, onDismiss,
}: {
  party: SummonView
  paneId: string
  /** What DISMISS closes. See dismissTarget. */
  target: { agent: string; busy: string | null } | null
  onSend: () => void
  onStop: () => void
  onUnlink: () => void
  onDismiss: () => void
}) {
  const x = useExits(target, onUnlink, onDismiss)
  const active = isActive(party)
  /** The narrowest form folds UNLINK and DISMISS into one menu button. */
  const [menu, setMenu] = useState(false)
  const menuRef = useRef<HTMLSpanElement | null>(null)
  useEffect(() => {
    if (!menu) return
    const away = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }
    document.addEventListener('mousedown', away, true)
    window.addEventListener('keydown', esc, true)
    return () => {
      document.removeEventListener('mousedown', away, true)
      window.removeEventListener('keydown', esc, true)
    }
  }, [menu])

  const unlinkBtn = (cls = '') => (
    <button
      type="button"
      className={`stage-eject sm-btn ${x.unlinkArmed ? 'armed' : ''} ${cls}`}
      onClick={x.unlink}
      title={x.unlinkTitle}
      aria-label={x.unlinkArmed ? 'Confirm: unlink the duo' : 'Unlink the duo (press twice)'}
    >
      <ArmWord word="UNLINK" armed={x.unlinkArmed} />
    </button>
  )
  const dismissBtn = (cls = '') => (
    <button
      type="button"
      className={`stage-eject sm-btn ${x.dismissArmed ? 'armed' : ''} ${cls}`}
      onClick={x.dismiss}
      title={x.dismissTitle}
      aria-label={x.dismissArmed ? `Confirm: dismiss ${target?.agent ?? 'the partner'}` : `Dismiss ${target?.agent ?? 'the partner'}: unlink and close its pane`}
      disabled={!target}
    >
      <ArmWord word="DISMISS" armed={x.dismissArmed} />
    </button>
  )

  const sendBtn = (full: boolean) => (
    <button
      type="button"
      className="stage-eject sm-btn"
      onClick={onSend}
      title="Relay this pane's last reply to its partner, stamped (⌘L)"
      aria-label="Send to partner (⌘L)"
      disabled={!roleOf(party, paneId)}
    >
      {/* ⌘L SEND ▶ in full; ▶ alone from the short form on, so UNLINK and
          DISMISS keep their words in a pane of ordinary width. In the menu it
          always has its words. */}
      {full ? <><span className="hk"><CmdKey />L</span>SEND▶</> : <><span className="hk ledger-long"><CmdKey />L</span><span className="ledger-long">SEND</span>▶</>}
    </button>
  )
  const stopBtn = () => (
    <button type="button" className="stage-eject sm-btn sm-stop" onClick={onStop} title="Stop the relay now. One press." aria-label="Stop the relay">
      STOP
    </button>
  )

  return (
    // LIVE CONTROLS FOR A RUNNING PAIR: data-ledger-keep tells the host's
    // one-row ledger never to hide them. As a pane narrows, SEND's words go
    // first (.ledger-long: ⌘L SEND ▶ to ▶), then the pane's name shortens, and
    // last the whole row (.ledger-short) folds into ONE menu button, `A ▾`
    // (.ledger-tiny), holding SEND, STOP, UNLINK and DISMISS. One button is
    // narrower than the ▶ and ✕ the glyph form drew before UNLINK existed, so a
    // second exit never costs the narrowest pane anything. ONE ROW at every
    // width; nothing here may wrap (see core/ledgerFit).
    <span className={`sm-actions ${sigilClass(party.label)}`} data-ledger-keep>
      <span className="ledger-short sm-exits">
        {sendBtn(false)}
        {active && stopBtn()}
        {unlinkBtn()}
        {dismissBtn()}
      </span>
      <span className="ledger-tiny">
        <span className="sm-more" ref={menuRef}>
          <button
            type="button"
            className={`stage-eject sm-btn ${menu || x.unlinkArmed || x.dismissArmed ? 'on' : ''}`}
            onClick={() => setMenu((m) => !m)}
            title={`SUMMON ${party.label}: SEND, ${active ? 'STOP, ' : ''}UNLINK, DISMISS`}
            aria-label={`Summon ${party.label} controls`}
            aria-haspopup="menu"
            aria-expanded={menu}
          >
            {party.label} ▾
          </button>
          {menu && (
            <span className="sm-more-list" role="menu">
              {sendBtn(true)}
              {active && stopBtn()}
              {unlinkBtn()}
              {dismissBtn()}
            </span>
          )}
        </span>
      </span>
    </span>
  )
}

/* -------------------------------------------------------------- the rail */

export function SummonBadge({ party, paneId }: { party: SummonView; paneId: string }) {
  const role = roleOf(party, paneId)
  if (!role) return null
  return (
    <span className={`sm-role ${role === 'implementer' ? 'impl' : ''} ${sigilClass(party.label)}`} title={ROLE_HINT[role]}>
      {ROLE_SHORT[role]}
    </span>
  )
}

/**
 * THE DUO ROW: a card's role in its duo, and who is on the other end.
 *
 * ITS OWN ROW. The role tag used to sit in the meta row beside the harness
 * mark, the class, the account and the status, and in a 312px card that
 * crowded the class and account down to "B… @T…". A duo member is the one card
 * with something extra to say, so it gets the extra row - and spends it on the
 * one fact the tag alone never said: which pane is its partner.
 */
export function SummonRow({ party, paneId, sessions }: { party: SummonView; paneId: string; sessions: readonly Session[] }) {
  const role = roleOf(party, paneId)
  if (!role) return null
  const partner = partnerOf(party, paneId)
  const partnerAgent = agentOf(sessions, partner)
  return (
    <span className={`pcard-duo ${sigilClass(party.label)}`}>
      <SummonBadge party={party} paneId={paneId} />
      <span className="pcard-duo-partner" title={role === 'implementer' ? 'Reviewed by' : 'Reviewing'}>
        {role === 'implementer' ? '→' : '←'} {partnerAgent ? <HarnessMark agentId={partnerAgent} size={11} /> : null}
        {memberText(memberName(sessions, partner, paneId))}
      </span>
    </span>
  )
}

/* -------------------------------------------------------- the quest card */

/** Reviews per hour the card offers for WATCH; OFF (no cap) is the default. */
const CAPS = [null, 4, 8, 12, 20, 30] as const

/** The token figure is context growth, not spend: said on the label. */
function k(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}K` : `${n}`
}

/**
 * WATCH ON THE CARD: where it stands, how much it has looked at, what is still
 * open, and the last thing the reviewer said. Also drawn after a watch has
 * stopped, so the last completed review stays visible.
 */
function WatchPanel({ party, w, live, onCap }: { party: SummonView; w: WatchView; live: boolean; onCap: (n: number | null) => void }) {
  const tokens = outcomeOf(party).tokens
  return (
    <div className="pq-watch">
      {live ? <div className="pq-wstatus" role="status">{watchStatus(w)}</div> : null}
      <div className="pq-outcome">
        <div className="pq-o"><span className="pq-k">TURNS</span><span className="pq-n">{w.turns}</span></div>
        <div className="pq-o"><span className="pq-k">REVIEWED</span><span className="pq-n">{w.reviewed}</span></div>
        <div className="pq-o"><span className="pq-k">PENDING</span><span className="pq-n">{w.pendingCount}</span></div>
        <div className="pq-o"><span className="pq-k">OPEN</span><span className="pq-n link">{w.open.length}</span></div>
        <div className="pq-o" title="How far both members' context grew while watching. It measures context growth, not what was spent."><span className="pq-k">CTX GROWTH</span><span className="pq-n warn">{k(tokens)}</span></div>
        <div className="pq-o"><span className="pq-k">LAST</span><span className={`pq-n ${w.lastVerdict === 'approve' ? 'ok' : w.lastVerdict === 'findings' ? 'link' : ''}`}>{w.lastVerdict === 'approve' ? 'OK' : w.lastVerdict === 'findings' ? 'FIX' : w.lastVerdict === 'unreadable' ? '?' : '--'}</span></div>
      </div>
      {w.lastSummary ? <div className="pq-v pq-wlast">{w.lastSummary}</div> : null}
      {w.open.length > 0 ? (
        <div className="pq-wopen">
          <div className="pq-k">OPEN FINDINGS</div>
          {w.open.map((f, i) => <div key={i} className={'pq-wfind' + (w.handoff ? ' full' : '')} title={f.text}><b>{f.batch}</b> {f.text}</div>)}
        </div>
      ) : null}
      {live && w.handoff?.mode !== 'review' ? (
        <label className="pq-wcap" title="Hold reviews back past this many an hour. OFF reviews every turn.">
          <span className="pq-k">MAX REVIEWS PER HOUR</span>
          <select className="pq-input" value={w.maxPerHour ?? ''} onChange={(e) => onCap(e.target.value ? Number(e.target.value) : null)}>
            {CAPS.map((c) => <option key={c ?? 'off'} value={c ?? ''}>{c ?? 'OFF'}</option>)}
          </select>
        </label>
      ) : null}
    </div>
  )
}

function duration(ms: number | null): string {
  if (ms === null) return '--'
  const m = Math.round(ms / 60_000)
  if (m < 1) return `${Math.round(ms / 1000)}s`
  if (m < 60) return `${m}m`
  return `${Math.floor(m / 60)}h ${m % 60}m`
}

export function SummonQuestCard({
  party, sessions, taskHint, onSetQuest, onStart, onStop, onUnlink, onDismiss, onWatch, onWrapUp, onWatchCap, onEditBrief,
}: {
  party: SummonView
  sessions: readonly Session[]
  /** The empty TASK box's hint, by the duo's agents (core taskHint). */
  taskHint?: string
  onSetQuest: (task: string, check: string) => void
  onStart: () => void
  onStop: () => void
  onUnlink: () => void
  onDismiss: () => void
  /** WATCH: review every implementer turn against the TASK until STOP. */
  onWatch?: (plan?: ReviewPlan) => void
  onEditBrief?: (brief: string, focus: string) => void
  onWrapUp?: () => void
  onWatchCap?: (perHour: number | null) => void
}) {
  const [task, setTask] = useState(party.quest?.task ?? '')
  const [check, setCheck] = useState(party.quest?.check ?? '')
  // The record wins when it changes under the card - another window, a restore.
  useEffect(() => {
    setTask(party.quest?.task ?? '')
    setCheck(party.quest?.check ?? '')
  }, [party.id, party.quest?.task, party.quest?.check])
  const x = useExits(dismissTarget(party, sessions), onUnlink, onDismiss)

  const active = isActive(party)
  const ended = party.phase === 'approved' || party.phase === 'stopped'
  const impl = party.members.find((m) => m.role === 'implementer')?.paneId ?? null
  const rev = party.members.find((m) => m.role === 'reviewer')?.paneId ?? null
  const pip = questPip(party)
  const outcome = outcomeOf(party)
  const once = party.watch?.handoff?.mode === 'review'
  const reviewed = once && ended && !!party.watch?.reviewed
  const tone = reviewed ? party.watch?.lastVerdict === 'approve' ? 'ok' : 'link'
    : party.phase === 'approved' ? 'ok' : party.phase === 'stopped' ? 'bad' : 'link'
  const canStart = !active && task.trim().length > 0
  const watching = party.phase === 'watching'
  // The watch this card ran last, kept on the card after it stops.
  const w = party.watch && party.startedAt !== null && party.watch.startedAt === party.startedAt ? party.watch : null
  const wasWatch = ended && w !== null
  const waitingFor = party.held ? memberName(sessions, party.held.paneId).agent : null
  const [custom, setCustom] = useState(!!party.quest || !party.watch?.handoff)
  const [focus, setFocus] = useState('')
  const review = (mode: ReviewPlan['mode']) => {
    if (!active) onWatch?.({ mode, brief: '', focus, auto: true })
  }
  const wrap = watching && !once && onWrapUp

  const commit = () => onSetQuest(task, check)
  const start = () => {
    if (!canStart) return
    onSetQuest(task, check)
    onStart()
  }

  return (
    <div className={`qgroup pq ${sigilClass(party.label)}`}>
      {/* THE NAME, ALPHA, AND WHERE IT STANDS - nothing else. The head also
          carried `P1 ⇄ P2`, which the DEV and QA lines right under it already
          say in full, and in a 300px column it cost the head its own name:
          "SUMMON A" wrapped to two lines and the pairing was cut to "P7 ⇄ …". */}
      <div className={`qgroup-head silk pq-head ${tone}`}>
        <span className="pq-title">SUMMON {party.label}<span className="sm-alpha">ALPHA</span></span>
        <span className="qgroup-n">{reviewed ? 'REVIEWED' : once && watching ? 'REVIEW' : ended || watching ? phaseLabel(party) : `RND ${party.round}/${MAX_ROUNDS}`}</span>
      </div>
      <div className="pq-body">
        <div className="pq-who">
          {/* DEV: FERN-LAMPKEEPERS (CLAUDE) / QA: CODEX. By project and
              agent: it said P11 DEV and P12 CODEX QA, and a P-number is shown
              nowhere but the pane's own title bar. One row each; the project
              truncates, the role and the agent never do. */}
          <span className="pq-member"><b>{ROLE_SHORT.implementer}:</b>{agentOf(sessions, impl) ? <HarnessMark agentId={agentOf(sessions, impl)!} size={12} /> : null}<MemberName name={memberName(sessions, impl)} /></span>
          <span className="pq-member"><b>{ROLE_SHORT.reviewer}:</b>{agentOf(sessions, rev) ? <HarnessMark agentId={agentOf(sessions, rev)!} size={12} /> : null}<MemberName name={memberName(sessions, rev, impl)} /></span>
        </div>

        {reviewed && w?.handoff && <BriefPanel w={w} />}
        {active && w?.handoff ? <BriefPanel w={w} onSave={onEditBrief} /> : active ? (
          <>
            <div><div className="pq-k">TASK</div><div className="pq-v">{party.quest?.task}</div></div>
            {party.quest?.check && !watching ? <div><div className="pq-k">CHECK</div><div className="pq-v cmd">{party.quest.check}</div></div> : null}
          </>
        ) : (
          <>
            {onWatch && <div className="sm-row">
              <button type="button" className="railbtn" aria-pressed={!custom} onClick={()=>setCustom(false)}>AUTO</button>
              <button type="button" className="railbtn" aria-pressed={custom} onClick={()=>setCustom(true)}>CUSTOM QUEST</button>
            </div>}
            {custom || !onWatch ? <>
            <label className="pq-field">
              <span className="pq-k">TASK</span>
              <textarea
                className="pq-input"
                rows={3}
                value={task}
                placeholder={taskHint ?? 'What the duo should do, in your words.'}
                onChange={(e) => setTask(e.target.value)}
                onBlur={commit}
              />
            </label>
            <label className="pq-field">
              <span className="pq-k">CHECK</span>
              <input
                className="pq-input cmd"
                value={check}
                placeholder="A command with an exit code, e.g. npm test"
                onChange={(e) => setCheck(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => { if (e.key === 'Enter') start() }}
              />
            </label>
            </> : <>
              <label className="pq-field"><span className="pq-k">REVIEW FOCUS (OPTIONAL)</span>
                <input className="pq-input" value={focus} maxLength={240} placeholder="What should QA check?" onChange={e=>setFocus(e.target.value)} />
              </label>
              <div className="sm-hint">Shares task, progress and reply excerpts plus changed file names with QA. WATCH uses your allowance on each review until STOP.</div>
            </>}
          </>
        )}

        {/* WAITING FOR CLAUDE: a message is held until its pane can take it,
            with no give-up. It says why, and waits until STOP. */}
        {waitingFor && party.held ? (
          <div className="pq-wait" title={`Held since ${new Date(party.held.since).toLocaleTimeString()}`}>
            <span className="pq-wait-k">WAITING FOR {waitingFor}</span>
            <span className="pq-wait-why">{party.held.reason}</span>
          </div>
        ) : null}

        {party.startedAt !== null && !watching && !wasWatch && pip.index >= 0 && (
          <div className="pq-pips">
            {PIPS.map((p, i) => (
              <span
                key={p}
                className={`pq-pip ${i < pip.index ? 'p-done' : ''} ${i === pip.index ? (pip.tone === 'ok' ? 'p-ok' : pip.tone === 'bad' ? 'p-bad' : 'p-now') : ''}`}
              >
                {p}
              </span>
            ))}
            {party.phase === 'stopped' ? <span className="pq-pip p-bad">STOPPED</span> : null}
          </div>
        )}

        {(watching || wasWatch) && w ? <WatchPanel party={party} w={w} live={watching} onCap={(n) => onWatchCap?.(n)} /> : null}

        {party.messages.length > 0 && (
          <div className="pq-feed">
            {party.messages.map((m) => (
              <div key={m.id} className="pq-msg" title={`${m.kind}\n${m.bytes} bytes\nvia ${m.via}`}>
                <span className="pq-who-chip">{m.from === 'host' || m.role === 'host' ? 'HOST' : ROLE_SHORT[m.role]}</span>
                <span className="pq-line"><b>{m.kind}</b> {m.summary}</span>
                <span className="pq-rnd">{m.round}</span>
              </div>
            ))}
            {active && !watching && <div className="pq-msg pending"><span className="pq-who-chip">{party.phase === 'reviewing' ? ROLE_SHORT.reviewer : party.phase === 'checking' ? 'HOST' : ROLE_SHORT.implementer}</span><span className="pq-line">{party.phase === 'reviewing' ? 'reviewing…' : party.phase === 'checking' ? 'running the check…' : party.round === 0 ? 'building…' : 'fixing…'}</span><span className="pq-rnd" /></div>}
          </div>
        )}

        {ended && (
          <>
            {(!reviewed || w?.lastVerdict === 'unreadable') && party.phase === 'stopped' && party.stopReason ? (
              <div><div className="pq-k">WHY</div><div className="pq-v">{party.stopReason}</div></div>
            ) : null}
            {!wasWatch && <div className="pq-outcome">
              <div className="pq-o"><span className="pq-k">ROUNDS</span><span className="pq-n">{outcome.rounds}</span></div>
              <div className="pq-o"><span className="pq-k">MESSAGES</span><span className="pq-n">{outcome.messages}</span></div>
              <div className="pq-o"><span className="pq-k">TIME</span><span className="pq-n">{duration(outcome.durationMs)}</span></div>
              <div className="pq-o"><span className="pq-k">FINDINGS</span><span className="pq-n link">{outcome.findings}</span></div>
              <div className="pq-o"><span className="pq-k">CONFIRMED</span><span className="pq-n ok">{outcome.confirmed}</span></div>
              <div className="pq-o" title="How far both members' context grew during the quest. It measures context growth, not what was spent."><span className="pq-k">CTX GROWTH</span><span className="pq-n warn">{k(outcome.tokens)}</span></div>
            </div>}
          </>
        )}

        {/* FOUR BUTTONS GO TWO BY TWO: what to do (START and WATCH, or WRAP UP
            and STOP) above the two ways out. Four in one row wrapped NEW QUEST
            and WRAP UP onto two lines and pushed DISMISS past the edge. */}
        <div className={`pq-acts ${(watching ? wrap : !active && onWatch) ? 'pq-acts2' : ''}`}>
          {active ? (
            <>
              {wrap ? (
                <button type="button" className="railbtn pq-btn primary" onClick={onWrapUp} disabled={party.watch?.wrapping} title="One final review of everything since the watch began, then stop">
                  {party.watch?.wrapping ? 'WRAPPING' : 'WRAP UP'}
                </button>
              ) : null}
              <button type="button" className="railbtn pq-btn stop" onClick={onStop} title="Stop the relay now">STOP</button>
            </>
          ) : !custom && onWatch ? (
            <>
              <button type="button" className="railbtn pq-btn primary" onClick={()=>review('watch')}>WATCH</button>
              <button type="button" className="railbtn pq-btn" onClick={()=>review('review')}>REVIEW ONCE</button>
            </>
          ) : (
            <>
              <button type="button" className="railbtn pq-btn primary" onClick={start} disabled={!canStart} title={canStart ? 'Brief both and begin' : 'Write a task first'}>
                {ended ? 'NEW QUEST' : 'START'}
              </button>
              {onWatch ? (
                <button type="button" className="railbtn pq-btn" onClick={() => { commit(); onWatch() }} disabled={!canStart} title={canStart ? 'QA reviews every turn DEV finishes against this task, until STOP' : 'Write a task first'}>
                  WATCH
                </button>
              ) : null}
            </>
          )}
          <button type="button" className={`railbtn pq-btn ${x.unlinkArmed ? 'danger armed' : ''}`} onClick={x.unlink} title={x.unlinkTitle}>
            <ArmWord word="UNLINK" armed={x.unlinkArmed} />
          </button>
          <button type="button" className={`railbtn pq-btn ${x.dismissArmed ? 'danger armed' : ''}`} onClick={x.dismiss} title={x.dismissTitle} disabled={!dismissTarget(party, sessions)}>
            <ArmWord word="DISMISS" armed={x.dismissArmed} />
          </button>
        </div>
      </div>
    </div>
  )
}
