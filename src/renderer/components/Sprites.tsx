/**
 * Pixel sprites, from the one sprite pack (renderer/assets/partyPack).
 *
 * There used to be four packs behind a cycling toggle, for judging ours against
 * licensed reference art. That comparison is settled, so the alternates and the
 * toggle are gone; a `pack` prop that can only hold one value is not a choice.
 *
 * A session's sprite is pane identification: the MODEL picks the family and the
 * session id picks the archetype within it (core/archetypes). Every archetype has
 * a distinct silhouette and its own weapon; poses are real drawings, not
 * transforms - the attack leans in with the arm extended, the kneel kneels.
 */

import type { MercState } from '@shared/types'
import { spritePlayback, type SpritePose } from '@core/animation'
import { archetypeFor, familyFor, type Archetype } from '@core/archetypes'
import { mercPalette } from '@core/mercColors'
import {
  MERC_HAIR_SRC,
  MERC_CLOTH_SRC,
  MERC_SKIN_SRC,
} from '../assets/partyPack'
import { bodiesFor, getSpriteSet, PARTY_MERC_POSE, type SpriteSet } from '../../sprites'
import { createContext, useContext, useEffect, useState } from 'react'

/**
 * Which sprite set is on screen.
 *
 * A CONTEXT rather than a prop, because the alternative is threading a system id
 * through the party rail, the quest rail, the merc band and the stage to reach
 * leaves that only ever want one global answer. The sets are interchangeable by
 * construction - same eleven bodies, same poses, same canvas - so the only thing
 * that has to travel is which film we are shooting on.
 */
export const SpriteSetContext = createContext<string>('nes')

/**
 * CONFIG > WEAPONS. A context for the same reason the set is: every sprite on
 * every screen follows one global answer, and it changes live.
 */
export const WeaponsContext = createContext<boolean>(true)

/** The set on screen, or the flagship's if the system named one nobody installed. */
function useSprites(): SpriteSet {
  return getSpriteSet(useContext(SpriteSetContext))
}


// Compatibility alias: earlier code named the family after the classic four.
export { familyFor as spriteClassFor }

const CRISP = { shapeRendering: 'crispEdges' as const, flexShrink: 0 }

/** Draw a char grid as SVG rects. Unknown chars render as nothing, deliberately. */
export function PixelGrid({
  grid,
  palette,
  width,
  height,
}: {
  grid: string[]
  palette: Record<string, string>
  width: number
  height: number
}) {
  const rows = grid.length
  const cols = grid[0]?.length ?? 0
  return (
    <svg viewBox={`0 0 ${cols} ${rows}`} width={width} height={height} style={CRISP} aria-hidden="true">
      {grid.flatMap((row, y) =>
        [...row].map((ch, x) => {
          const fill = ch === '.' ? undefined : palette[ch]
          return fill ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill={fill} /> : null
        }),
      )}
    </svg>
  )
}

