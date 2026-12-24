/** Agents cut off in the middle of a turn: what is saved of them, and what the board says at the next start (core/cutOff). */
import { railStatus } from '@core/cardStatus'
import { chatEnd, cutOffOf, needsChat, CUT_OFF_CARDS, type ChatEnd, type CutOff } from '@core/cutOff'
import type { PersistedLayout, PersistedPane } from '@core/layout'
import { parseJsonl } from '@core/transcript'
import { DEFAULT_AGENT_ID } from '../agents'
import { livePidFiles, sessionsDirFor } from './claudePidFiles'
import { transcriptPathsFor } from './layout'
import { log } from './log'
import type { Pane } from './panes'
import { profileDir } from './profiles'
import { readTail } from './watcher'

/** Its agent is in a turn of its own, and its card says WORKING. */
export const midTurn = (p: { kind: Pane['kind']; running: Pane['running']; agent: Pick<Pane['agent'], 'status'>; triaged: Pick<Pane['triaged'], 'status'> }, parked: boolean): boolean =>
  (p.kind === 'agent' || Boolean(p.running)) && p.agent.status === 'working' && railStatus({ status: p.triaged.status, standby: parked }) === 'working'

/**
 * What a board saved now says of it. `resumes`: the chat it will be opened on again. After a /clear the pane is on another one
 * than that: which of them was cut off could not be told, so nothing is noted.
 */
export function savedTurn(p: Pane, parked: boolean, resumes: string | null): Pick<PersistedPane, 'midTurn' | 'cutOff'> {
  const on = p.claudePid?.sessionId ?? p.binding?.sessionId ?? p.adoptedId ?? p.id
  return on !== resumes ? {} : { ...(midTurn(p, parked) ? { midTurn: true as const } : {}), ...(p.cutOff ? { cutOff: { ...p.cutOff } } : {}) }
}

export interface CutOffDeps {
  /** How this pane's chat ends, read before its agent is started again and adds to it. Null: nothing to go by. */
  end(p: PersistedPane): Promise<ChatEnd | null>
  /** Is another program on this chat now, or could that not be told? */
  held(p: PersistedPane): Promise<boolean>
  limitMs?: number
}

/** No start waits longer than this for its chats, all together: a login on a drive that does not answer says nothing. */
export const CUT_OFF_READ_MS = 2_000

export const cutOffDeps: CutOffDeps = {
  async end(p) {
    for (const file of transcriptPathsFor(p)) {
      const text = await readTail(file)
      // Its last line torn: that may have been the end of the turn.
      if (text && !text.endsWith('\n')) return null
      const end = chatEnd(parseJsonl(text))
      if (end) return end
    }
    return null
  },
  async held(p) {
    const { files, unread } = await livePidFiles(sessionsDirFor(p.account ? profileDir(p.account) : null))
    return unread.length > 0 || files.some((f) => f.sessionId === (p.resumeId ?? p.id))
  },
}

/**
 * WHO WAS CUT OFF, for the panes of a saved board. Claude Code's chats only: no other agent's record is read for this yet,
 * so of those nothing is said. One whose chat is gone starts a new one, and has nothing to go on with.
 */
export async function cutOffPanes(layout: Pick<PersistedLayout, 'panes' | 'run'>, deps: CutOffDeps = cutOffDeps): Promise<Map<string, CutOff>> {
  const ask = layout.panes.filter((p) => (p.agentId ?? DEFAULT_AGENT_ID) === 'claude' && p.resumeId !== null && (p.binding?.sessionId ?? p.resumeId ?? p.id) === (p.resumeId ?? p.id) && needsChat(p, layout.run))
  const out = new Map<string, CutOff>()
  if (ask.length === 0) return out
  let over = false
  // One file at a time of each login: a drive that hangs holds one of the few readers there are, not all of them.
  const read = async (login: string | null): Promise<void> => {
    for (const p of ask) {
      if (over) return
      if (p.account !== login) continue
      const cut = await Promise.all([deps.end(p), deps.held(p)]).then(([end, held]) => (held ? undefined : cutOffOf(p, layout.run, end)), () => undefined)
      if (cut && !over) out.set(p.id, cut)
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([Promise.all([...new Set(ask.map((p) => p.account))].map(read)), new Promise((r) => { timer = setTimeout(r, deps.limitMs ?? CUT_OFF_READ_MS) })])
  clearTimeout(timer)
  over = true
  // A NEW QUIT REPLACES WHAT THE ONES BEFORE IT LEFT: they do not add up.
  const news = ask.filter((p) => p.midTurn && out.has(p.id))
  if (news.length > 0) for (const p of ask) if (!p.midTurn) out.delete(p.id)
  if (news.length > CUT_OFF_CARDS) for (const p of news) out.get(p.id)!.many = true
  if (news.length) log.info('cut-off', { n: news.length, closed: layout.run?.closedAt !== undefined })
  return out
}
