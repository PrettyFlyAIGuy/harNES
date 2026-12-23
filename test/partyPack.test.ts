import { describe, it, expect } from 'vitest'
import { PARTY_PACK } from '../src/renderer/assets/partyPack'
import { ALL_ARCHETYPES } from '@core/archetypes'

/** PNG header: width at bytes 16..19, height at 20..23. */
function size(uri: string): { w: number; h: number } {
  const b = Buffer.from(uri.split(',')[1]!, 'base64')
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }
}

describe('the armed party pack', () => {
  it('every cel of a class is the same width (24 logical columns, 48 px)', () => {
    for (const a of ALL_ARCHETYPES) {
      const widths = new Set<number>()
      for (const frames of Object.values(PARTY_PACK[a]!)) for (const f of frames) widths.add(size(f).w)
      expect([a, [...widths]]).toEqual([a, [48]])
    }
  })

  it('no cel is taller than its class idle, so the rail never rescales a character', () => {
    for (const a of ALL_ARCHETYPES) {
      const idleH = size(PARTY_PACK[a]!.idle![0]!).h
      for (const frames of Object.values(PARTY_PACK[a]!)) for (const f of frames) expect(size(f).h).toBeLessThanOrEqual(idleH)
    }
  })

  it('every class holds its weapon at rest and in both cels of the hail', () => {
    for (const a of ALL_ARCHETYPES) {
      const p = PARTY_PACK[a]!
      expect(p.idle, a).toHaveLength(1)
      // The hail alternates armed idle with the raised cel, so the weapon never blinks.
      expect(p.victory, a).toHaveLength(2)
      expect(p.victory![0], a).toBe(p.idle![0])
      expect(p.victory![1], a).not.toBe(p.idle![0])
      // The lunge: wind-up then strike, both distinct from idle.
      expect(p.attack!.length, a).toBe(2)
      expect(p.attack![0], a).not.toBe(p.idle![0])
      expect(p.attack![1], a).not.toBe(p.attack![0])
      // Walk's first cel is the armed idle (the source's walk_0 is idle_0).
      expect(p.walk![0], a).toBe(p.idle![0])
      expect(p.kneel, a).toHaveLength(1)
    }
  })
})

import { PARTY_PACK_UNARMED } from '../src/renderer/assets/partyPackUnarmed'
import { NES_SPRITES, GB_SPRITES, bodiesFor } from '../src/sprites'

describe('the unarmed party pack (CONFIG > WEAPONS: OFF)', () => {
  it('has exactly the armed pack\'s classes, pose names and frame counts', () => {
    expect(Object.keys(PARTY_PACK_UNARMED).sort()).toEqual(Object.keys(PARTY_PACK).sort())
    for (const a of Object.keys(PARTY_PACK)) {
      const shape = (p: Record<string, string[]>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, v.length]))
      expect([a, shape(PARTY_PACK_UNARMED[a]!)]).toEqual([a, shape(PARTY_PACK[a]!)])
    }
  })

  it('is genuinely different art, and one width per class so poses do not jump', () => {
    for (const a of ALL_ARCHETYPES) {
      expect(PARTY_PACK_UNARMED[a]!.idle![0], a).not.toBe(PARTY_PACK[a]!.idle![0])
      const widths = new Set<number>()
      for (const [pose, frames] of Object.entries(PARTY_PACK_UNARMED[a]!)) {
        if (pose === 'dead') continue // lying down is wider in both sets
        for (const f of frames) widths.add(size(f).w)
      }
      expect([a, widths.size]).toEqual([a, 1])
    }
  })

  it('the sprite set swaps bodies by the setting, and a set with no unarmed art keeps its own', () => {
    expect(bodiesFor(NES_SPRITES, true)).toBe(PARTY_PACK)
    expect(bodiesFor(NES_SPRITES, false)).toBe(PARTY_PACK_UNARMED)
    expect(bodiesFor(GB_SPRITES, false)).toBe(GB_SPRITES.bodies)
  })
})

import { inflateSync } from 'node:zlib'
import { bodyOffset } from '../src/renderer/components/Sprites'

