/**
 * CASTING A SPELL SAFELY. A spell is a prompt for an agent, and a
 * cast is typing on the owner's behalf, so what may stop it, how it goes in and
 * what is said about it are decided here, once, for every way in: the bar,
 * ⌘1 to 6 and the book. Main does the typing (main/ipc/panes castSpell).
 *
 * HOW IT GOES IN, tested 2026-12-21 against both agents and a server that only
 * recorded what they would have sent (Claude Code 2.1.354, Codex 0.179.0):
 *  - Neither sends at a line break, typed as Ctrl+J or inside a paste.
 *  - Claude Code marks a paste as text from somewhere else. A spell is the
 *    owner's own words, so it is typed; a tab would complete a name there, so
 *    it is four spaces. But a long burst of typing is cut in two: the first
 *    thousand characters marked as a paste, a blank line, then the rest. So
 *    past TYPED_MAX it goes in as one paste, whole.
 *  - Codex takes seconds over 900 typed characters, and a paste at once, exact.
 *  - A Return that comes while Codex is still taking the text in is lost, even a
 *    second later. So Return waits until the END of the prompt is on screen.
 */

import { asksNow, boxHoldsOnly, composerState } from './composer'
import { framedBox } from './promptFrame'
import { menuOpen, stripAnsi } from './status'
import type { Spell } from './spells'

/** What main knows of the pane a spell is for. */
export interface CastPane {
  /** "P3": how the message names it. */
  name: string
  /** An agent is in front of it: a party pane, or a terminal one is running in. */
  agent: boolean
  /** Its process is a shell, which is what is left when the agent in it goes. */
  shell: boolean
  agentId: string
  screen: string | null | undefined
  /** Something typed there has not been sent (Pane.draftAt). */
  draft: boolean
  /** Its card says HELP: it asked something. */
  help: boolean
}

export type CastWhy = 'no-pane' | 'menu' | 'draft' | 'failed' | 'busy'
export type CastResult =
  /** `say`: it was to be sent and is only on the line, and why. */
  | { ok: true; sent: boolean; say?: string }
  | { ok: false; why: CastWhy; say: string }

export const NO_CAST_PANE = 'Select an agent pane to cast.'

export function castSays(why: CastWhy, name = 'The pane'): string {
  switch (why) {
    case 'no-pane': return NO_CAST_PANE
    case 'menu': return `${name} is waiting for an answer. Answer it first.`
    case 'draft': return 'This pane has unsent text.'
    case 'busy': return `${name} is still taking the last spell.`
    case 'failed': return "Couldn't insert the prompt. Check the pane."
  }
}

/** Typing there would answer a question instead: a menu, a choice list or a permission prompt. */
export const atQuestion = (screen: string | null | undefined): boolean => menuOpen(screen) || asksNow(screen)

/**
 * IS THE PANE ASKING SOMETHING? By either sign: a question on its screen, or
 * HELP on its card. Only an EMPTY prompt box in sight says otherwise to HELP:
 * "Shall I go on?" in a reply is answered by a prompt, and nothing is approved
 * by typing one there.
 */
export function isAsking(p: Pick<CastPane, 'agentId' | 'screen' | 'help'>): boolean {
  return atQuestion(p.screen) || (p.help && composerState(p.agentId, p.screen) !== 'empty')
}

/** The agent's prompt box is on the screen: what is typed goes in there, and answers nothing. */
export const boxInSight = (screen: string | null | undefined): boolean => typeof screen === 'string' && framedBox(screen) !== null

/**
 * WOULD ANY KEY ANSWER IT? A menu takes 1, and Codex y and a, with no Return.
 * Surer than isAsking, because a wrong yes loses the first letters of a prompt:
 * the card's HELP or a question on the screen, and no prompt box in sight. No
 * recorded screen of either agent has both (test/fixtures questions, boxes).
 */
export function keysAnswer(p: Pick<CastPane, 'screen' | 'help'>): boolean {
  return (p.help || atQuestion(p.screen)) && !boxInSight(p.screen)
}

/** Why this spell may not go into this pane now, or null. `sends`: Return would be pressed after it. */
export function castStop(p: CastPane | null, sends: boolean): CastWhy | null {
  if (!p || !p.agent) return 'no-pane'
  if (isAsking(p)) return 'menu'
  // The agent in a terminal may have just gone: only a prompt box in sight says it has not.
  if (p.shell && composerState(p.agentId, p.screen) === 'none') return 'failed'
  if (sends && p.draft) return 'draft'
  return null
}

/** The prompt as it is meant: its own line breaks and spaces, no other control character, nothing around it. */
export function castPrompt(spell: Pick<Spell, 'prompt'>): string {
  // eslint-disable-next-line no-control-regex
  return spell.prompt.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '').trim()
}

/** The most characters typed into Claude Code at once. It took 900 for a paste, and 60 for typing. */
const TYPED_MAX = 500

/** What is written into the pane. Never a Return. */
export function castText(spell: Pick<Spell, 'prompt'>, pane: Pick<CastPane, 'agentId' | 'shell'> & Partial<Pick<CastPane, 'draft' | 'screen'>>): string {
  // After unsent text, a space: two spells in a row are two sentences. None in a box that is seen empty.
  const gap = pane.draft && composerState(pane.agentId, pane.screen) !== 'empty' ? ' ' : ''
  const text = gap + castPrompt(spell)
  // A paste for a terminal too: should its agent have gone, a shell holds a paste and runs a typed line.
  return pane.agentId === 'claude' && !pane.shell && text.length <= TYPED_MAX ? text.replace(/\t/g, '    ') : `\u001b[200~${text.replace(/\n/g, '\r')}\u001b[201~`
}

/** What a box or its frame adds between the words, and where they wrap, says nothing. */
const bare = (s: string): string => stripAnsi(s).replace(/[\s│┃|]/g, '')

/**
 * Does the pane ask something while this prompt is in its box? The prompt's own
 * words, "1. Read the README" or "approve the change", are no question of the
 * pane's: with nothing but the prompt in the box, only what is beside it counts.
 */
export function asksBeside(pane: Pick<CastPane, 'agentId' | 'screen'>, text: string): boolean {
  return atQuestion(pane.screen) && !boxHoldsOnly(pane.agentId, pane.screen, text)
}

/** Is the end of the prompt in the pane's box now? Both agents fold a long one to a "[Pasted …]" mark. */
export function promptArrived(pane: Pick<CastPane, 'agentId' | 'screen'>, text: string): boolean {
  if (boxHoldsOnly(pane.agentId, pane.screen, text)) return true
  if (typeof pane.screen !== 'string' || composerState(pane.agentId, pane.screen) !== 'text') return false
  const tail = pane.screen.split('\n').slice(-60).join('\n')
  return /\[Pasted (?:text|content)\b/i.test(tail) || bare(tail).includes(bare(text).slice(-16))
}
