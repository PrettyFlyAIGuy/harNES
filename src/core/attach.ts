/**
 * PUTTING A DROPPED FILE INTO A PANE, AND KNOWING THAT IT ARRIVED.
 *
 * A drop used to be written into the pane and forgotten. A pane on STANDBY has
 * no terminal to write to, a starting one throws away what it is sent, and one
 * that is asking takes it as an answer: all three lost the file and said
 * nothing. So main (main/attach) waits for the pane to be able to take it,
 * writes it, and looks at the pane's screen for it.
 *
 * NO CLIPBOARD. A picture is handed over as the PATH OF ITS FILE, IN A PASTE,
 * which is what a terminal does when a file is dragged onto it: the agent opens
 * the file itself and shows `[Image #1]`. It went by the clipboard and Ctrl-V
 * before, which took the owner's own clipboard, raced anything else that used
 * it, and gave each of several pictures 250 ms to be read.
 *
 * Pure: the screen is the rendered text main already holds (pane.buffer).
 */

import { escapePath } from './attachments'
import { atQuestion, type CastPane } from './cast'
import { composerState } from './composer'
import { stripAnsi } from './status'

/** A pane, as a drop sees it. `help` and the rest are core/cast's. */
export interface AttachPane extends CastPane {
  /** On STANDBY: its process has not been started. */
  parked: boolean
  /** Its agent opens a picture whose path is pasted. See agents/types attachesPictures. */
  pictures: boolean
}

/** Something to put on the pane's line. `picture`: the agent is expected to show it as an image. */
export interface AttachItem { path: string; picture: boolean }

/**
 * Why nothing may be written yet. `unseen`: no prompt box in sight, and no question either.
 * `settling`: Codex has drawn its box but not yet begun; until its status row is under it, a
 * picture's path stays a path (tested 2026-12-21, 0.179.0).
 */
export type AttachWait = 'asking' | 'starting' | 'unseen' | 'settling'

const lastWhere = (lines: readonly string[], is: (l: string, i: number) => boolean): number => {
  for (let i = lines.length - 1; i >= 0; i--) if (is(lines[i]!, i)) return i
  return -1
}
const RULE = /^[─━]{8,}/
/** The rule over the box. After /rename the session's name stands in it, and a long one leaves only the rule's end: `Rewrite the pricing pa… ─`. */
const BOX_TOP = /^[─━]{8,}|\S [─━]+$/
const OPTION = /^[❯›>▌]\s*\d+[.)]\s/
/**
 * Claude's prompt box, seen whole: a rule, `❯ ` and what is in it, a rule, and no
 * list of choices. Where it is drawn no question is: Claude puts one in its place.
 * Asked before the words are, so a reply that ends "do you want to proceed?" holds
 * nothing up; and further up than core/composer looks, so a long draft does not.
 */
function claudeBox(screen: string): boolean {
  const lines = stripAnsi(screen).split('\n').map((l) => l.trim()).filter(Boolean).slice(-60)
  const at = lastWhere(lines, (l, i) => /^[❯>](\s|$)/.test(l) && BOX_TOP.test(lines[i - 1] ?? ''))
  return at >= 0 && !lines.slice(at).some((l) => OPTION.test(l)) && lines.slice(at + 1).some((l) => RULE.test(l))
}

/** The last caret on the screen stands at a numbered choice: a list is up, however long it is below. */
function listUp(screen: string): boolean {
  const lines = stripAnsi(screen).split('\n').map((l) => l.trim())
  const at = lastWhere(lines, (l) => /^[❯›](\s|$)/.test(l))
  return at >= 0 && OPTION.test(lines[at]!)
}

/** Codex keeps what was sent on the screen with the caret of its box: "› 1. do this" up there is a message, not a list. */
const withoutOldLists = (screen: string): string => stripAnsi(screen).split('\n').filter((l) => !OPTION.test(l.trim())).join('\n')