export function Sprite({
  model,
  seed,
  size = 34,
  height,
  pose = 'idle',
  archetype,
  animations = true,
}: {
  /** BATTLE ANIMATIONS. Off, a pose holds its telling cel rather than playing. */
  animations?: boolean
  model: string | null | undefined
  /** Usually the session id - picks the archetype within the model's family. */
  seed?: string | null
  size?: number
  /**
   * Rendered height in px, when the caller needs to control it exactly.
   *
   * `size` is NOT the height: the art is 36x52, so a sprite drawn from `size`
   * comes out 1.6x taller than the number suggests. In the party rail that
   * silently made the sprite taller than the text beside it, and because the
   * sprite spans all three rows, the grid pushed the rows apart to fit - which
   * read as unexplained empty space under the session name.
   */
  height?: number
  /** attack swings the weapon, kneel is the low-HP stance, victory hails. */
  pose?: SpritePose
  /** Explicit override, for rendering a specific body. */
  archetype?: Archetype
}) {
  const arch = archetype ?? archetypeFor(model, seed)
  const set = useSprites()
  const bodies = bodiesFor(set, useContext(WeaponsContext))
  const frames = bodies[arch]?.[pose] ?? bodies[arch]?.['idle']
  const [ref, onScreen] = useOnScreen()
  if (!frames || frames.length === 0) return null
  const play = spritePlayback({ pose, animations, onScreen })
  return (
    <AnimatedSprite
      imgRef={ref}
      frames={frames}
      // victory plays as well as attack. Its FIRST cel is nearly identical to
      // idle and the raised arm is only in the second, so rendering frame 0
      // statically showed no change at all - the pose has to run to read.
      playing={play.playing}
      // ...and the hail REPEATS, because the condition it reports persists until
      // you deal with it. An attack is a one-shot reaction to something that
      // already happened; holding the last cel is right there and wrong here -
      // the hail would freeze on its last drawn frame and stop being a signal.
      loop={play.loop}
      still={play.still}
      size={size}
      height={height}
      // LUNGE_MS is 360 over two cels; the source art's own GIFs run 300.
      frameMs={150}
    />
  )
}

/** A cel's natural size, decoded once per frame. */
const celSize = new Map<string, { w: number; h: number }>()

/**
 * WHERE A CHARACTER'S BODY IS, as an offset from the middle of its image.
 *
 * The cels are wider than the people in them: the first 36 source columns are
 * the body, and a weapon held out to the right widens the image past that. A
 * label centred on the image therefore sat under the sword, not the person, so
 * the model chip is centred on the BODY instead. Measured, not hard-coded: the
 * offset follows whatever the set and the WEAPONS setting draw (0 on Handheld,
 * whose cels are no wider than the body). Read off the idle cel only, so the
 * chip does not move when an attack cel is wider.
 */
export const BODY_COLUMNS = 36

/** The pure part: px from the image's centre to the body's, at a drawn height. */
export function bodyOffset(w: number, h: number, height: number): number {
  if (!w || !h) return 0
  const scale = height / h
  return (Math.min(BODY_COLUMNS, w) / 2 - w / 2) * scale
}

export function useSpriteBodyDx(archetype: Archetype, height: number): number {
  const set = useSprites()
  const bodies = bodiesFor(set, useContext(WeaponsContext))
  const src = bodies[archetype]?.['idle']?.[0] ?? null
  const [size, setSize] = useState<{ w: number; h: number } | null>(() => (src ? celSize.get(src) ?? null : null))
  useEffect(() => {
    if (!src) return setSize(null)
    const hit = celSize.get(src)
    if (hit) return setSize(hit)
    let live = true
    const img = new Image()
    img.onload = () => {
      const got = { w: img.naturalWidth, h: img.naturalHeight }
      celSize.set(src, got)
      if (live) setSize(got)
    }
    img.src = src
    return () => { live = false }
  }, [src])
  return size ? bodyOffset(size.w, size.h, height) : 0
}

/** Is this element on screen, in a window that is showing? */
function useOnScreen(): [(el: HTMLImageElement | null) => void, boolean] {
  const [el, setEl] = useState<HTMLImageElement | null>(null)
  const [inView, setInView] = useState(true)
  const [shown, setShown] = useState(() => !document.hidden)
  useEffect(() => {
    if (!el) return
    const seen = new IntersectionObserver((entries) => setInView(entries.some((e) => e.isIntersecting)))
    seen.observe(el)
    return () => seen.disconnect()
  }, [el])
  useEffect(() => {
    const onChange = () => setShown(!document.hidden)
    document.addEventListener('visibilitychange', onChange)
    return () => document.removeEventListener('visibilitychange', onChange)
  }, [])
  return [setEl, inView && shown]
}

/**
 * Plays an ordered frame list. Static poses render frame 0 and never start a timer.
 */
