/**
 * Party archetypes.
 *
 * The plan's rule was that CLASS = MODEL - the sprite is pane identification, so
 * the silhouette must keep telling you what is running. That holds on a board
 * running several models and is worth nothing on one that does not: somebody who
 * only ever runs Opus gets three bodies for ever, and a signal with one value is
 * not a signal. So it is now the BY MODEL mode rather than the law, and the
 * default is RANDOM - see ClassMode.
 *
 * A FAMILY IS A MODEL, and it is now named after one. It used to be named after
 * the classes it held - `caster`, `warrior`, `quick`, `holy` - which was true
 * while the mapping was fixed and became a lie the moment the mapping became
 * editable: a family called `holy` holding a fighter is a comment that
 * contradicts its own code. The tiers are `fable`, `opus`, `sonnet`, `haiku`,
 * in that order, which is the order of the models themselves.
 *
 * WHICH CLASSES EACH TIER GETS is a reading of the model, not of the artwork:
 *
 *   Fable   the scholars - mage, summoner, wizard. Arcane rather than devout;
 *           the cleric's power is faith and this is the tier that thinks.
 *   Opus    robust - paladin, fighter, cleric. The ones that carry weight and
 *           keep the rest of the party standing.
 *   Sonnet  versatile - bard, ranger, monk. Does several jobs adequately and
 *           one of them at exactly the moment it matters.
 *   Haiku   quick - ninja, dancer, martial artist. Gone before you finish
 *           reading the name.
 *
 * TWELVE NOW, three to a tier, and the twelfth is not a stranger. An earlier one
 * WAS - cut in from a separate sheet purely to make the arithmetic divide - and
 * it was removed, because an eleventh silhouette from the same drawing hand
 * beats a twelfth that only balances a table. The paladin is the monk's own
 * body before harNES shaved it: same sheet, same hand, and a head of hair and
 * clothed arms where the monk has neither.
 *
 * All of which is only the DEFAULT: the roster screen can put any class under
 * any model. What cannot change is that a class, once chosen, is stable - the
 * variant comes from the session id, so a session keeps its character across
 * restarts.
 */

import { GAP } from './gap'

export type ModelFamily = 'fable' | 'opus' | 'sonnet' | 'haiku'

export type Archetype =
  | 'paladin'
  | 'mage'
  | 'summoner'
  | 'bard'
  | 'fighter'
  | 'monk'
  | 'dancer'
  | 'ninja'
  | 'ranger'
  | 'cleric'
  | 'martialartist'
  | 'wizard'

/**
 * The named mappings. Both vendors have a documented correspondence people have
 * learned, so both stay explicit; everything else is derived below.
 *
 * Anthropic's tiers are named by model. Codex's four levels are named by a
 * suffix on the slug (`gpt-6.2-astra`, `gpt-6.1-terra`) and are matched as a
 * whole `-astra` / `-sol` / `-terra` / `-luna` segment, so a future version
 * keeps its tier and no word that merely contains `sol` can claim one:
 *
 *   astra  most capable        -> fable
 *   sol    go-to coding        -> opus
 *   terra  efficient, balanced -> sonnet
 *   luna   fast, affordable    -> haiku
 */
export const FAMILY_RULES: Array<{ match: string | RegExp; family: ModelFamily }> = [
  { match: 'fable', family: 'fable' },
  { match: 'opus', family: 'opus' },
  { match: 'sonnet', family: 'sonnet' },
  { match: 'haiku', family: 'haiku' },
  { match: /-astra(?![a-z0-9])/, family: 'fable' },
  { match: /-sol(?![a-z0-9])/, family: 'opus' },
  { match: /-terra(?![a-z0-9])/, family: 'sonnet' },
  { match: /-luna(?![a-z0-9])/, family: 'haiku' },
]

/** The Codex level that sits beside each tier. Shown next to the tier's name. */
export const FAMILY_CODEX_NAME: Record<ModelFamily, string> = {
  fable: 'astra',
  opus: 'sol',
  sonnet: 'terra',
  haiku: 'luna',
}

/**
 * Add a mapping. For a fork whose agent has models it wants drawn a particular
 * way; unregistered models still get a family, just not a chosen one.
 */
export function registerFamilyRule(match: string, family: ModelFamily): void {
  FAMILY_RULES.unshift({ match: match.toLowerCase(), family })
}

