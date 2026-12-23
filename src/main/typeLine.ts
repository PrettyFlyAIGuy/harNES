/**
 * A LINE harNES TYPES ON ITS OWN, AND ITS RETURN. Nobody asked for
 * it at this moment, so nothing about the pane may be guessed: Return answers
 * whatever is on the screen, and sends whatever is in the box. The rules are
 * core/cast's, as for a cast, and stricter where a cast has a person behind it.
 *
 *   BEFORE THE LINE   the picture is of all the pane has printed, nothing asks,
 *                     and its prompt box is in sight, empty or holding only
 *                     what the agent itself suggests (`nobodys`).
 *   BEFORE RETURN     the same picture, nothing asks, no key was pressed there
 *                     since, and the box holds this line and nothing else.
 *
 * Otherwise no Return, now or later. THE LINE IS THEN LEFT WHERE IT IS: taking
 * it out means pressing keys too, into a question or into what somebody has
 * begun to write. Found alone in the box the next time, it only needs its Return.
 */

import { atQuestion, isAsking } from '@core/cast'
import { boxHoldsOnly, composerState } from '@core/composer'

/** The pause between the paste and the first look, as the Summons relay has. */
export const SUBMIT_DELAY_MS = 180
/** How long the line may take to show in the box. */
export const SHOW_MS = 3_000
const LOOK_MS = 60

/** The pane now: read afresh at every look. */
export interface LinePane {
  agentId: string
  screen: string | null | undefined
  /** Its card says HELP. */
  help: boolean
  /** Something typed there has not been sent. */
  draft: boolean
  /** Changes with every key its owner presses there (Pane.ownerInputs, lastPromptAt). */
  keys: string
}

export interface LineDeps {
  pane(): LinePane | null
  /** Main's picture is of all the pane has printed so far. */
  current(): boolean
  write(data: string): boolean
  sleep?(ms: number): Promise<void>
  /** Whatever stands in its box, no key or paste put it there (main/box). */
  nobodys?(): boolean
  /** Said just before the first key goes in. */
  begins?(): void
}

export type LineWhy = 'gone' | 'unseen' | 'asking' | 'draft' | 'box' | 'typing' | 'not-shown'
/** `left`: the line is in the box, unsent. */
export type LineResult = { sent: true } | { sent: false; why: LineWhy; left: boolean }

export async function typeLine(deps: LineDeps, text: string): Promise<LineResult> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const no = (why: LineWhy, left: boolean): LineResult => ({ sent: false, why, left })

  const p = deps.pane()
  if (!p) return no('gone', false)
  if (!deps.current()) return no('unseen', false)
  if (isAsking(p)) return no('asking', false)
  if (p.draft) return no('draft', false)
  const waiting = boxHoldsOnly(p.agentId, p.screen, text)
  const box = composerState(p.agentId, p.screen)
  if (!waiting && box !== 'empty' && !(box === 'text' && deps.nobodys?.())) return no('box', false)
  deps.begins?.()
  if (!waiting && !deps.write(`\u001b[200~${text}\u001b[201~`)) return no('gone', false)

  for (let waited = SUBMIT_DELAY_MS; ; waited += LOOK_MS) {
    await sleep(waited === SUBMIT_DELAY_MS ? SUBMIT_DELAY_MS : LOOK_MS)
    // FROM HERE TO THE RETURN NOTHING WAITS: what is looked at is what is answered.
    const now = deps.pane()
    if (!now) return no('gone', false)
    if (now.keys !== p.keys || now.draft) return no('typing', true)
    const alone = boxHoldsOnly(now.agentId, now.screen, text)
    if (now.help || (!alone && atQuestion(now.screen))) return no('asking', true)
    if (alone && deps.current()) return deps.write('\r') ? { sent: true } : no('gone', false)
    if (waited >= SHOW_MS) return no('not-shown', true)
  }
}
