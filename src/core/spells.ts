/**
 * Spells: prompts you cast into a pane.
 *
 * The thing people actually do - keep a handful of prompts around and paste them
 * constantly - has a name in this product's own grammar. In Final Fantasy, MAGIC
 * opens a list, you move a cursor, you pick, and it fires at a target. Here the
 * target is the focused pane and casting pastes the text. That is not decoration
 * over a feature; it is the same interaction the game already taught.
 *
 * Everything here is pure so the rules can be tested without an app: what a spell
 * may contain, how the book is filtered, and what casting produces.
 */

/**
 * What a spell does to the conversation.
 *
 * FF1's magic menu groups spells by level down the left edge, and the grouping
 * carries meaning - you learn where to look. These three are the honest version
 * of that: not invented tiers, but the three things a saved prompt is ever for.
 */
export type School = 'INSPECT' | 'GUARD' | 'ACT'

export const SCHOOLS: School[] = ['INSPECT', 'GUARD', 'ACT']

export interface Spell {
  /** Stable id. Survives reordering and renaming. */
  id: string
  /** Short, shouted, FF-style. What you scan for in the list. */
  name: string
  school: School
  /** One line on what it does, shown beside the cursor. */
  detail: string
  /** The prompt itself. Cast pastes exactly this. */
  prompt: string
  /**
   * Send the prompt as well as typing it.
   *
   * Off by default and deliberately so: a spell that fires the moment you pick it
   * gives you no chance to add the one sentence that makes it right, and a wrong
   * prompt already sent is a turn you cannot take back.
   */
  submit: boolean
}

/**
 * The starting book.
 *
 * Chosen to be the prompts people retype rather than the prompts that sound
 * impressive - each one is a thing you say several times a day and resent
 * spelling out again.
 */
export const DEFAULT_SPELLS: Spell[] = [
  {
    id: 'review',
    school: 'INSPECT',
    name: 'REVIEW',
    detail: 'Review the current diff for real defects.',
    prompt: 'Review the changes on this branch. Look for correctness bugs first, then anything that could be simpler. Be specific about where and why.',
    submit: false,
  },
  {
    id: 'explain',
    school: 'INSPECT',
    name: 'EXPLAIN',
    detail: 'Explain what this code actually does.',
    prompt: 'Explain what this does and why it is written this way. Cover the non-obvious parts and anything that would surprise a new reader.',
    submit: false,
  },
  {
    id: 'test',
    school: 'GUARD',
    name: 'TEST',
    detail: 'Cover the change you just made.',
    prompt: 'Write tests for what you just changed. Cover the failure that would actually happen, not just the happy path.',
    submit: false,
  },
  {
    id: 'plan',
    school: 'GUARD',
    name: 'PLAN',
    detail: 'Think it through before touching anything.',
    prompt: 'Before writing any code: what is the plan, what are the alternatives, and what would make this go wrong? Do not start until we agree.',
    submit: false,
  },
  {
    id: 'smaller',
    school: 'ACT',
    name: 'SMALLER',
    detail: 'Cut it down without losing behavior.',
    prompt: 'Make this smaller and clearer without changing what it does. Delete anything that is not carrying weight.',
    submit: false,
  },
  {
    id: 'why',
    school: 'INSPECT',
    name: 'WHY',
    detail: 'Interrogate the last decision.',
    prompt: 'Why did you do it that way? What did you consider and reject, and what would change your mind?',
    submit: false,
  },
  {
    id: 'verify',
    school: 'GUARD',
    name: 'VERIFY',
    detail: 'Prove it works before claiming it does.',
    prompt: 'Run the tests and the typecheck, then show me the output. Do not tell me it works until you have seen it work.',
    submit: false,
  },
  {
    id: 'continue',
    school: 'ACT',
    name: 'CONTINUE',
    detail: 'Keep going without re-explaining.',
    prompt: 'Keep going.',
    submit: true,
  },
]

/**
 * How many spells the fast bar holds.
 *
 * Six, because that is what the footer fits at a readable size and because a
 * hotbar with everything on it is not a hotbar. An RPG does not hand you every
 * spell at once either - you equip a set, and choosing the set is part of using
 * the tool well.
 */
export const EQUIP_SLOTS = 6

/**
 * The equipped spells, resolved against the book that actually exists.
 *
 * Ids for spells that have been deleted are dropped rather than rendering as
 * dead slots, and the list is capped - a longer one would overflow the footer
 * into the controls beside it.
 */