export function familyFor(model: string | null | undefined): ModelFamily {
  const m = (model ?? '').toLowerCase()
  for (const r of FAMILY_RULES) {
    if (typeof r.match === 'string' ? m.includes(r.match) : r.match.test(m)) return r.family
  }
  // AN UNKNOWN MODEL IS HASHED, not dumped in a default family.
  //
  // Everything unrecognised used to return 'holy', which was invisible while one
  // vendor was supported and wrong the moment a second appeared: every Codex
  // session drew from the same three bodies, so the sprite stopped saying
  // anything about what was running - which is the sprite's entire job.
  //
  // Hashing spreads unknown models across the four families deterministically:
  // no table to maintain, a new vendor's models differ from each other on
  // arrival, and the same model always draws the same family.
  if (!m) return 'opus'
  return MODEL_FAMILIES[hash(m) % MODEL_FAMILIES.length]!
}

/**
 * Every tier, strongest first. This is the order the roster screen lists them
 * in and the order everything else should read them in: it is the order of the
 * models, not an alphabet or an accident of when each was added.
 */
export const MODEL_FAMILIES: ModelFamily[] = ['fable', 'opus', 'sonnet', 'haiku']

/** The classes each tier draws by default. See the header for the reading. */
export const FAMILY_ARCHETYPES: Record<ModelFamily, Archetype[]> = {
  fable: ['mage', 'summoner', 'wizard'],
  opus: ['paladin', 'fighter', 'cleric'],
  sonnet: ['bard', 'ranger', 'monk'],
  haiku: ['ninja', 'dancer', 'martialartist'],
}

/** The archetype and what it fights with, kept apart so nothing has to split a label. */
export const ARCHETYPE_PARTS: Record<Archetype, { name: string; weapon: string }> = {
  paladin: { name: 'PALADIN', weapon: 'GREATSWORD' },
  mage: { name: 'MAGE', weapon: 'STAFF' },
  summoner: { name: 'SUMMONER', weapon: 'CRYSTAL' },
  bard: { name: 'BARD', weapon: 'LUTE' },
  fighter: { name: 'FIGHTER', weapon: 'SWORD' },
  monk: { name: 'MONK', weapon: 'FISTS' },
  dancer: { name: 'DANCER', weapon: 'VEIL' },
  ninja: { name: 'NINJA', weapon: 'SHURIKEN' },
  ranger: { name: 'RANGER', weapon: 'BOW' },
  cleric: { name: 'CLERIC', weapon: 'STAFF' },
  martialartist: { name: 'MARTIAL ARTIST', weapon: 'KICK' },
  wizard: { name: 'WIZARD', weapon: 'TOME' },
}

/** Label copy: the archetype and what it fights with, spaced, never dotted. */
export const ARCHETYPE_LABEL = Object.fromEntries(
  Object.entries(ARCHETYPE_PARTS).map(([k, p]) => [k, `${p.name}${GAP}${p.weapon}`]),
) as Record<Archetype, string>

/**
 * The class word on a party card, which has room for about nine letters beside
 * the status track. The weapon is dropped (the sprite is holding it) and the one
 * class that still does not fit is shortened on purpose rather than cut off by
 * an ellipsis. The full label stays in the card's tooltip and everywhere wider.
 */
export const ARCHETYPE_SHORT: Record<Archetype, string> = {
  paladin: 'PALADIN',
  mage: 'MAGE',
  summoner: 'SUMMONER',
  bard: 'BARD',
  fighter: 'FIGHTER',
  monk: 'MONK',
  dancer: 'DANCER',
  ninja: 'NINJA',
  ranger: 'RANGER',
  cleric: 'CLERIC',
  martialartist: 'M. ARTIST',
  wizard: 'WIZARD',
}

/**
 * One line per class, for the screen where you choose them.
 *
 * FLAVOUR, NOT INSTRUCTION. That line used to read "tick it under every model
 * that should be able to draw it" - the same sentence eleven times with one word
 * changed, which is a caption that has stopped saying anything. The rule belongs
 * once, where the rule is; this space belongs to the class you are looking at.
 *
 * Kept to a line, because the screen has one.
 */