function AnimatedSprite({
  imgRef,
  still = 'first',
  frames,
  playing,
  loop = false,
  size,
  height,
  frameMs = 55,
}: {
  imgRef?: (el: HTMLImageElement | null) => void
  /** Which cel to hold when not playing. */
  still?: 'first' | 'last'
  frames: string[]
  playing: boolean
  /** Run the cels forever rather than holding the last one. */
  loop?: boolean
  size: number
  height?: number
  /** Cel duration. */
  frameMs?: number
}) {
  const [i, setI] = useState(0)
  useEffect(() => {
    if (!playing || frames.length < 2) {
      setI(still === 'last' ? frames.length - 1 : 0)
      return
    }
    let f = 0
    const t = setInterval(() => {
      f += 1
      if (f >= frames.length) {
        if (loop) {
          f = 0
          setI(0)
          return
        }
        // Play once and hold the last cel; the caller unmounts us when it is over.
        clearInterval(t)
        setI(frames.length - 1)
        return
      }
      setI(f)
    }, frameMs)
    return () => clearInterval(t)
  }, [playing, loop, frames, frameMs, still])

  return (
    <img
      ref={imgRef}
      src={frames[Math.min(i, frames.length - 1)]}
      height={height ?? size * 1.6}
      style={{ imageRendering: 'pixelated', display: 'block', flexShrink: 0, width: 'auto' }}
      /* NOT DRAGGABLE. An image is draggable by default, and the sprite is the
         most obvious thing to grab on a party card - so grabbing the character
         started a native image drag instead of the card's own, which is a
         different drag with different rules. The card is the handle. */
      draggable={false}
      alt=""
    />
  )
}

/** Parse '#rrggbb' once, into the byte triple the pixel loop compares against. */
function triple(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff]
}

const SRC_HAIR = triple(MERC_HAIR_SRC)
const SRC_CLOTH = triple(MERC_CLOTH_SRC)
const SRC_SKIN = triple(MERC_SKIN_SRC)

/**
 * Recoloured merc frames, keyed by frame+palette. Module-level and unbounded on
 * purpose: the key space is 4 poses x 6 frames x 120 palettes, every entry is a
 * ~700-byte sprite, and a session's mercs churn through only a handful of them.
 */
const mercCache = new Map<string, string>()

/**
 * Swap the template's three source colours for this merc's palette.
 *
 * Canvas rather than a CSS filter because the swap is a PALETTE map, not a hue
 * rotation - hair, clothing and skin move independently, and skin moves only within
 * its own curated range. A filter cannot separate flat colours like that. Returns null until the image decodes; the caller draws the
 * untinted template for that one frame rather than flashing an empty box.
 */
function recolourMerc(src: string, pal: ReturnType<typeof mercPalette>): string | null {
  const key = `${src.length}:${src.slice(-24)}|${pal.hair}|${pal.cloth}|${pal.skin}`
  const hit = mercCache.get(key)
  if (hit) return hit

  const img = new Image()
  img.src = src
  if (!img.complete || !img.naturalWidth) return null

  const cv = document.createElement('canvas')
  cv.width = img.naturalWidth
  cv.height = img.naturalHeight
  const cx = cv.getContext('2d', { willReadFrequently: true })
  if (!cx) return null
  cx.drawImage(img, 0, 0)

  const data = cx.getImageData(0, 0, cv.width, cv.height)
  const d = data.data
  const hair = triple(pal.hair)
  const cloth = triple(pal.cloth)
  const skin = triple(pal.skin)
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue
    const r = d[i]!, g = d[i + 1]!, b = d[i + 2]!
    let to: [number, number, number] | null = null
    if (r === SRC_HAIR[0] && g === SRC_HAIR[1] && b === SRC_HAIR[2]) to = hair
    else if (r === SRC_CLOTH[0] && g === SRC_CLOTH[1] && b === SRC_CLOTH[2]) to = cloth
    else if (r === SRC_SKIN[0] && g === SRC_SKIN[1] && b === SRC_SKIN[2]) to = skin
    if (to) {
      d[i] = to[0]
      d[i + 1] = to[1]
      d[i + 2] = to[2]
    }
  }
  cx.putImageData(data, 0, 0)
  const out = cv.toDataURL('image/png')
  mercCache.set(key, out)
  return out
}

