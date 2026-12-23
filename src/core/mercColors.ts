/**
 * Mercenary colouring.
 *
 * Every subagent draws the SAME body - the one sprite held out of the party roster
 * - so without this two hired hands on one session are indistinguishable. Exactly
 * two regions vary: the HAIR, and the CLOTHING (tunic and boots, one flat value in
 * the source art).
 *
 * Skin varies too, but ONLY across MERC_SKINS - a curated range of natural tones.
 * That constraint is the whole point of keeping it a separate region. The source
 * draws flesh in #f0bc3c, a gold easily mistaken for armour, and when it was tinted
 * from the clothing palette hired hands came out with green and violet faces. Face,
 * ears, hands and arms are one flat value in the template, so they always move
 * together and a merc is never patchwork.
 *
 * Seeded by agentId, NOT by Math.random. The combination has to look arbitrary
 * across agents while staying fixed for one agent: a merc that re-rolled its
 * colours on every render would strobe, and one that re-rolled on remount would
 * stop being recognisable as the same hired hand between polls.
 *
 * 36 cloths x 26 hairs x 16 skins = 14,976 combinations, from three independent
 * hashes so no one region predicts another.
 *
 * The seed is the agentId, whose trailing hex is unique per spawned subagent, so
 * every load draws its own combination. Deliberately NOT Math.random: a merc
 * that re-rolled would strobe between polls and stop being recognisable as the
 * same hired hand, and the rail re-renders far more often than agents spawn.
 */

/** Armour colours. Each is the LIT value; the shade is derived, never authored. */
export const MERC_CLOTHS: string[] = [
  '#887000', '#6c5800', '#a08c18', // olive family; the first is the source art's own
  '#d82800', '#a02018', '#7c1010', // red · maroon · wine
  '#fc9838', '#e06818', '#c85010', // orange · rust · ember
  '#f0bc3c', '#c89818', '#a87c10', // gold · brass · bronze
  '#38a038', '#1c6c34', '#6c8c1c', // green · forest · moss
  '#00a8a8', '#007878', '#40d0c0', // teal · deep teal · aqua
  '#3cbcfc', '#2038ec', '#243c78', // sky · deep blue · navy
  '#5878b8', '#38187c', '#6c2c8c', // slate blue · indigo · plum
  '#a038d8', '#d838a8', '#b02850', // violet · magenta · wine rose
  '#f078a8', '#a0785c', '#7c5838', // pink · tan · leather
  '#5c4030', '#3c2c20', '#c4c4d0', // brown · dark brown · silver
  '#6c6c7a', '#3c3c46', '#f8f0d8', // slate · charcoal · bone
]

/** Hair colours. Kept clear of the outline black so the silhouette holds. */
export const MERC_HAIRS: string[] = [
  '#3cbcfc', '#2038ec', '#5878b8', // blue (the source art's own) · deep · steel blue
  '#00a8a8', '#00d8b8',            // teal · mint
  '#38a038', '#1c6c34', '#b8f818', // green · forest · chartreuse
  '#d82800', '#a02018', '#fc9838', // red · auburn · ginger
  '#f0bc3c', '#e8d8a0', '#c89818', // blond · straw · dark blond
  '#8c5c2c', '#5c3818', '#a0785c', // brown · dark brown · ash brown
  '#fcfcfc', '#c4c4d0', '#8c8c9c', // white · grey · steel
  '#58585c', '#2c2c30',            // charcoal · black
  '#a038d8', '#6c2c8c',            // violet · plum
  '#d838a8', '#fc78c0',            // pink · rose
]

/**
 * Skin tones, a continuous ramp from light to deep. A separate list from the
 * clothing palette on purpose: clothes may be any colour, skin may not. The ramp
 * stops short of both extremes - the lightest still reads against a white robe,
 * the deepest still holds its silhouette against the black rail.
 */
export const MERC_SKINS: string[] = [
  '#fce8d4', '#fcdcc0', '#fcd0b0', '#fcbcb0', // #fcbcb0 is the pack's own
  '#f8b498', '#f0a880', '#e89c70', '#dc9058',
  '#d08850', '#c07844', '#b06c38', '#a4602c',
  '#945424', '#84481c', '#783f1c', '#6c3c1c',
]

export interface MercPalette {
  hair: string
  cloth: string
  skin: string
}

/**
 * Two INDEPENDENT mixers, not one hash sliced in two.
 *
 * Slicing was the first attempt and it failed a distribution test: agent ids differ
 * in their last characters, and with a single multiplier those differences never
 * reach the high bits, so `h >>> 16` landed on 4 of the 10 hairs and collapsed 120
 * combinations to 48. Different multipliers and different seeds fix it.
 */
function hash(s: string, mul: number, init: number): number {
  let h = init >>> 0
  for (let i = 0; i < s.length; i++) h = Math.imul(h + s.charCodeAt(i), mul) >>> 0
  // Final avalanche, so the low bits a modulus reads are a function of the whole
  // string rather than mostly its tail.
  h ^= h >>> 15
  h = Math.imul(h, 0x2c1b3c6d) >>> 0
  h ^= h >>> 12
  return h >>> 0
}

/**
 * A mercenary's colours, from its agentId.
 *
 * Each region comes from its own hash of the same id, so none predicts another and
 * every combination is reachable. A test asserts that.
 */
export function mercPalette(seed?: string | null): MercPalette {
  const s = seed ?? ''
  const cloth = MERC_CLOTHS[hash(s, 0x01000193, 0x811c9dc5) % MERC_CLOTHS.length]!
  const hair = MERC_HAIRS[hash(s, 0x85ebca6b, 0x165667b1) % MERC_HAIRS.length]!
  const skin = MERC_SKINS[hash(s, 0xc2b2ae35, 0x27d4eb2f) % MERC_SKINS.length]!
  return { hair, cloth, skin }
}

/**
 * The Handheld ramp, and a mercenary drawn on it.
 *
 * A hired hand is told apart from its neighbours by COLOUR on the NES cast -
 * 14,976 combinations across three regions. The Handheld has four values and no
 * hue, so that budget collapses to what three regions can say with four shades,
 * and saying it needs care: hair, clothing and skin must never land on the same
 * shade, or the merc comes out as a silhouette with no features.
 *
 * So the shades are DRAWN WITHOUT REPLACEMENT from the ramp - the same three
 * independent hashes pick an ordering rather than three free values. 24 distinct
 * mercs instead of 14,976, which is the honest ceiling of the hardware and still
 * more than any one session hires.
 */
export const GB_RAMP: string[] = ['#9bbc0f', '#8bac0f', '#306230', '#0f380f']

export function gbMercPalette(seed?: string | null): MercPalette {
  const s = seed ?? ''
  const pool = [...GB_RAMP]
  // Fisher-Yates driven by the same three hashes, so the draw is deterministic
  // per agent and no region predicts another.
  const pick = (mul: number, init: number): string => {
    const i = hash(s, mul, init) % pool.length
    return pool.splice(i, 1)[0]!
  }
  const cloth = pick(0x01000193, 0x811c9dc5)
  const hair = pick(0x85ebca6b, 0x165667b1)
  const skin = pick(0xc2b2ae35, 0x27d4eb2f)
  return { hair, cloth, skin }
}