export const ARCHETYPE_BLURB: Record<Archetype, string> = {
  paladin: 'Holds the line behind a greatsword. Armour, and a settled disposition.',
  mage: 'Black magic, a pointed hat, and no intention of standing at the front.',
  summoner: 'Calls in something considerably larger. Rarely explains what.',
  bard: 'Fights with a lute. The lute is not the weapon — the song is.',
  fighter: 'A sword and the front rank. The oldest job there is.',
  monk: 'No weapon, no armour, no argument.',
  dancer: 'Moves first and asks later. The veil is faster than it looks.',
  ninja: 'Already behind you. Was behind you while you read this.',
  ranger: 'Ends the encounter before it reaches the rest of the party.',
  cleric: 'Keeps the party upright, and the undead not.',
  martialartist: 'Trained past the point of needing a blade.',
  wizard: 'White magic and a long memory. Wrote half the tome he carries.',
}

/**
 * THE CAST, in tier order. The roster grid draws a column per class in exactly
 * this sequence, so the default assignment reads as a staircase down the grid
 * rather than as scattered dots - which is the fastest way to see, at a glance,
 * that a tier has been edited away from its default.
 */
export const ALL_ARCHETYPES: Archetype[] = [
  'mage', 'summoner', 'wizard',
  'paladin', 'fighter', 'cleric',
  'bard', 'ranger', 'monk',
  'ninja', 'dancer', 'martialartist',
]