/** Decode one of the pack's PNGs (8-bit RGBA, non-interlaced - all the generator writes). */
function decode(uri: string): { w: number; h: number; px: Uint8Array } {
  const b = Buffer.from(uri.split(',')[1]!, 'base64')
  const w = b.readUInt32BE(16)
  const h = b.readUInt32BE(20)
  expect([b[24], b[25], b[28]]).toEqual([8, 6, 0])
  const idat: Buffer[] = []
  for (let o = 8; o < b.length; ) {
    const len = b.readUInt32BE(o)
    const type = b.toString('ascii', o + 4, o + 8)
    if (type === 'IDAT') idat.push(b.subarray(o + 8, o + 8 + len))
    o += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  const stride = w * 4
  const px = new Uint8Array(h * stride)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)]!
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x]!
      const a = x >= 4 ? px[y * stride + x - 4]! : 0
      const up = y > 0 ? px[(y - 1) * stride + x]! : 0
      const c = x >= 4 && y > 0 ? px[(y - 1) * stride + x - 4]! : 0
      let pred = 0
      if (f === 1) pred = a
      else if (f === 2) pred = up
      else if (f === 3) pred = (a + up) >> 1
      else if (f === 4) {
        const p = a + up - c
        const pa = Math.abs(p - a), pb = Math.abs(p - up), pc = Math.abs(p - c)
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? up : c
      }
      px[y * stride + x] = (v + pred) & 0xff
    }
  }
  return { w, h, px }
}

describe('WEAPONS on or off, the body is drawn in the same place', () => {
  // The renderer draws a cel at a fixed height, width auto, centred in its slot
  // (and the model chip is offset by bodyOffset from the cel's size). So the body
  // lands on the same screen pixels in both modes exactly when the two cels share
  // a canvas AND the body sits at the same coordinates on it.

  it('every unarmed cel has its armed cel\'s canvas, so it renders at the same scale, centre and chip offset', () => {
    for (const a of ALL_ARCHETYPES) {
      for (const [pose, frames] of Object.entries(PARTY_PACK[a]!)) {
        frames.forEach((f, k) => {
          const armed = size(f)
          const bare = size(PARTY_PACK_UNARMED[a]![pose]![k]!)
          expect([a, pose, k, bare]).toEqual([a, pose, k, armed])
          expect(bodyOffset(bare.w, bare.h, 40)).toBe(bodyOffset(armed.w, armed.h, 40))
        })
      }
    }
  })

  it('the bare body lines up with the armed one pixel for pixel: no shift matches better than none', () => {
    // Derived, not declared: slide the unarmed body over the armed cel and count
    // the pixels that agree. The weapon covers some of the body and a few poses
    // borrow another body cel, so agreement is never
    // total - but the best alignment must be zero offset, for every class and cel.
    for (const a of ALL_ARCHETYPES) {
      for (const [pose, frames] of Object.entries(PARTY_PACK[a]!)) {
        frames.forEach((f, k) => {
          const A = decode(f)
          const U = decode(PARTY_PACK_UNARMED[a]![pose]![k]!)
          const body: number[] = []
          for (let i = 0; i < U.w * U.h; i++) if (U.px[i * 4 + 3]) body.push(i)
          const agree = (dx: number, dy: number) => {
            let n = 0
            for (const i of body) {
              const x = (i % U.w) + dx, y = Math.floor(i / U.w) + dy
              if (x < 0 || y < 0 || x >= A.w || y >= A.h) continue
              const j = (y * A.w + x) * 4
              if (A.px[j] === U.px[i * 4] && A.px[j + 1] === U.px[i * 4 + 1] && A.px[j + 2] === U.px[i * 4 + 2] && A.px[j + 3] === U.px[i * 4 + 3]) n++
            }
            return n
          }
          const still = agree(0, 0)
          let best = { n: still, dx: 0, dy: 0 }
          for (let dx = -12; dx <= 12; dx += 2) for (let dy = -6; dy <= 6; dy += 2) {
            const n = agree(dx, dy)
            if (n > best.n) best = { n, dx, dy }
          }
          expect([a, pose, k, best.dx, best.dy]).toEqual([a, pose, k, 0, 0])
          // And much of the body is literally the same pixels in the same place
          // (the lowest is the paladin wind-up, drawn on his raised-arm body: 48%).
          expect(still / body.length, `${a} ${pose} ${k}`).toBeGreaterThan(0.45)
        })
      }
    }
  })
})
