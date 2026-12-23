/**
 * The words on PROJECT SELECT's detail bar - the panel under the shelf that
 * says what the cartridge under the cursor will open with.
 *
 * Pure, so every sentence the bar can show is decided here and tested here,
 * and the component only places them. The bar used to assemble its lines out
 * of fragments in JSX, which is how "0past sessions" shipped: two spans with
 * no space between them, and nothing that could have caught it.
 *
 * ONE HELP LINE, AND ONLY FOUR THINGS ON IT. The owner's rule is that a tip is
 * for something that could cause confusion, not for every button: the agent
 * and the model say what they are. The four that do not - sharing a folder,
 * the separate copy, which login, and hiding - are explained here, in a line
 * the bar keeps room for so nothing moves when it fills.
 */

import { modelWords } from './runsOn'
import { GAP } from './gap'

/** How long ago, in the shelf's own short form. */
export function ago(ms: number, now: number): string {
  const d = now - ms
  if (!Number.isFinite(d) || d < 0) return ''
  const m = Math.floor(d / 60_000)
  if (m < 1) return 'just now'
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

/**
 * The quiet line beside the project's name. "Conversations", not "sessions":
 * a session is our word for a pane, and what is being counted is the talks the
 * agent has on record in this folder - the ones a resume could reach.
 */
export function conversationsLine(count: number, lastUsedMs: number, now: number): string {
  if (!(count > 0)) return 'No earlier conversations here'
  const head = `${count} earlier conversation${count === 1 ? '' : 's'}`
  const when = lastUsedMs > 0 ? ago(lastUsedMs, now) : ''
  return when ? `${head}${GAP}last used ${when}` : head
}

/**
 * Whose choice the OPENS WITH row is showing. A default and a remembered
 * choice look the same on screen and are different claims - one is about this
 * project, the other about every project nobody has decided about yet - so the
 * row says which. This replaced a small grey DEFAULT tag that read as a value.
 */
export function opensWithNote(remembered: boolean): string {
  return remembered ? 'Saved for this project' : 'The app defaults. What you choose here is saved for this project'
}

/** A model on its button, by the name harNES prints everywhere (core/runsOn). The id itself is what is saved and launched. */
export const modelButton = (model: string): string => (modelWords(model) ?? model).toUpperCase()

/** The same on LOAD, where `auto` says whatever the agent picks. */
export function modelLabel(model: string): string {
  return model === 'auto' ? 'AGENT DEFAULT' : modelButton(model)
}

/**
 * The login button for no profile at all. STANDARD, not DEFAULT: "default"
 * already means the app's choices on this bar, and this is something else -
 * the ordinary sign-in every pane without a profile shares.
 */
export function accountLabel(account: string | null): string {
  return account ?? 'STANDARD'
}

/**
 * Does a login profile reach this agent at all?
 *
 * A profile is a folder harNES hands the pane as CLAUDE_CONFIG_DIR (core/env
 * buildEnv), and that variable is Claude Code's. Codex keeps its sign-in under
 * CODEX_HOME and never reads it, so offering LOGIN on a Codex cartridge would
 * be a choice that changes nothing.
 */
export function loginApplies(agentId: string): boolean {
  return agentId === 'claude'
}

/** The four controls the help line explains. Nothing else gets a tip. */
export type LoadTip = 'this-folder' | 'separate-copy' | 'login' | 'hide'

/** The control's own name, printed in gold before its explanation. */
export const TIP_NAMES: Record<LoadTip, string> = {
  'this-folder': 'THIS FOLDER',
  'separate-copy': 'SEPARATE COPY',
  login: 'LOGIN',
  hide: 'HIDE FROM SHELF',
}

/**
 * What each one does, said as plainly as it can be. SEPARATE COPY is checked
 * against main/worktree: `git worktree add -b` puts a sibling folder on a new
 * branch from the commit the repository has checked out, so edits that were
 * never committed stay behind in this folder.
 */
export const TIP_TEXT: Record<LoadTip, string> = {
  'this-folder': 'Panes opened here edit the same files, so their changes can overlap.',
  'separate-copy':
    'Each pane gets its own folder beside this one, on its own branch, so two panes cannot overwrite each other. Changes you have not committed are not copied.',
  login:
    'STANDARD is your usual Claude sign-in, shared by every pane that uses it. A named login keeps its own sign-in. This is chosen for this load only.',
  hide: 'Takes this project off the shelf. Nothing on disk is deleted and its conversations stay. UNDO or HIDDEN brings it back.',
}

/**
 * What WORKS IN means right now, in one sentence, for the line when nothing is
 * being pointed at. Empty for a folder that is not a repository: there is no
 * choice there, so there is nothing to restate.
 */
export function worksInLine(git: boolean, worktree: boolean): string {
  if (!git) return ''
  return worktree ? 'Each pane opened here works in its own separate copy.' : 'Each pane opened here edits the same files.'
}

/** Said while selecting, when the LOAD button stands down. */
export const SELECTING_LINE = 'Nothing loads while selecting. Press DONE or ESC first.'

export interface HelpLine {
  /** The control's name in gold, or null for the quiet resting line. */
  name: string | null
  text: string
}

/**
 * The help line, whatever is going on. A control being pointed at or focused
 * wins; then selection mode, which has to say why LOAD will not; then the
 * resting sentence about where panes will work.
 */
export function helpLine(o: {
  tip: LoadTip | null
  selecting: boolean
  /** The cartridge's WORKS IN, or null when the cursor is not on a project. */
  works: { git: boolean; worktree: boolean } | null
}): HelpLine {
  if (o.tip) return { name: TIP_NAMES[o.tip], text: TIP_TEXT[o.tip] }
  if (o.selecting) return { name: null, text: SELECTING_LINE }
  return { name: null, text: o.works ? worksInLine(o.works.git, o.works.worktree) : '' }
}