export function equippedSpells(spells: Spell[], ids: string[]): Spell[] {
  const byId = new Map(spells.map((s) => [s.id, s]))
  const out: Spell[] = []
  for (const id of ids) {
    const spell = byId.get(id)
    if (spell && !out.includes(spell)) out.push(spell)
    if (out.length >= EQUIP_SLOTS) break
  }
  return out
}

/** Put a spell on the bar or take it off. On a full bar it takes `slot`, the one that was chosen, and the other five keep their keys; none chosen, nothing changes. */
export function toggleEquipped(ids: string[], id: string, slot?: number): string[] {
  if (ids.includes(id)) return ids.filter((x) => x !== id)
  return ids.length < EQUIP_SLOTS ? [...ids, id] : ids.map((x, i) => (i === slot ? id : x))
}

/** The ids equipped by default: one from each school, then fill. */
export const DEFAULT_EQUIPPED = ['review', 'explain', 'plan', 'test', 'smaller', 'continue']

export const MAX_NAME = 14
export const MAX_DETAIL = 80
export const MAX_PROMPT = 8_000

/**
 * Coerce anything into a usable spell, or null if it cannot be one.
 *
 * Spells come from disk and from the renderer, so both are hostile: a spell with
 * no prompt casts nothing, and one with no name cannot be found in the list.
 * Neither is worth keeping, and a book that silently contains them is a book with
 * dead entries nobody can debug.
 */
export function cleanSpell(raw: unknown): Spell | null {
  if (!raw || typeof raw !== 'object') return null
  const d = raw as Record<string, unknown>
  const id = typeof d['id'] === 'string' ? d['id'].trim() : ''
  const name = typeof d['name'] === 'string' ? d['name'].trim() : ''
  const prompt = typeof d['prompt'] === 'string' ? d['prompt'] : ''
  if (!id || !name || !prompt.trim()) return null
  const school = d['school']
  return {
    id,
    school: SCHOOLS.includes(school as School) ? (school as School) : 'ACT',
    name: name.slice(0, MAX_NAME).toUpperCase(),
    detail: (typeof d['detail'] === 'string' ? d['detail'] : '').slice(0, MAX_DETAIL),
    prompt: prompt.slice(0, MAX_PROMPT),
    submit: d['submit'] === true,
  }
}

/** Clean a whole book, dropping what cannot be cast and de-duplicating by id. */
export function cleanSpells(raw: unknown): Spell[] {
  if (!Array.isArray(raw)) return DEFAULT_SPELLS
  const out: Spell[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    const spell = cleanSpell(entry)
    if (!spell || seen.has(spell.id)) continue
    seen.add(spell.id)
    out.push(spell)
  }
  // A book saved with nothing in it was emptied on purpose, and stays so. One whose every entry is broken was not.
  return out.length > 0 || raw.length === 0 ? out : DEFAULT_SPELLS
}

/** The starters that are not in the book: what RESTORE STARTERS adds. One whose name another spell has taken is left out. */
export const missingStarters = (spells: Spell[]): Spell[] =>
  DEFAULT_SPELLS.filter((d) => !spells.some((s) => s.id === d.id) && !sameName(spells, d))

/** The other spell with this one's name, if there is one: on the bar a name is all that tells two apart. */
export const sameName = (spells: Spell[], of: Pick<Spell, 'id' | 'name'>): Spell | undefined =>
  spells.find((s) => s.id !== of.id && s.name.trim().toUpperCase() === of.name.trim().toUpperCase())

/** Why this spell cannot be saved, in words, or null. */
export function cannotSave(spells: Spell[], draft: Spell): string | null {
  if (!draft.name.trim()) return 'A spell needs a name.'
  if (!draft.prompt.trim()) return 'A spell needs a prompt.'
  const other = sameName(spells, draft)
  return other ? `There is already a spell named ${other.name}.` : null
}

/**
 * Filter the book as you type.
 *
 * Matches the NAME first and the detail second, because the name is what you
 * aimed for; a query that hits a name outranks one that merely appears in prose.
 * Case-insensitive, and an empty query is the whole book rather than nothing.
 */
export function filterSpells(spells: Spell[], query: string): Spell[] {
  const q = query.trim().toLowerCase()
  if (!q) return spells
  const byName: Spell[] = []
  const byDetail: Spell[] = []
  for (const s of spells) {
    if (s.name.toLowerCase().includes(q)) byName.push(s)
    else if (s.detail.toLowerCase().includes(q) || s.prompt.toLowerCase().includes(q)) byDetail.push(s)
  }
  return [...byName, ...byDetail]
}