/** Frames tinted for one merc. Re-runs only when the agent or the pose changes. */
function useMercFrames(
  frames: string[],
  seed?: string | null,
  palette: (seed?: string | null) => ReturnType<typeof mercPalette> = mercPalette,
): string[] {
  const [tinted, setTinted] = useState<string[] | null>(null)
  useEffect(() => {
    let live = true
    const pal = palette(seed)
    // Decode first: recolourMerc needs naturalWidth, which is 0 until the image
    // has loaded even for a data URI.
    void Promise.all(
      frames.map(
        (f) =>
          new Promise<void>((res) => {
            const im = new Image()
            im.onload = im.onerror = () => res()
            im.src = f
          }),
      ),
    ).then(() => {
      if (!live) return
      const out = frames.map((f) => recolourMerc(f, pal) ?? f)
      setTinted(out)
    })
    return () => {
      live = false
    }
  }, [frames, seed, palette])
  return tinted ?? frames
}

/**
 * The mercenary. It draws the ONE body reserved for it - never a party archetype,
 * so a hired hand can never be mistaken for a session - and tints that body from
 * its agentId, so two mercs on the same session do not look alike. It stays
 * subordinate by SIZE, not by being a lesser drawing. State picks the pose: joined
 * stands, working walks, paid celebrates, left is the source art's own Stone cel.
 *
 */
export function MercSprite({
  state,
  size = 20,
  seed,
}: {
  state: MercState
  size?: number
  /** The agentId. Fixes this merc's colours for as long as it is on the rail. */
  seed?: string | null
}) {
  const { merc, palette } = useSprites()
  const template = merc[PARTY_MERC_POSE[state] ?? 'idle'] ?? merc['idle']!
  const frames = useMercFrames(template, seed, palette)
  return <AnimatedSprite frames={frames} playing={state === 'paid'} size={size} frameMs={150} />
}

/**
 * THE MERCENARY MARK — rank stripes.
 *
 * This was a SWORD, and a sword is the wrong noun for what the chip counts. The
 * rail's claim about subagents is that they are hands you HIRE - the band hangs
 * under the member that hired them, they arrive, they are paid, they leave - and
 * a blade says the opposite: that the number beside it counts weapons. Chevrons
 * are what an army puts on a sleeve to say how many, which is the sentence this
 * chip is actually in.
 *
 * NINE BY NINE, and nothing narrower than two pixels. The old mark was a single
 * diagonal on a 7x7 grid, which reads as a slash rather than as a thing; more to
 * the point it disappeared in the promo, where the same drawing is played
 * through a CRT bloom. Sixteen candidates were drawn for this slot and every one
 * that failed failed on that rule, so the rule outranks the grid.
 *
 * Drawn rather than set as a glyph so it renders everywhere - the label face is
 * a pixel font with no icons in it - and ONE drawing shared with the
 * trailer: an advert showing a mark the app
 * does not have is an advert for a different product.
 */
const MERC_MARK = [
  '...###...',
  '..##.##..',
  '.##...##.',
  '##.....##',
  '.........',
  '...###...',
  '..##.##..',
  '.##...##.',
  '##.....##',
]

export function MercIcon({ size = 13, color = 'var(--hn-merc)' }: { size?: number; color?: string }) {
  return (
    <svg viewBox="0 0 9 9" width={size} height={size} style={CRISP} aria-hidden="true">
      {MERC_MARK.flatMap((row, y) =>
        [...row].map((ch, x) =>
          ch === '#' ? <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill={color} /> : null,
        ),
      )}
    </svg>
  )
}