function hash(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

/**
 * Pick a session's archetype: family from the model, variant from the seed.
 * No seed (or an empty one) takes the family's first archetype - the classic four.
 */
/**
 * WHERE A CLASS COMES FROM.
 *
 * `family` is the original rule - CLASS = MODEL - and it is the better one when
 * a board runs several models: the silhouette tells you what is running before
 * you read anything.
 *
 * `roster` exists because that rule has a cost nobody sees until they live with
 * it. Somebody who only ever runs Opus only ever sees three of the eleven
 * bodies, for ever, and the other eight are art they paid for and will never
 * meet. When one model does all the work, class-as-model is a signal with
 * nothing to say - so this trades it for variety and draws from the whole
 * roster instead.
 */
export type ClassMode = 'family' | 'roster'

/**
 * What a party may draw from.
 *
 * AN OPTIONS OBJECT, because there are now three independent answers and a
 * fourth positional argument is a puzzle at every call site.
 */
export interface ClassOptions {
  mode?: ClassMode
  /**
   * RANDOM mode's pool: the classes allowed at all. Empty means every one.
   */
  roster?: readonly string[] | null
  /**
   * BY MODEL mode's pools, one per family.
   *
   * NOT THE HARDCODED MAPPING ANY MORE. Fable meaning "caster" was this app's
   * opinion, and a reasonable person wants a board of Opus wizards, or their
   * Sonnet sessions drawn as bards. A family with no entry keeps its native
   * classes, so the default is exactly the rule this replaced.
   */
  families?: Partial<Record<ModelFamily, readonly string[]>> | null
}

export function archetypeFor(
  model: string | null | undefined,
  seed?: string | null,
  opts: ClassOptions = {},
): Archetype {
  const variants =
    opts.mode === 'roster'
      ? rosterVariants(opts.roster)
      : familyVariants(familyFor(model), opts.families)
  if (!seed) return variants[0]!
  return variants[hash(seed) % variants.length]!
}

/**
 * The classes one model family may draw.
 *
 * Falls back to the family's native list when nothing has been chosen for it,
 * and again when a choice would leave it empty - a pane with no body cannot be
 * identified, which is the sprite's only job.
 */
export function familyVariants(
  family: ModelFamily,
  families?: Partial<Record<ModelFamily, readonly string[]>> | null,
): Archetype[] {
  const chosen = families?.[family]
  if (!chosen || chosen.length === 0) return FAMILY_ARCHETYPES[family]
  const keep = ALL_ARCHETYPES.filter((a) => chosen.includes(a))
  return keep.length > 0 ? keep : FAMILY_ARCHETYPES[family]
}

/**
 * The whole cast, narrowed to the roster.
 *
 * Same refusal to empty as familyVariants, for the same reason.
 */
export function rosterVariants(roster?: readonly string[] | null): Archetype[] {
  if (!roster || roster.length === 0) return ALL_ARCHETYPES
  const keep = ALL_ARCHETYPES.filter((a) => roster.includes(a))
  return keep.length > 0 ? keep : ALL_ARCHETYPES
}

/**
 * NOTE: there is no mercArchetypeFor. A mercenary is never a party archetype and
 * never varies - it draws the one body reserved for it (the brass-armoured
 * class2), which is why that body was pulled out of the roster entirely.
 */

/**
 * THE CLASS A PANE DRAWS, all rules in one place.
 *
 * 1. `archetype`: chosen for it at load (an old layout's explicit class). Always wins.
 * 2. `randomClass`: the class RANDOM picked when the pane was made (pickRosterClass),
 *    honoured only while the party is in RANDOM mode and the class is still allowed -
 *    BY MODEL means the model decides, and a class taken off the roster is gone.
 * 3. Otherwise derived from the model and the pane id, exactly as before, which is
 *    what every pane made before randomClass existed keeps drawing.
 *
 * THE MODEL IS THE ONE IT STARTED ON (`originalModel`, see core/runsOn), when
 * known: a pane switched from Opus to Sonnet mid-session is still the paladin
 * it was, and its model chip says it was switched. The class never swaps
 * mid-session. Only before anything is known does it fall back to `model`.
 */
export function displayArchetype(
  pane: { archetype?: Archetype | null; randomClass?: string | null; model?: string | null; originalModel?: string | null; id: string },
  opts: ClassOptions = {},
): Archetype {
  if (pane.archetype) return pane.archetype
  if (opts.mode === 'roster' && pane.randomClass) {
    const allowed = rosterVariants(opts.roster)
    const pick = allowed.find((a) => a === pane.randomClass)
    if (pick) return pick
  }
  return archetypeFor(pane.originalModel ?? pane.model, pane.id, opts)
}

/**
 * RANDOM, BALANCED: the class a NEW pane draws when the party is in RANDOM mode.
 *
 * Hashing each pane id on its own let a board fill up with four bards and three
 * fighters while classes sat unused, often side by side. So, from the enabled
 * roster: drop the classes either neighbour already wears (unless that leaves
 * nothing), then keep the ones least represented on the board - absent ones
 * first, since an absent class counts zero - and pick among those at random.
 *
 * Picked once and stored on the pane, so it survives restarts; panes made before
 * this keep the class they always had.
 */
export function pickRosterClass(
  roster: readonly string[] | null | undefined,
  onBoard: readonly Archetype[],
  neighbours: readonly (Archetype | null | undefined)[],
  rand: () => number = Math.random,
): Archetype {
  const allowed = rosterVariants(roster)
  const near = new Set(neighbours.filter(Boolean) as Archetype[])
  const apart = allowed.filter((a) => !near.has(a))
  const pool = apart.length > 0 ? apart : allowed
  const count = (a: Archetype) => onBoard.filter((b) => b === a).length
  const least = Math.min(...pool.map(count))
  const eligible = pool.filter((a) => count(a) === least)
  const i = Math.min(eligible.length - 1, Math.floor(rand() * eligible.length))
  return eligible[i]!
}

/** What pickForSeat needs to know about a pane already on the board. */
export interface SeatedPane {
  id: string
  slot: number
  model?: string | null
  archetype?: Archetype | null
  randomClass?: string | null
}

/**
 * The randomClass a NEW pane in seat `slot` should be stamped with, or null
 * when the party is not in RANDOM mode (BY MODEL lets the model decide, as it
 * always has). Neighbours are the nearest occupied seats either side in rail
 * order; the board is every seated pane as it is drawn now.
 */
export function pickForSeat(
  board: readonly SeatedPane[],
  slot: number,
  opts: ClassOptions,
  rand: () => number = Math.random,
): Archetype | null {
  if (opts.mode !== 'roster') return null
  const seated = board.filter((p) => p.slot > 0).sort((a, b) => a.slot - b.slot)
  const drawn = seated.map((p) => ({ slot: p.slot, arch: displayArchetype(p, opts) }))
  const below = [...drawn].reverse().find((p) => p.slot < slot)
  const above = drawn.find((p) => p.slot > slot)
  return pickRosterClass(opts.roster, drawn.map((p) => p.arch), [below?.arch, above?.arch], rand)
}

/** RANDOM's cast is drawn this many cards to a row (the roster screen's .roster-cast). */
export const CAST_COLUMNS = 6

/** Up (-1) or down (+1) one row of the cast, wrapping within the same column. */
export function castRowMove(col: number, d: number, total = ALL_ARCHETYPES.length, cols = CAST_COLUMNS): number {
  const rows = Math.ceil(total / cols)
  const r = Math.floor(col / cols)
  const c = col % cols
  for (let step = 1; step <= rows; step++) {
    const next = ((r + d * step) % rows + rows) % rows * cols + c
    if (next < total) return next
  }
  return col
}
