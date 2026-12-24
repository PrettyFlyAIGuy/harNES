/**
 * The board as the window sees it, and as the next launch will find it.
 *
 * Every function here is a projection: panes in, plain data out. No Electron and
 * no module state, so each can be tested with a pane built by hand.
 */

import { failureWords } from '@core/turnFailure'
import { branchTags } from '@core/branch'
import { hpFromContext } from '@core/context'
import { contestedPanes } from '@core/projects'
import { peekLine, peekTimer } from '@core/status'
import { knownModel, originalModel } from '@core/runsOn'
import { railOrder } from '@core/stage'
import { fallbackTitle, projectSlug } from '@core/transcript'
import type { PersistedPane } from '@core/layout'
import type { Session, Terminal } from '@shared/types'
import type { MercWork } from '@core/subagents'
import { savedTurn } from './cutOff'
import { bindingIsGuess, couldNotRun, resumableShell, type Pane } from './panes'
import { getAdapter } from '../agents'
import { accessBadge } from './startReport'

export interface BoardInput {
  panes: Iterable<Pane>
  /** Is this pane restored and waiting to be opened? See core/standby. */
  parked: (id: string) => boolean
  /** Panes sharing a folder by design, which the contested warning must skip. */
  contestedExempt: ReadonlySet<string>
  /** Verification hook: report this context percentage for every pane. */
  forcedContextPct?: number
  /** What an agent launched on AUTO runs, as it said this run (main/models auto.model); null when unknown. */
  autoModel?: (agentId: string) => string | null
  /**
   * The pane's work in the quest revision this snapshot publishes (main/revision).
   * Null or absent: the status tick's own count.
   */
  work?: (paneId: string) => MercWork | null
  /** The pane's first full read of its quest history is still going. */
  readingHistory?: (paneId: string) => boolean
}

/**
 * The model a pane was launched on, for its chip before any turn: its launch
 * choice, or on AUTO what the agent itself defaults to. Null when neither is
 * known - an unknown default is left blank, never guessed.
 */
export function launchModel(
  model: string | null | undefined,
  agentId: string,
  autoModel?: (agentId: string) => string | null,
): string | null {
  return originalModel(model, null) ?? knownModel(autoModel?.(agentId) ?? null)
}

