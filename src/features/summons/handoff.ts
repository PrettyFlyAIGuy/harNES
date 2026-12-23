/** Only the current request and a public progress or reply excerpt can cross the automatic handoff.
 * Never use terminal buffers, tool output, sidechains or a generated shell check. */
import { completedTurns, WATCH_STAMP, type CompletedTurn } from './watch'
import { isNoticeText } from './notices'

export interface ReviewPlan {
  mode: 'review' | 'watch'
  brief: string
  focus: string
  /** False means the user replaced the suggestion, including clearing it. */
  auto: boolean
}

export interface ReviewPreview {
  brief: string
  state: 'working' | 'finished' | 'empty'
  reply: string
}

export const BRIEF_LIMIT = 600
export const FOCUS_LIMIT = 240
const REPLY_LIMIT = 3200

// Process the text before clipping it, so a cutoff cannot expose half a key.
// This is a best-effort filter. The sender also sees what will be shared.
export function filtered(text: string, limit = REPLY_LIMIT): string {
  // Avoid unbounded pattern matching on images or pasted logs. Inspect a
  // safety margin beyond the displayed length for partial credentials.
  const clean = text.slice(0, limit + 2048)
    .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi, '[private key removed]')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ')
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]+|xox[baprs]-[\w-]+|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)\b/g, '[redacted]')
    .replace(/(https?:\/\/)[^\s/]+@/gi, '$1[redacted]@')
    .replace(/\b[\w.+-]{1,128}@[\w.-]{1,256}\.[a-z]{2,}\b/gi, '[email removed]')
    .replace(/^.*(?:\b(?:Bearer|Basic)\s+\S+|(?:authorization|cookie|api[_-]?key|token|password|passwd|secret|credential|access[_-]?key)["']?\s*(?:[:=]|\bis\b)\s*\S).*$/gim, '[sensitive line removed]')
    .trim()
  return clean.length > limit ? clean.slice(0, limit - 1) + '…' : clean
}

export function cleanPlan(value: unknown): ReviewPlan | undefined {
  if (!value || typeof value !== 'object') return
  const p = value as Partial<ReviewPlan>
  if ((p.mode !== 'watch' && p.mode !== 'review') || typeof p.brief !== 'string' || typeof p.focus !== 'string' || typeof p.auto !== 'boolean') return
  return { mode: p.mode, brief: filtered(p.brief, BRIEF_LIMIT), focus: filtered(p.focus, FOCUS_LIMIT), auto: p.auto }
}

export function requestOf(prompts: string[]): string {
  const prompt = prompts.filter(p => !p.includes(WATCH_STAMP) && !/^\s*(?:<|\/)/.test(p) && !isNoticeText(p)).at(-1)
  return filtered(prompt ?? '', BRIEF_LIMIT).replace(/\s+/g, ' ')
}

export function recentWork(agent: string, text: string): { preview: ReviewPreview; carry: string[]; turn?: CompletedTurn } {
  const carry = { prompts: [] as string[], capture: true, progress: '' }
  const turns = completedTurns(agent, text, isNoticeText, carry)
  const pending = requestOf(carry.prompts)
  // A new request supersedes the previous exchange, even in the same folder.
  if (pending) return { preview: { state: 'working', brief: pending, reply: filtered(carry.progress, 800) }, carry: carry.prompts }
  const turn = turns.reverse().find(t => !t.fromNotice && !t.peer && !!t.text && !t.text.includes(WATCH_STAMP))
  if (turn) {
    const reply = filtered(turn.text)
    return { preview: { state: 'finished', brief: requestOf(turn.requests ?? []), reply }, carry: carry.prompts, turn: { ...turn, text: reply, requests: undefined } }
  }
  return { preview: { state: 'empty', brief: '', reply: '' }, carry: carry.prompts }
}

/** Keep automatic shares to file names. QA can check the actual files in its own pane. */
export function reviewPaths(paths: string[]): string {
  const safe = paths.filter(p => !/[\x00-\x1f]/.test(p) && !/(^|\/)(?:\.?env(?:\.|$)|\.ssh|\.aws|\.npmrc|\.netrc|id_rsa|[^/]*(?:secret|credential|password|token)|[^/]+\.(?:pem|key|p12|pfx)$)/i.test(p))
  return safe.length ? 'Workspace paths to check (ownership unknown):\n' + filtered(safe.slice(0, 24).join('\n'), 1400)
    : 'No shareable paths recorded. Check the relevant files in the shared folder.'
}
