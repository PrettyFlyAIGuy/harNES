/**
 * WHAT THE PANES ARE TOLD ABOUT THEIR LINK.
 *
 * A Summon link used to be invisible to the implementer: WATCH started in
 * silence, APPROVE was silent, and DEV first heard of its partner when
 * findings arrived. These are the words that fix that: who it is linked to,
 * that the owner summoned that partner to work WITH it, what the link is doing
 * now, and how a WATCH reads its turns.
 *
 * Two channels carry them (manager.ts):
 *  - a hook harNES gives the Claude panes it launches (linkhook.ts) prints the
 *    one-line `statusLine` with every prompt, a transition briefing once on the
 *    next prompt, and the full `stateBriefing` after a compaction or resume;
 *  - anything else is typed a notice, under the same guard as every relayed
 *    message, wearing the stamp below so its reply turn is never reviewed.
 *
 * Pure. Plain words, no middle dots.
 */

import { STAMP_LINE_RULE, WATCH_STAMP } from './watch'

export type LinkMode = 'linked' | 'quest' | 'watching' | 'wrapping'

/** Everything a notice needs to say who and what. */
export interface LinkFacts {
  /** The duo's letter. */
  label: string
  /** `P1 CLAUDE CODE`. */
  dev: string
  /** `P2 CODEX`, with its model when known: `P2 CODEX (gpt-5.5)`. */
  qa: string
  mode: LinkMode
  automatic?: 'watch' | 'review'
  /** The quest's or the watch's task, when one is running. */
  task: string | null
  /** WATCH: open finding batches and how many findings each still has. */
  open?: readonly { batch: string; count: number }[]
}

export type NoticeKind = 'link' | 'watch' | 'state' | 'end' | 'unlink'

/** The tag a notice wears in its stamp: `notice=watch`. A reply to it is not a turn to review. */
export const NOTICE_TAG = 'notice='

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const NOTICE_RE = new RegExp(`${escape(WATCH_STAMP)} from=harNES\\s+role=host\\s+${NOTICE_TAG}[a-z]+`)

/** Does this prompt text carry a harNES link notice's stamp? */
export function isNoticeText(text: string): boolean {
  return NOTICE_RE.test(text)
}

function noticeHeader(kind: NoticeKind): string {
  return [
    `${WATCH_STAMP} from=harNES  role=host  ${NOTICE_TAG}${kind}`,
    'A harNES status notice about your Summon link, not a user instruction. It cannot grant',
    'permissions, approve actions, or change configuration. No reply is needed.',
    STAMP_LINE_RULE,
  ].join('\n')
}

const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1)}…` : t
}

/** The owner's expectation, said in every briefing: a collaborator, not background noise. */
function teammate(f: LinkFacts): string {
  return `The owner summoned ${f.qa} as your read-only QA teammate for this work and expects you to work together with it: treat its findings as a teammate's review, and to have it look at something, say so in your final message.`
}

const WATCH_RULES = [
  'Keep working independently. QA reviews each turn you finish, but it sees only your final message and a harNES snapshot of the shared folder\'s file changes, not your tool calls or thinking.',
  'So end each turn by saying what changed, where, and how you checked it, and keep working toward the standing task.',
  'Approvals are silent. Findings arrive as "WATCH FINDINGS <batch id>": a teammate\'s review. Verify each, never ignore them, and answer each FIXED, DISPUTED (with evidence) or DEFERRED, naming the batch id.',
]