export function buildSessions(input: BoardInput): Session[] {
  const out: Session[] = []
  const all = [...input.panes]
  // Computed once for the whole board rather than per card: the question is
  // about the set, not about any one pane.
  const contested = contestedPanes(
    all.filter((p) => p.kind === 'agent' || p.running).map((p) => ({ id: p.id, cwd: p.cwd })),
    input.contestedExempt,
  )
  const branches = branchTags(
    all.filter((p) => !p.demo && (p.kind === 'agent' || p.running)).map((p) => ({ id: p.id, project: fallbackTitle(p.cwd), branch: p.branch })),
  )
  for (const pane of all) {
    // A terminal is not a party member - unless an agent is running in it, in
    // which case it is one for exactly as long as that lasts. It leaves by this
    // door and comes back through buildTerminals, which is why nothing
    // downstream needs to know either kind exists.
    if (pane.kind === 'shell' && !pane.running) continue
    if (pane.demo) {
      const d = pane.demo
      out.push({
        id: pane.id,
        slot: pane.slot,
        title: d.title,
        aiTitle: d.aiTitle ?? null,
        cwd: d.cwd,
        projectSlug: projectSlug(d.cwd),
        model: d.model,
        effort: d.effort ?? null,
        status: d.status,
        needsReason: d.needsReason,
        statusSince: pane.statusSince,
        // Through the real function, so the gauge cannot disagree with the app.
        context: d.contextUnknown
          ? { ...hpFromContext(260_000, 1_000_000, true), windowUnknown: true }
          : hpFromContext(Math.round(200_000 * (1 - d.ctxPct / 100)), 200_000, false),
        mercs: d.mercs,
        ...(d.readingHistory ? { readingHistory: true } : {}),
        // Stated, like every other demo value: the last line of its screen.
        peek: peekLine(d.screen.join('\n')),
        peekTimer: peekTimer(d.screen.join('\n')),
        contested: contested.has(pane.id),
        railPinned: pane.railPinned,
        label: pane.label,
        lastPromptAt: pane.lastPromptAt,
        configDir: null,
        ...(d.branch ? { branch: d.branch } : {}),
        ...(d.account ? { account: d.account } : {}),
        archetype: pane.archetype,
        randomClass: pane.randomClass,
        // What the demo says it started on; the same as its model unless stated.
        originalModel: d.startModel ?? d.model,
        agentId: pane.agentId,
        kind: 'agent',
        ports: d.ports ?? [],
        ...(d.standby ? { standby: true } : {}),
      })
      continue
    }
    const reading = pane.lastReading
    // Read, never computed: see Pane.triaged. The status tick owns this.
    const triaged = pane.triaged
    out.push({
      id: pane.id,
      slot: pane.slot,
      // THE PROJECT NAMES THE CARD, and the conversation rides beside it. The
      // agent's title used to win outright, so a console opened on `minnows`
      // renamed itself the moment the talk turned - see Session.title.
      title: fallbackTitle(pane.cwd),
      aiTitle: reading?.title ?? null,
      cwd: pane.cwd,
      projectSlug: pane.watcher?.projectSlug ?? projectSlug(pane.cwd),
      model: reading?.model ?? null,
      // What the record says it ran at; before any turn, what it was launched with.
      effort: reading?.effort ?? pane.effort ?? null,
      status: triaged.status,
      needsReason: triaged.needsReason,
      statusSince: pane.statusSince,
      agentStatus: pane.agent.status,
      work: input.work?.(pane.id) ?? pane.work,
      ...(input.readingHistory?.(pane.id) ? { readingHistory: true, hasPast: [pane.watcher, ...(pane.retired ?? [])].some((w) => w?.hasPast?.() === true) } : {}),
      context: Number.isFinite(input.forcedContextPct)
        ? hpFromContext(Math.round(200_000 * (1 - (input.forcedContextPct as number) / 100)), 200_000, false)
        : reading && reading.contextUsed !== null
          ? reading.contextWindowUnknown
            // Held more than the default window, and nothing measured its own: no guessed percentage.
            ? { ...hpFromContext(reading.contextUsed, reading.contextWindow, true), windowUnknown: true }
            : hpFromContext(reading.contextUsed, reading.contextWindow, reading.contextInferred)
          : null,
      mercs: reading?.mercs ?? [],
      // Off the pane's own rendered screen, which main already holds for the
      // status scan - so this costs a scan of a string it was given anyway.
      // A turn that died says what happened instead: its screen ends on whatever came before.
      peek: couldNotRun(pane) ? pane.notStarted!.say : pane.failure && triaged.status === 'needs-you' ? failureWords(pane.failure, Date.now()) : peekLine(pane.buffer),
      peekTimer: peekTimer(pane.buffer),
      contested: contested.has(pane.id),
      access: accessBadge(pane, all),
      ...(pane.copyFailed ? { copyFailed: true } : {}),
      railPinned: pane.railPinned,
      label: pane.label,
      lastPromptAt: pane.lastPromptAt,
      lastActivityAt: pane.lastActivityAt,
      branch: branches.get(pane.id) ?? null,
      configDir: pane.configDir,
      account: pane.account,
      archetype: pane.archetype,
      randomClass: pane.randomClass,
      originalModel: originalModel(pane.model, pane.firstModel),
      launchModel: launchModel(pane.model, pane.agentId, input.autoModel),
      agentId: pane.agentId,
      kind: 'agent',
      ports: pane.ports,
      // One that could not run says FAILED, not STANDBY: opening it is not all it needs.
      standby: input.parked(pane.id) && !couldNotRun(pane),
      ...(pane.notStarted ? { notStarted: pane.notStarted } : {}),
      ...(pane.lostChat?.say ? { lostChat: pane.lostChat.say } : {}),
      ...(pane.cutOff ? { cutOff: { at: pane.cutOff.at, ...(pane.cutOff.seen ? {} : { news: pane.cutOff.many ? 'line' as const : 'card' as const }) } } : {}),
    })
  }
  // Pinned first, then manual order. Never by status.
  return railOrder(out)
}

/**
 * The plain shells, in their own list.
 *
 * Their status is deliberately POORER than a session's. The triage a party
 * member gets - blocked on a question, failed, finished while you looked away -
 * is a set of claims about an agent's turn, and a shell has no turns: "command
 * not found" is a Tuesday in a terminal, not an alert, and a prompt sitting
 * there waiting is what a shell IS. So a terminal reports the one thing that is
 * actually true of it - whether something is printing - and never asks for you.
 */
