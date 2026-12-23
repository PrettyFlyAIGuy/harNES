/**
 * The sprite-set registry.
 *
 * A system names its art with a STRING, not a union type. That is the whole
 * change: `sprites: 'nes' | 'gb'` meant a fork adding a set had to edit the
 * theme contract, the renderer's switch, and every system definition - three
 * files in three layers to add a folder of PNGs.
 *
 * Now a set is registered here and referenced by name. A system that asks for
 * art nobody installed falls back to the flagship's, because a missing sprite
 * set should cost you the sprites and not the board.
 */

import { PARTY_PACK, MERC_BODY, PARTY_MERC_POSE } from '../renderer/assets/partyPack'
import { PARTY_PACK_UNARMED } from '../renderer/assets/partyPackUnarmed'
import { GB_PACK, GB_MERC_BODY } from '../renderer/assets/gbPack'
import { mercPalette, gbMercPalette, type MercPalette } from '@core/mercColors'

export interface SpriteSet {
  /** Stable id. Systems reference this, so treat it as a public name. */
  id: string
  /** archetype -> pose -> ordered frames. */
  bodies: Record<string, Record<string, string[]>>
  /**
   * The same bodies without weapons, for CONFIG > WEAPONS: OFF. Same poses and
   * frame counts. Optional: a set that has none draws its own bodies either way.
   */
  unarmed?: Record<string, Record<string, string[]>>
  /** The mercenary template, tinted per subagent at runtime. */
  merc: Record<string, string[]>
  /**
   * How a hired hand is coloured. A set drawn for hardware with no hue needs a
   * different scheme than one with 54 colours, so the palette travels WITH the
   * art rather than being chosen beside it.
   */
  palette: (seed?: string | null) => MercPalette
}

export const NES_SPRITES: SpriteSet = {
  id: 'nes',
  bodies: PARTY_PACK,
  unarmed: PARTY_PACK_UNARMED,
  merc: MERC_BODY,
  palette: mercPalette,
}

export const GB_SPRITES: SpriteSet = {
  id: 'gb',
  bodies: GB_PACK,
  merc: GB_MERC_BODY,
  palette: gbMercPalette,
}

export { PARTY_MERC_POSE }

const SETS: Record<string, SpriteSet> = {
  [NES_SPRITES.id]: NES_SPRITES,
  [GB_SPRITES.id]: GB_SPRITES,
}

/** The bodies a set draws with weapons on or off. */
export function bodiesFor(set: SpriteSet, weapons: boolean): Record<string, Record<string, string[]>> {
  return weapons ? set.bodies : (set.unarmed ?? set.bodies)
}

export function getSpriteSet(id: string | null | undefined): SpriteSet {
  return (typeof id === 'string' && SETS[id]) || NES_SPRITES
}

export function registerSpriteSet(set: SpriteSet): boolean {
  if (SETS[set.id]) return false
  SETS[set.id] = set
  return true
}