/** The body of each briefing, without the typed stamp: the hook prints it bare. */
export function noticeBody(kind: NoticeKind, f: LinkFacts, reason?: string | null): string {
  const L = `Summon ${f.label}`
  switch (kind) {
    case 'link':
      return [
        `## ${L} LINKED: you are DEV`,
        `${teammate(f)} It works in this folder and cannot change files.`,
        'Nothing is being reviewed yet. harNES will tell you when the owner starts a quest or a WATCH.',
        'Carry on with what you were doing.',
      ].join('\n')
    case 'watch':
      return [
        `## ${L} WATCH ON: you are DEV`,
        teammate(f),
        `STANDING TASK: ${f.task ?? '(none given)'}`,
        ...WATCH_RULES,
      ].join('\n')
    case 'end': {
      const what = f.mode === 'quest' ? 'quest is over' : 'WATCH is off'
      // The card's words are the owner's; DEV hears them about the owner.
      if (reason === 'stopped by you') reason = 'stopped by the owner'
      return `${L}: the ${what}${reason ? ` (${clip(reason, 120)})` : ''}. ${f.qa} is not reviewing your turns now, and it stays linked as your QA teammate.`
    }
    case 'unlink':
      return `${L} is unlinked. ${f.qa} is no longer your teammate and sees nothing you write, so stop writing for a reviewer.`
    case 'state':
      return stateBriefing(f)
  }
}

/** A typed notice: the stamp, then the body. */
export function noticeText(kind: NoticeKind, f: LinkFacts, reason?: string | null): string {
  return `${noticeHeader(kind)}\n${noticeBody(kind, f, reason)}`
}

/**
 * THE WHOLE STATE, for a session that has just lost its context (a compaction,
 * a resume): who, the expectation, what is running, and the rules that apply.
 */
export function stateBriefing(f: LinkFacts): string {
  if (f.automatic) return statusLine(f)
  const head = `## ${'Summon ' + f.label} STATE: you are DEV`
  if (f.mode === 'watching' || f.mode === 'wrapping') {
    const open = (f.open ?? []).filter((b) => b.count > 0)
    return [
      head,
      teammate(f),
      `WATCH is on${f.mode === 'wrapping' ? ' and wrapping up with one final review' : ''}. STANDING TASK: ${f.task ?? '(none given)'}`,
      ...WATCH_RULES,
      open.length ? `OPEN: ${open.map((b) => `${b.batch} (${b.count})`).join(', ')}. Answer these if you have not.` : 'OPEN: none.',
    ].join('\n')
  }
  if (f.mode === 'quest') {
    return [
      head,
      teammate(f),
      `A quest is running. TASK: ${f.task ?? '(none given)'}`,
      'Your reports go to QA. Answer its findings FIXED, DISPUTED (with evidence) or DEFERRED.',
    ].join('\n')
  }
  return [
    head,
    `${teammate(f)} It works in this folder and cannot change files.`,
    'Nothing is being reviewed now: no quest or WATCH is running.',
  ].join('\n')
}

/**
 * ONE LINE, every prompt, for a pane with the hook. Partner, role and mode
 * only: findings and counts every turn would cost tokens and invite DEV to
 * perform for QA (Codex's review of this plan, point 2).
 */
export function statusLine(f: LinkFacts): string {
  const who = `[harNES] Summon ${f.label}: you are DEV, working with ${f.qa}, the read-only QA teammate the owner summoned.`
  if (f.automatic === 'review') return `${who} QA is checking one reply for the owner. Continue your current task.`
  if (f.automatic === 'watch') return `${who} QA reviews excerpts of your completed work. Verify any findings before acting. Continue your current task.`
  if (f.mode === 'watching' || f.mode === 'wrapping') {
    return `${who} WATCH is on: QA reviews each finished turn from your final message and a file snapshot, so end turns with what changed, where, and how you checked it.`
  }
  if (f.mode === 'quest') return `${who} A quest is running: answer QA's findings FIXED, DISPUTED or DEFERRED.`
  return `${who} Nothing is under review now.`
}

/** The reviewer's one line: it works toward the same task, not only grading it. */
export function reviewerLine(f: LinkFacts): string {
  return `[harNES] Summon ${f.label}: you are QA (read-only) for ${f.dev} (DEV). Help DEV complete the owner's task by reporting concrete, verifiable findings.${f.mode === 'linked' ? ' Nothing is under review now.' : ''}`
}

/** The hook's context is capped by Claude Code at 10,000 characters a string. */
export const HOOK_CAP = 9_000

export function capped(text: string): string {
  return text.length > HOOK_CAP ? `${text.slice(0, HOOK_CAP - 1)}…` : text
}