/** Codex's first screen, with its box up and no row under it that names the model and folder. */
function codexSettling(screen: string): boolean {
  const lines = stripAnsi(screen).split('\n').map((l) => l.trim()).filter(Boolean)
  const at = lastWhere(lines, (l) => /^›/.test(l))
  return lines.some((l) => /OpenAI Codex \(v/.test(l)) && !lines.slice(at + 1).some((l) => / · /.test(l))
}

export function attachWait(p: AttachPane): AttachWait | null {
  const screen = p.screen ?? ''
  if (p.parked || !screen.trim()) return 'starting'
  if (!p.agent) return null
  if (p.agentId === 'claude' && claudeBox(screen)) return null
  if (listUp(screen)) return 'asking'
  const seen = p.agentId === 'codex' ? withoutOldLists(screen) : screen
  if (atQuestion(seen)) return 'asking'
  // HELP on the card is not a reason by itself: "shall I go on?" is answered in the prompt box, picture and all.
  if (composerState(p.agentId, seen) !== 'none') return p.agentId === 'codex' && codexSettling(screen) ? 'settling' : null
  return p.help ? 'asking' : 'unseen'
}

/** Characters a terminal acts on instead of showing: a Return in a file's name would be a Return. */
// eslint-disable-next-line no-control-regex
export const unsafeName = (path: string): boolean => /[\u0000-\u001f\u007f-\u009f]/.test(path)

const PASTE = (s: string): string => `\u001b[200~${s}\u001b[201~`

/**
 * What is written, in order. Never a Return.
 * Pictures go to an agent as a paste. Everything else is typed, as Terminal.app
 * does: Claude Code marks a paste as text from somewhere else.
 */
export function attachWrites(items: readonly AttachItem[], pane: Pick<AttachPane, 'agent' | 'agentId' | 'pictures'>): string[] {
  const line = (list: readonly AttachItem[]) => list.map((i) => escapePath(i.path)).join(' ')
  const pictures = pane.agent && pane.pictures ? items.filter((i) => i.picture) : []
  const rest = items.filter((i) => !pictures.includes(i))
  const out: string[] = []
  if (rest.length > 0) out.push(pane.agentId === 'codex' && pane.agent ? PASTE(`${line(rest)} `) : `${line(rest)} `)
  // Claude Code joins pastes that come quickly, so all of them go in one; Codex opens a paste of one path.
  // The space keeps paths apart where they stay text.
  if (pane.agentId === 'codex') out.push(...pictures.map((p) => PASTE(`${line([p])} `)))
  else if (pictures.length > 0) out.push(PASTE(`${line(pictures)} `))
  return out
}

/** The words of a screen without what a box, a wrap or an escape adds. */
const bare = (s: string): string => s.replace(/[\s│┃|\\]/g, '')
const count = (hay: string, needle: string): number => (needle ? hay.split(needle).length - 1 : 0)
const tail = (screen: string | null | undefined): string => stripAnsi(screen ?? '').split('\n').slice(-60).join('\n')
/** Both agents fold a long paste to a mark. */
const FOLDED = /\[Pasted (?:text|content)\b/gi

function pictureMarks(screen: string): { ids: Set<string>; n: number } {
  const all = [...screen.matchAll(/\[Image\s*#(\d+)/g)].map((m) => m[1]!)
  return { ids: new Set(all), n: all.length }
}

/** The end of a path as a screen shows it. Enough to be this file, short enough to survive a cut line. */
const endOf = (path: string): string => bare(path).slice(-24)

/**
 * How many of these files the pane shows now that it did not show before.
 * A picture counts by its mark or by its path; two of the same file count twice.
 */
export function attachArrived(before: string | null | undefined, now: string | null | undefined, items: readonly AttachItem[]): number {
  const was = tail(before)
  const is = tail(now)
  if ((is.match(FOLDED)?.length ?? 0) > (was.match(FOLDED)?.length ?? 0)) return items.length
  const a = pictureMarks(was)
  const b = pictureMarks(is)
  // Claude Code numbers on through a session; Codex starts again at 1 for each message.
  const fresh = [...b.ids].filter((id) => !a.ids.has(id)).length
  let marks = Math.max(fresh, b.n - a.n, 0)
  const [bw, bi] = [bare(was), bare(is)]
  const spare = new Map<string, number>()
  let got = 0
  for (const item of items) {
    const end = endOf(item.path)
    if (!spare.has(end)) spare.set(end, count(bi, end) - count(bw, end))
    if ((spare.get(end) ?? 0) > 0) {
      spare.set(end, spare.get(end)! - 1)
      got += 1
    } else if (item.picture && marks > 0) {
      marks -= 1
      got += 1
    }
  }
  return got
}

/** What the prompt box holds, for "is it as it was": the last lines, without what moves by itself. */
export function sameBox(before: string | null | undefined, now: string | null | undefined, agentId: string): boolean {
  const box = (s: string | null | undefined): string | null => {
    const lines = tail(s).split('\n').map((l) => l.trim()).filter(Boolean)
    const at = lastWhere(lines, (l) => /^(?:│\s*)?[❯›>▌](\s|$)/.test(l))
    if (at < 0) return null
    // Codex draws no rule under its box, and a hint row there that changes: its first line has to do.
    if (agentId === 'codex') return lines[at]!
    const end = lines.findIndex((l, i) => i > at && (RULE.test(l) || /^╰/.test(l)))
    return lines.slice(at, end < 0 ? at + 1 : end).join('\n')
  }
  const was = box(before)
  return was !== null && was === box(now)
}

/** The files, as a note names them: the first by name, a long one cut in the middle, where neither its start nor its type is lost. */
export function dropNames(paths: readonly string[]): string {
  const first = [...(paths[0]?.split('/').filter(Boolean).at(-1) ?? 'the file')]
  const name = first.length > 34 ? `${first.slice(0, 18).join('')}…${first.slice(-14).join('')}` : first.join('')
  return paths.length > 1 ? `${name} and ${paths.length - 1} more` : name
}

export type AttachSay =
  | 'asking' | 'starting' | 'unseen' | 'settling' | 'stuck' | 'reading' | 'adding' | 'gone' | 'name' | 'closed' | 'gave-up' | 'not-shown'
  | 'no-file' | 'unread' | 'lost' | 'covered' | 'left'

/** `what`: the files, by dropNames. */
export function attachSays(why: AttachSay, name = 'That pane', what = 'the file'): string {
  switch (why) {
    case 'asking': return `${name} is waiting for an answer. Answer it, and I'll add ${what}.`
    case 'starting': case 'settling': return `${name} is still starting. I'll add ${what} when it's ready.`
    case 'unseen': return `${name} isn't at its prompt. I'll add ${what} when it is.`
    case 'stuck': return `Not added yet: ${what}. I can't see that ${name} is ready for it.`
    case 'reading': return `Getting ${what} ready for ${name}.`
    case 'adding': return `Adding ${what} to ${name}. It's slow to answer.`
    case 'gone': return `Couldn't read ${what}. Check that it's still there.`
    case 'name': return `That file's name has a hidden character in it. Rename it, then drop it again.`
    case 'closed': return `${name} has closed, so ${what} wasn't added. Drop it into another pane.`
    case 'gave-up': return `${name} never got to its prompt. Not added: ${what}. Drop it again.`
    case 'not-shown': return `I can't see ${what} in ${name}. Check its prompt before you send.`
    case 'no-file': return `That app didn't hand over a file. Save it first, then drop the saved one.`
    case 'unread': return `Couldn't read what was dropped. Save it to a folder, then drop it from there.`
    case 'lost': return 'No file arrived. Drop it again.'
    case 'covered': return 'A screen was open over the panes. Close it, then drop the file again.'
    case 'left': return 'That pane has just closed. Drop the file into another one.'
  }
}