/** The book as the menu draws it: grouped by school, empty schools omitted. */
export function bySchool(spells: Spell[]): Array<{ school: School; spells: Spell[] }> {
  return SCHOOLS
    .map((school) => ({ school, spells: spells.filter((s) => s.school === school) }))
    .filter((g) => g.spells.length > 0)
}

/**
 * THE BOOK AS A GRID. The spellbook draws every spell as a card,
 * two to a row, with its prompt on the card - so you read a spell where you
 * see it, and clicking it opens it for editing rather than for review.
 */
export const BOOK_COLUMNS = 2

export type GridDir = 'up' | 'down' | 'left' | 'right'

/**
 * Where the cursor goes from card `at` in a grid of `n` cards, `cols` wide.
 *
 * No wrapping: an edge is an edge, so a held arrow stops rather than jumping
 * to the far side. ← → stay in the row; ↑ ↓ stay in the column, except that
 * ↓ onto a short last row lands on its last card from either column - the
 * card you can see below you is the one you get.
 */
export function gridMove(at: number, dir: GridDir, n: number, cols: number = BOOK_COLUMNS): number {
  if (n <= 0) return 0
  const i = Math.min(Math.max(at, 0), n - 1)
  const col = i % cols
  if (dir === 'left') return col > 0 ? i - 1 : i
  if (dir === 'right') return col < cols - 1 && i + 1 < n ? i + 1 : i
  if (dir === 'up') return i - cols >= 0 ? i - cols : i
  if (i + cols < n) return i + cols
  const lastRow = Math.floor((n - 1) / cols)
  return Math.floor(i / cols) < lastRow ? n - 1 : i
}

/** What has the keyboard in the book: a card, the filter, a plain button (… or a menu item), or nothing. */
export type BookFocus = 'card' | 'filter' | 'button' | 'none'

export type BookAction =
  /** The card is selected already: Space does what a click does, and scrolls nothing. */
  | { kind: 'select' }
  | { kind: 'edit' }
  | { kind: 'bar' }
  | { kind: 'cast' }
  | { kind: 'move'; dir: GridDir }
  /** A letter typed with no field open: it goes to the filter. */
  | { kind: 'type'; text: string }
  /** A held key that has done its work: kept, and nothing more comes of it. */
  | { kind: 'held' }
  | { kind: 'close' }

export interface BookKey {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
  /** The key is being held. */
  repeat?: boolean
}

/**
 * What a key means in the book's card view. Null: not the book's; let it through.
 *
 * ENTER CASTS (the owner, 2026-12-21): using a prompt is what the book is for,
 * and one that sends says SENDS on its card and beside CAST. A click only
 * selects. ⌘E edits, ⌘B is the bar, a chord, because it changes what ⌘1-6 cast
 * everywhere else; ⌘↵ casts too. A plain button keeps Enter and Space for its
 * own click.
 */
export function bookKey(e: BookKey, focus: BookFocus): BookAction | null {
  // HELD DOWN, a key works once. Enter above all: it would cast, and then press whatever button the answer brought up.
  if (e.repeat && (e.key === 'Enter' || e.key === 'Escape' || e.metaKey)) return { kind: 'held' }
  if (e.key === 'Escape') return { kind: 'close' }
  if (e.altKey) return null
  const k = e.key
  if (e.ctrlKey) return null
  if (e.metaKey) {
    if (k === 'Enter') return { kind: 'cast' }
    if (k === 'e' || k === 'E') return { kind: 'edit' }
    if (k === 'b' || k === 'B') return { kind: 'bar' }
    return null
  }
  if (focus === 'button') return null
  if (k === 'Enter') return { kind: 'cast' }
  if (k === ' ' && focus === 'card') return { kind: 'select' }
  if (k === 'ArrowUp' || k === 'ArrowDown') return { kind: 'move', dir: k === 'ArrowUp' ? 'up' : 'down' }
  // ← → are the caret's in the filter.
  if ((k === 'ArrowLeft' || k === 'ArrowRight') && focus !== 'filter') {
    return { kind: 'move', dir: k === 'ArrowLeft' ? 'left' : 'right' }
  }
  // Any one character, in any script: the book is a list you find things in by typing.
  if (focus !== 'filter' && k !== ' ' && [...k].length === 1) return { kind: 'type', text: k }
  return null
}

/** The bar button's words: what pressing it will do. "…": a full bar asks which slot. */
export function barLabel(equipped: string[], id: string): string {
  if (equipped.includes(id)) return 'TAKE OFF BAR'
  return equipped.length < EQUIP_SLOTS ? 'PUT ON BAR' : 'PUT ON BAR…'
}