export function buildTerminals(panes: Iterable<Pane>, now: number): Terminal[] {
  const out: Terminal[] = []
  for (const pane of panes) {
    if (pane.kind !== 'shell' || pane.running) continue
    out.push({
      id: pane.id,
      // THE PANE'S OWN SLOT, not a second series counted here. A terminal sits
      // in the rail beside the party now, so its number has to be the one the
      // rail orders by - a private T-numbering would put two different panes
      // on the same seat.
      slot: pane.slot,
      // The directory IS the title. A shell has no session to name itself after.
      title: fallbackTitle(pane.cwd),
      railPinned: pane.railPinned,
      label: pane.label,
      lastPromptAt: pane.lastPromptAt,
      aiTitle: null,
      cwd: pane.cwd,
      status: pane.rhythm.isWorking(now) ? 'working' : 'idle',
      needsReason: null,
      kind: 'shell',
      ports: pane.ports,
      // Its past helpers, under it until cleared or closed (main/reading endedReading).
      ...(pane.lastReading?.mercs.length ? { mercs: pane.lastReading.mercs } : {}),
    })
  }
  return out
}

/**
 * WHICH CONVERSATION A RESTORE RESUMES, when it is not the pane id: a promoted
 * shell's adopted session, or the one a pane restored from a promoted shell
 * resumed. A session only guessed (core/binding proof 'heuristic') is saved as
 * null: the pane comes back parked and starts fresh, never resuming a guess.
 */
function resumeOf(p: Pane, started: (p: Pane) => boolean): { resumeId?: string | null } {
  // NOT YET STARTED, or started with no conversation to show for it:
  // a launch that threw or quit at once has named a conversation that does
  // not exist, and is not saved as one to resume.
  // One that lost its chat keeps the old id till then: quit before it was used, it comes back and says so again.
  if (p.unstartedFresh && !(p.adoptedId && p.adoptedId !== p.id && started(p))) {
    if (p.lostChat?.id) return p.lostChat.id === p.id ? {} : { resumeId: p.lostChat.id }
    return { resumeId: null }
  }
  const session = p.adoptedId
  // AN AGENT TYPED INTO A TERMINAL, no chat of its own known. Codex: saved as every Codex pane is, it starts a new one.
  if (!session && p.kind === 'shell') return getAdapter(p.agentId).identity === 'assign' ? { resumeId: null } : {}
  if (!session || (p.kind === 'agent' && session === p.id)) return {}
  return { resumeId: bindingIsGuess(p) ? null : session }
}

/** What it was in the middle of (main/cutOff), of the chat it will be opened on. */
const cutOffFields = (p: Pane, r: { resumeId?: string | null }, parked: boolean) => savedTurn(p, parked, r.resumeId === undefined ? p.id : r.resumeId)

/**
 * The panes worth bringing back next launch, in seat order. `started` says
 * whether a guessed pane's new conversation really exists (main/layout
 * freshConversationExists); without it, none is believed.
 */
export function layoutPanes(panes: Iterable<Pane>, started: (p: Pane) => boolean = () => false, parked: (id: string) => boolean = () => false): PersistedPane[] {
  return [...panes]
    // A demo pane restored into a real board would be a lie that outlived its
    // session, so it is never written.
    //
    // A SHELL is written only while an agent is in front of it. The pane comes
    // back as the session you left, or, when that is not known, in its seat
    // with a word about it (resumeOf). A shell with nothing but
    // scrollback in it is still never written: restoring one would hand you an
    // empty prompt in place of the pane you remember.
    .filter((p) => !p.demo && (p.kind !== 'shell' || resumableShell(p)))
    .sort((a, b) => a.slot - b.slot)
    .map((p) => ({
      // ONE PANE ID, saved and restored. A promoted shell is named by
      // harNES and by the agent separately. It was saved under the agent's
      // name, while the stage, every feature's state and the quest marks kept
      // harNES's: on restart the selected seat moved and its work came back
      // DETACHED. The pane id is saved as it is; the conversation to resume
      // goes beside it, and only when it was verified (resumeOf).
      id: p.id,
      ...resumeOf(p, started),
      ...cutOffFields(p, resumeOf(p, started), parked(p.id)),
      cwd: p.cwd, account: p.account, slot: p.slot, railPinned: p.railPinned,
      label: p.label, lastPromptAt: p.lastPromptAt, lastActivityAt: p.lastActivityAt,
      ...(p.diedAt ? { diedAt: p.diedAt } : {}),
      archetype: p.archetype, randomClass: p.randomClass, firstModel: p.firstModel ?? null, agentId: p.agentId, model: p.model, effort: p.effort ?? null,
      caps: p.caps,
      // Only once it has moved: an unmoved launched pane is its own id, generation 0.
      ...(p.binding?.sessionId && (p.binding.generation > 0 || p.binding.sessionId !== p.id) ? { binding: { sessionId: p.binding.sessionId, generation: p.binding.generation } } : {}),
    }))
}
