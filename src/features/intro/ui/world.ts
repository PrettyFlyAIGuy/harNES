/**
 * THE WORLD: the sizes, the camera, everything drawn on the canvas, and the clock
 * that runs one move at a time. The world is drawn small and scaled up by whole
 * pixels, so every edge stays square at any window size.
 */

import { BAR, answers, gridOf } from '../core'
import { CAST, clamp, found, mix, smooth, stateOf, type Cart, type Ctx, type Move, type Seg, type World } from './ctx'
import { WORDMARK } from './markup'

const DOOR = { w: 152, h: 78 }
const DOOR_Y = -148
const BG = '#101010'

/** The frames of the party, each class a row: idle, two of walking, two of cheering; and the same mirrored. */
function loadParty(sprites: Ctx['sprites']): { ready(): boolean; frame(row: number, col: number, flip: boolean): HTMLCanvasElement | null } {
  const cells: Array<Array<{ img: HTMLImageElement; out?: [HTMLCanvasElement, HTMLCanvasElement] }>> = CAST.map((name) => {
    const f = sprites[name] ?? {}
    const pick = (pose: string, i: number): string => f[pose]?.[i] ?? f['idle']?.[0] ?? ''
    return [pick('idle', 0), pick('walk', 0), pick('walk', 1), pick('victory', 0), pick('victory', 1)].map((src) => {
      const img = new Image()
      img.src = src
      return { img }
    })
  })
  return {
    ready: () => cells.every((r) => r.every((c) => c.img.complete)),
    frame(row, col, flip) {
      const cell = cells[row]?.[col]
      if (!cell?.img.naturalWidth) return null
      cell.out ??= [false, true].map((f) => {
        const c = document.createElement('canvas')
        c.width = 48
        c.height = 52
        const g = c.getContext('2d')!
        if (f) { g.translate(48, 0); g.scale(-1, 1) }
        // Feet on the ground, whatever the picture's height.
        g.drawImage(cell.img, 0, 52 - cell.img.naturalHeight)
        return c
      }) as [HTMLCanvasElement, HTMLCanvasElement]
      return cell.out[flip ? 1 : 0]
    },
  }
}

/** Two ranges of mountains: where each peak is, how high, how wide. They repeat. */
const PEAKS = [
  [[40, 64, 150], [190, 96, 190], [330, 58, 130], [470, 110, 230], [640, 72, 160], [790, 88, 180]],
  [[10, 40, 110], [120, 58, 130], [250, 36, 100], [360, 66, 150], [500, 44, 120], [610, 60, 140], [740, 38, 110], [840, 52, 120]],
] as const
function ridge(set: ReadonlyArray<readonly [number, number, number]>, at: number): number {
  let h = 0
  for (const [x, high, wide] of set) {
    const d = Math.abs((((at - x) % 900) + 1350) % 900 - 450)
    h = Math.max(h, high * (1 - d / (wide * 0.62)))
  }
  return h
}

/** The windows that crowd in during the story, then settle as the skyline behind the road. */
function makeWindows(): World['wins'] {
  let r = 7
  const rnd = (): number => { r = (r * 16807) % 2147483647; return r / 2147483647 }
  const out = Array.from({ length: 44 }, (_, i) => ({
    a: ((i * 9) % 23 + 0.2 + rnd() * 0.6) / 23,
    b: [0.1, 0.75, 0.4, 0.95, 0.22, 0.6, 0.85, 0.02, 0.5, 0.33, 0.7][(i * 4) % 11]! * 0.92 + rnd() * 0.08,
    w: 44 + Math.round(rnd() * 38), h: 26 + Math.round(rnd() * 26), n: rnd(), up: 0, fall: 0,
  }))
  out[0]!.w = 108
  out[0]!.h = 66
  return out
}

export function worldPart(x: Ctx): void {
  // The world's own numbers live on the shared object, so every part sees them move.
  const w: World = x
  const canvas = x.$('canvas') as HTMLCanvasElement
  const g = canvas.getContext('2d')!
  const mark = new Image()
  mark.src = WORDMARK
  const cast = loadParty(x.sprites)
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let dpr = 1
  /** Device pixels to one of the world's. */
  let K0 = 1

  // --- sizes ---
  const css = (k: string, v: string | number): void => x.host.root.style.setProperty(k, String(v))
  /** The title, the shelf and the terminal: everything read or pressed there grows with the window. */
  function scale(): void {
    const { W, H } = w
    const t = Math.round(Math.max(17, Math.min(W / 66, H / 40)))
    w.U = {
      t, n: Math.max(16, Math.round(t * 0.86)),
      h: Math.round(28 + 36 * Math.pow(Math.max(0, t - 17) / 12, 0.8)),
      l: Math.max(16, Math.round(t * 0.95)),
      b: Math.max(48, Math.ceil(t * 2.96)),
      e: Math.max(3, Math.round(t / 7)),
      nav: BAR * w.p,
      cw: Math.round(Math.min((W - t * 3.4) / 2, t * 21.5)),
    }
    for (const k of ['t', 'h', 'l', 'b', 'e', 'nav'] as const) css(`--${k}`, `${w.U[k]}px`)
    const tight = H < 700
    css('--og', tight ? 0.22 : 0.6)
    css('--op', tight ? 0.35 : 0.9)
  }
  let grid = gridOf(1440, 900)
  function size(): void {
    const a = x.host.root.getBoundingClientRect()
    dpr = window.devicePixelRatio || 1
    w.W = a.width
    w.H = a.height
    grid = gridOf(w.W * dpr, w.H * dpr)
    w.p = grid.k / dpr
    K0 = grid.world
    w.s = K0 / dpr
    scale()
    const { W, H, U } = w
    // The window of the words. Its small letters are on whole pixels of their own.
    css('--p', `${w.p}px`)
    css('--high', grid.high)
    const ls = grid.high > 130 ? 20 : 18
    css('--ls', ls)
    w.line = ls * w.p
    css('--in', grid.narrow ? 10 : 12)
    css('--tx', grid.narrow ? 70 : 124)
    css('--sm', `${(Math.max(1, Math.floor(grid.k * 0.75)) * 56) / 3 / dpr}px`)
    w.vw = Math.ceil(W / w.s)
    w.vh = Math.ceil(H / w.s)
    w.G = Math.floor((H - (BAR + 6 + grid.high + 8) * w.p) / w.s)
    w.tall = w.G >= 175
    // The terminal is as wide as that window and ends where it ends; the signs over it stay in sight.
    x.$('tty').style.top = `${Math.round((w.G - (w.tall ? 138 : 122) + 38) * w.s)}px`
    w.pitch = Math.min(60, Math.floor((w.vw - 76) / 11))
    canvas.width = Math.round(W * dpr)
    canvas.height = Math.round(H * dpr)
    // Its size on the page, apart from its pixels: on a Retina screen there are two to each point.
    canvas.style.width = `${canvas.width / dpr}px`
    canvas.style.height = `${canvas.height / dpr}px`
    const tight = H < 700
    w.GY = { title: Math.round(w.vh * (tight ? 0.68 : 0.66)), con: Math.round(w.vh * 0.79) }
    const far = Math.max(620, Math.round(w.vw * 1.3))
    w.X = { title: 0, st: [far, far * 2, far * 3, far * 3 + 132], con: far * 4 + 132, tv: far * 5 + 132 }
    const wn = Math.floor(clamp(Math.min((W * 0.54) / 48, H / (tight ? 50 : 44)), 6, 40))
    css('--wn', `${wn}px`)
    const gy = w.GY.title * w.s
    // On whole pixels: a line of text between two can leave its top edge behind when it changes.
    const px = (n: number): string => `${Math.round(n * dpr) / dpr}px`
    x.$('story').style.top = px(H * 0.075)
    x.$('logo').style.top = px(Math.max(14, (gy - 60 * w.s - wn * 13) * 0.5))
    x.$('version').style.top = px(H - U.l * 1.7)
    x.$('start').style.top = px(gy + Math.max(12 * w.s, (H - gy - U.l * 2 - U.b) / 2))
    faced = ''
    x.shelfFit()
    w.wake()
  }

  /** The member that speaks, at twice its size where there is room, in a frame of its own. */
  let faced = ''
  let facing: [number | string | null, number] = [null, 0]
  function face(who: number | string | null, pose = 0): void {
    facing = [who, pose]
    const im = who === null ? null : cast.frame(typeof who === 'string' ? CAST.indexOf(who as (typeof CAST)[number]) : who, pose, false)
    const key = `${who}:${pose}:${!!im}:${grid.k}`
    if (key === faced) return
    faced = key
    const c = x.$('face') as HTMLCanvasElement
    const z = grid.narrow ? 1 : 2
    const [cw, ch] = [z * 48 + 4, z === 2 ? grid.high - 24 : 60]
    const k = grid.k
    c.width = cw * k
    c.height = ch * k
    c.style.width = `${cw * w.p}px`
    c.style.height = `${ch * w.p}px`
    const f = c.getContext('2d')!
    f.imageSmoothingEnabled = false
    const box = (color: string, a: number, b: number, bw: number, bh: number): void => { f.fillStyle = color; f.fillRect(a * k, b * k, bw * k, bh * k) }
    box('#7c7c7c', 0, 0, cw, ch)
    // Nobody yet: the frame waits.
    box(who === null || who === -1 ? BG : '#3c3c46', 1, 1, cw - 2, ch - 2)
    if (im) {
      f.save()
      f.beginPath()
      f.rect(k, k, (cw - 2) * k, (ch - 2) * k)
      f.clip()
      f.drawImage(im, 2 * k, (z === 1 ? 6 : grid.high > 130 ? 3 : 4) * k, 48 * z * k, 52 * z * k)
      f.restore()
    } else if (who === null) {
      // A plain terminal has no member: its own prompt.
      const u = z * 3
      const [ox, oy] = [Math.round(cw / 2 - 4.5 * u), Math.round(ch / 2 - 2.5 * u)]
      for (const [a, b, bw] of [[0, 0, 1], [1, 1, 1], [2, 2, 1], [1, 3, 1], [0, 4, 1], [5, 4, 4]] as const) box('#58d854', ox + a * u, oy + b * u, bw * u, u)
    }
  }

  // --- the pencil ---
  let KK = 1
  let TX = 0
  let TY = 0
  /** Every rectangle is snapped to device pixels, so edges stay hard at any camera distance. */
  function R(c: string, px: number, py: number, pw: number, ph: number): void {
    const a = Math.round(px)
    const b = Math.round(py)
    const l = Math.round(a * KK + TX)
    const t = Math.round(b * KK + TY)
    g.fillStyle = c
    g.fillRect(l, t, Math.round((a + Math.round(pw)) * KK + TX) - l, Math.round((b + Math.round(ph)) * KK + TY) - t)
  }
  function pic(im: CanvasImageSource, px: number, py: number, pw: number, ph: number): void {
    const a = Math.round(px)
    const b = Math.round(py)
    const l = Math.round(a * KK + TX)
    const t = Math.round(b * KK + TY)
    g.drawImage(im, l, t, Math.round((a + pw) * KK + TX) - l, Math.round((b + ph) * KK + TY) - t)
  }

  /** Flat bands of blue, a moon, stars and two ranges, each slower than the one in front. `k`: how far it has come up. */
  function night(k: number): void {
    const { vw, vh, cam } = w
    const h = Math.max(Math.round(cam.gy), 40)
    KK = K0
    TX = 0
    TY = 0
    const bands = ['#070a18', '#0a0f24', '#0e1530', '#131c3e', '#19244c']
    const edge = [0, 0.3, 0.52, 0.7, 0.85, 1]
    bands.forEach((c, i) => {
      const y = Math.round(h * edge[i]!)
      R(c, 0, y, vw + 2, Math.round(h * edge[i + 1]!) - y)
      if (i) for (let q = (i % 2) * 2; q < vw; q += 4) R(c, q, y - 2, 2, 1)
    })
    for (let i = 0; i < 54; i++) {
      const q = ((i * 137 + i * i * 31) % (vw + 40) + (vw + 40) * 9 - Math.round(cam.x * 0.03)) % (vw + 40) - 20
      const y = (i * 53 + i * i * 7) % Math.round(h * 0.72)
      const big = i % 7 ? 1 : 2
      R(i % 7 ? '#5a6890' : i % 2 ? '#f8f8f8' : '#f8d878', q, y, big, big)
    }
    const mx = Math.round(vw * 0.84 - cam.x * 0.02)
    // Clear of the signs on the gates, or all behind them.
    const my = Math.round(h * (w.tall ? 0.13 : 0.225))
    // Not behind what stands in its place: the set, and what the Mac shows.
    const r = cam.x > w.X.con || (x.station === 1 && ['asking', 'fix', 'opened'].includes(x.bell())) ? 0 : 14
    for (let j = -r; j < r; j += 2) {
      const hw = Math.round(Math.sqrt(Math.max(0, r * r - (j + 1) * (j + 1))) / 2) * 2
      R('#e8e4d8', mx - hw, my + j, hw * 2, 2)
      if (hw > 4) R('#b8b4a8', mx + hw - Math.min(6, hw), my + j, Math.min(6, hw), 2)
    }
    if (r) R('#c8c4b8', mx - r * 0.5, my - r * 0.4, 6, 4)
    if (r) R('#c8c4b8', mx - 2, my + r * 0.3, 8, 4)
    if (r) R('#c8c4b8', mx - r * 0.4, my + r * 0.5, 4, 2)
    const f = Math.max(0.75, h / 220)
    ;([[0.07, '#222e58', '#8c98b8'], [0.16, '#0b1230', null]] as const).forEach(([slow, rock, snow], n) => {
      const off = Math.round(cam.x * slow)
      const shift = ((off % 4) + 4) % 4
      for (let c = 0; c <= vw + 4; c += 4) {
        const q = Math.floor((c + off) / 4) * 4
        const t = Math.round((ridge(PEAKS[n]!, q) * f - (1 - k) * 120) / 4) * 4
        if (t <= 0) continue
        R(rock, c - shift, h - t, 4, t)
        if (snow && t > 74 * f) R(snow, c - shift, h - t, 4, Math.min(14, t - 68 * f) + ((q / 4) % 2 ? 2 : 0))
      }
    })
    R(BG, 0, h, vw + 2, vh - h + 4)
  }

  // --- what stands on the road ---
  function terminal(px: number, py: number, pw: number, ph: number, c: string, n: number, hot: boolean): void {
    R(BG, px, py, pw, ph)
    R(c, px, py, pw, 2); R(c, px, py + ph - 2, pw, 2); R(c, px, py, 2, ph); R(c, px + pw - 2, py, 2, ph)
    R(c, px, py + 7, pw, 1)
    R(hot ? '#f83800' : c, px + 4, py + 4, 2, 1)
    for (let i = 0; i * 5 + 12 < ph - 5; i++) R(i === 0 && hot ? '#58d854' : c, px + 5, py + 12 + i * 5, (pw - 12) * (0.35 + 0.6 * ((n * 7 + i * 0.37) % 1)), 1)
    if (hot && Math.floor(w.clock / 400) % 2) R('#dcdcdc', px + 5, py + ph - 9, 4, 4)
  }
  /** Letters of the picture itself: signs and what the Mac shows. The plain face is drawn on its own pixels. */
  function text(face_: 'sign' | 'mac', said: string, px: number, py: number, color: string, mid = false): void {
    const size = face_ === 'sign' ? 8 * K0 : (Math.max(1, Math.floor(K0 * 0.75)) * 56) / 3
    g.font = `${size}px ${face_ === 'sign' ? "'Press Start 2P'" : "'Jersey 10'"}`
    g.textBaseline = 'alphabetic'
    g.fillStyle = color
    const l = mid ? Math.round((px * KK + TX - g.measureText(said).width / 2)) : Math.round(px * KK + TX)
    g.fillText(said, l, Math.round(py * KK + TY))
  }
  function gate(px: number, open: number, name: string, said: string, c: string, chosen: boolean): void {
    R('#4a4a52', px - 46, -112, 12, 112); R('#4a4a52', px + 34, -112, 12, 112)
    R('#7c7c84', px - 46, -112, 3, 112); R('#7c7c84', px + 34, -112, 3, 112)
    R('#5a5a60', px - 52, -6, 24, 6); R('#5a5a60', px + 28, -6, 24, 6)
    const bars = 92 - Math.round(open * 80)
    for (let i = 0; i < 5; i++) R(open ? '#8c8c94' : '#6c6c76', px - 28 + i * 13, -104, 4, bars)
    for (let j = 0; j * 26 < bars; j++) R('#5a5a64', px - 34, -98 + j * 26, 68, 3)
    if (open === 1) { R(c, px - 34, -90, 2, 84); R(c, px + 32, -90, 2, 84) }
    // Its sign, on the beam: whose gate it is, and what harNES found.
    const l = px - 58
    const t = w.tall ? -138 : -122
    const n = chosen ? 2 : 1
    R('#000000', l + 2, t + 3, 116, 30); R(chosen ? '#f8d878' : '#7c7c7c', l, t, 116, 30); R(BG, l + n, t + n, 116 - n * 2, 30 - n * 2)
    text('sign', name, px, t + 13, '#ffffff', true)
    R(c, l + 4, t + 16, 108, 10)
    text('sign', said, px, t + 25, said === '...' ? '#8c8c94' : BG, true)
    if (chosen) for (let i = 0; i < 5; i++) R('#f8d878', px - 5 + i, t - 9 + i, 11 - i * 2, 1)
  }
  /** Drawn a row at a time, so it swings from its crown. */
  function bell(px: number, lit: boolean): void {
    const h = w.tall ? 108 : 76
    const post = w.tall ? 180 : 132
    const half = Math.round(h * 0.53)
    const a0 = px - half - 9
    R('#5a5a60', a0, -post, 6, post); R('#8c8c94', a0, -post, 2, post); R('#5a5a60', a0 - 7, -5, 20, 5)
    R('#5a5a60', a0, -post, px - a0 + 8, 6); R('#8c8c94', a0, -post, px - a0 + 8, 2); R('#5a5a60', a0 + 6, 6 - post, 6, 6); R('#8c8c94', px - 1, 6 - post, 2, 6)
    const [hi, on, lo, un] = lit ? ['#fff6cc', '#f8d878', '#d8a83c', '#a87420'] : ['#f8d878', '#d8a83c', '#b07c24', '#74500c']
    const top = 15 - post
    const u = h / 40
    const sway = Math.sin(w.swing * 22) * w.swing * 14
    const wide = (t: number): number => (t < 0.14 ? 4 + 7 * Math.sqrt(t / 0.14) : t < 0.55 ? 11 + (t - 0.14) * 5 : t < 0.88 ? 13 + 7 * Math.pow((t - 0.55) / 0.33, 1.7) : 21)
    const cr = Math.max(2, Math.round(3 * u))
    R(lo!, px - cr, top - cr - 1, cr * 2, cr + 2); R('#0a0f24', px - Math.max(1, cr - 2), top - cr + 1, Math.max(2, cr * 2 - 4), Math.max(1, cr - 2))
    for (let y = 0; y < h; y++) {
      const t = y / h
      const a = Math.max(1, Math.round(wide(t) * u))
      const c = px + Math.round(sway * t)
      R(t > 0.88 ? lo! : on!, c - a, top + y, a * 2, 1)
      R(hi!, c - Math.round(a * 0.66), top + y, Math.max(1, Math.round(a * 0.2)), 1)
      R(lo!, c + Math.round(a * 0.28), top + y, Math.round(a * 0.42), 1)
      R(un!, c + Math.round(a * 0.7), top + y, a - Math.round(a * 0.7), 1)
      if (t > 0.84 && t <= 0.88) R(un!, c - a, top + y, a * 2, 1)
    }
    const e = Math.max(2, Math.round(4.5 * u))
    const c = px + Math.round(sway * 1.5)
    for (let y = 0; y <= e; y++) {
      const a = Math.round(Math.sqrt(e * e - y * y)) || 1
      R('#dcdcdc', c - a, top + h + y, a * 2, 1); R('#7c7c84', c + Math.round(a * 0.35), top + h + y, a - Math.round(a * 0.35), 1)
    }
    if (!lit) return
    for (const s of [-1, 1]) for (let n = 0; n < 2; n++) {
      const d = Math.round(h * 0.68) + n * 9
      const l = 10 + n * 6
      for (let j = -l; j < l; j++) R('#f8d878', px + s * (d - Math.round((j * j) / (l * 3.2))), Math.round(top + h * 0.5) + j, 2, 1)
    }
  }
  /** `k`: how far the flame has come. It catches, flares up over the sky and the road, and settles. */
  function lantern(px: number, lit: boolean, k = 1): void {
    if (lit && k < 1) {
      const flare = Math.round(Math.sin(Math.min(1, k * 1.15) * Math.PI) * 4)
      for (let n = flare; n > 0; n--) {
        const r = 12 + n * 11
        g.fillStyle = 'rgba(248,184,0,.13)'
        for (let j = -r; j < r; j += 4) {
          const half = Math.round(Math.sqrt(Math.max(0, r * r - (j + 2) * (j + 2))) / 4) * 4
          const [l, t] = [Math.round((px - half) * KK + TX), Math.round((-94 + j) * KK + TY)]
          g.fillRect(l, t, half * 2 * KK, 4 * KK)
        }
      }
    }
    if (lit) { const w2 = Math.round(22 * Math.min(1, k * 2)); R('#7a6a3a', px - w2, 2, w2 * 2, 4); R('#5e5230', px - w2 - 9, 6, w2 * 2 + 18, 4) }
    R('#5a5a60', px - 2, -78, 5, 78); R('#8c8c94', px - 2, -78, 2, 78); R('#5a5a60', px - 9, -5, 19, 5)
    R('#8c8c94', px - 13, -110, 27, 4); R('#8c8c94', px - 7, -115, 15, 5); R('#8c8c94', px - 11, -82, 23, 4)
    R('#8c8c94', px - 11, -106, 3, 24); R('#8c8c94', px + 9, -106, 3, 24); R('#17171a', px - 8, -106, 17, 24)
    if (!lit) return R('#6a6a74', px - 1, -88, 3, 5)
    if (k < 0.18) return R('#f8b800', px - 2, -92, 5, 8)
    R('#f8b800', px - 5, -101, 11, 17); R('#f8d878', px - 3, -97, 7, 12); R('#f8f8f8', px - 1, -92, 3, 6)
    for (const [a, b] of [[-24, -95], [22, -95], [-18, -116], [17, -116]] as const) R('#f8d878', px + a, b, 3, 2)
  }

  // --- what the Mac shows, drawn: a picture of it, and never taken for the real one ---
  const POINTER = ['X..........', 'XX.........', 'XoX........', 'XooX.......', 'XoooX......', 'XooooX.....', 'XoooooX....', 'XooooooX...', 'XoooooooX..', 'XooooooooX.', 'XoooooXXXXX', 'XooXooX....', 'XoX.XooX...', 'XX..XooX...', 'X....XooX..', '.....XXX...']
  function pointer(px: number, py: number): void {
    POINTER.forEach((r, j) => [...r].forEach((c, i) => { if (c !== '.') R(c === 'X' ? '#ffffff' : BG, px + i * 2, py + j * 2, 2, 2) }))
  }
  function sheet(px: number, py: number, pw: number, ph: number): void {
    R('#04060e', px + 3, py + 4, pw, ph); R('#dcdce0', px + 3, py, pw - 6, ph); R('#dcdce0', px, py + 3, pw, ph - 6); R('#dcdce0', px + 1, py + 1, pw - 2, ph - 2)
  }
  /** Black, with the word in white over a red line: harNES's icon as the Mac shows it. */
  function icon(px: number, py: number, z: number): void {
    R(BG, px + 1, py, z - 2, z); R(BG, px, py + 1, z, z - 2)
    if (mark.complete && mark.naturalWidth) pic(mark, px + 2, py + Math.round(z * 0.3), z - 4, Math.round(((z - 4) * mark.naturalHeight) / mark.naturalWidth))
    R('#f83800', px + 2, py + Math.round(z * 0.66), z - 4, Math.max(1, Math.round(z / 15)))
  }
  const macAt = (): [number, number] => [w.cam.x + w.vw / 2 - 8 - 186, (w.tall ? 18 : 10) - w.cam.gy]
  function message(): void {
    const [l, t] = macAt()
    sheet(l, t, 186, 70)
    icon(l + 9, t + 9, 30)
    text('mac', 'harNES', l + 46, t + 20, BG); text('mac', 'Notifications', l + 46, t + 35, '#50505a')
    R('#b8b8c0', l + 9, t + 47, 81, 16); R('#0a5ad0', l + 96, t + 47, 81, 16)
    text('mac', 'Options', l + 49, t + 59, BG, true); text('mac', 'Allow', l + 136, t + 59, '#ffffff', true)
    pointer(l + 154, t + 56)
  }
  function settings(): void {
    const [l, t] = macAt()
    sheet(l, t, 186, 78)
    text('mac', 'Notifications', l + 10, t + 15, BG)
    R('#b8b8c0', l + 8, t + 20, 170, 1)
    icon(l + 10, t + 25, 18)
    text('mac', 'harNES', l + 34, t + 38, BG)
    R('#f4f4f6', l + 8, t + 48, 170, 22)
    text('mac', 'Allow notifications', l + 14, t + 63, BG)
    R('#0a5ad0', l + 142, t + 53, 26, 12); R('#0a5ad0', l + 140, t + 55, 30, 8); R('#ffffff', l + 157, t + 54, 10, 10)
    pointer(l + 161, t + 59)
  }
  /** Up and to the right: where the real one flies in. It hops when the drawn one is pressed. */
  function there(px: number, py: number): void {
    const k = w.hop > 0 ? Math.round(Math.abs(Math.sin(w.hop * Math.PI * 3)) * 8) : 0
    const [a, b] = [px + k, py - k]
    for (let i = 0; i < 9; i++) R('#f8d878', a - 4 - i * 2, b + 4 + i * 2, 5, 3)
    R('#f8d878', a - 14, b, 18, 4); R('#f8d878', a, b, 4, 18)
  }
  function cartAt(px: number, py: number, k: number, p: Cart): void {
    for (const [a, b, cw, ch, c] of x.cartRects(p, true)) R(c, px + a * k, py + b * k, cw * k, ch * k)
  }
  /** Our console: an off-white hood over a black deck, one wide door in the middle under a red brow. */
  function machine(px: number): void {
    const f = (c: string, a: number, b: number, cw: number, ch: number): void => R(c, px + a, b, cw, ch)
    f('#2a2a2e', -150, -8, 40, 8); f('#2a2a2e', 110, -8, 40, 8)
    f('#b8b4a8', -176, -68, 352, 60); f('#e8e4d8', -176, -68, 352, 4); f('#8c887c', -176, -14, 352, 6)
    f('#e8e4d8', -164, -172, 328, 104); f('#f8f6ee', -164, -172, 328, 4); f('#f8f6ee', -164, -172, 4, 104); f('#b8b4a8', 160, -172, 4, 104)
    for (let i = 0; i < 7; i++) { f('#b8b4a8', -148 + i * 8, -160, 4, 56); f('#b8b4a8', 98 + i * 8, -160, 4, 56) }
    f('#1c1c20', -90, -166, 180, 126); f('#f83800', -90, -166, 180, 6); f('#3a3a3e', -90, -160, 180, 2)
    const o = DOOR_Y
    f(BG, -DOOR.w / 2, o, DOOR.w, DOOR.h)
    if (w.door > 0 && w.cam.z === 0) f('#f8d878', -DOOR.w / 2, o + DOOR.h - 2, DOOR.w, 2)
    if (w.inCart) {
      g.save()
      g.beginPath()
      g.rect(Math.round(Math.round(px - DOOR.w / 2) * KK + TX), Math.round(o * KK + TY), DOOR.w * KK, DOOR.h * KK)
      g.clip()
      cartAt(px - 26, o + 9 + w.cartDown * 8, 2, w.inCart)
      g.restore()
    }
    const h = Math.round(DOOR.h * (1 - w.door))
    const e = Math.round(w.door * 7)
    if (h > 2) {
      f('#34343a', -DOOR.w / 2 - e, o, DOOR.w + e * 2, h); f('#4c4c54', -DOOR.w / 2 - e, o, DOOR.w + e * 2, 2)
      f('#f83800', -DOOR.w / 2 - e, o + h - Math.max(3, h * 0.12), DOOR.w + e * 2, Math.max(2, h * 0.06))
      if (w.door < 0.2) {
        f('#7c7c84', -16, o + h - 20, 32, 4)
        if (mark.complete && mark.naturalWidth) pic(mark, px - 48, o + Math.round(h * 0.3), 96, 14)
      }
    }
    if (w.door > 0.05) {
      const u = Math.round(w.door * 15)
      f('#4c4c54', -DOOR.w / 2 - e, o - u, DOOR.w + e * 2, u); f('#6c6c74', -DOOR.w / 2 - e, o - u, DOOR.w + e * 2, 2); f('#f83800', -DOOR.w / 2 - e, o - u + 3, DOOR.w + e * 2, 2)
    }
    f('#2a2a2e', -160, -56, 60, 26); f(BG, -154, -50, 8, 14); f(w.lamp ? '#f83800' : '#4a1c10', -152, -48, 4, 10); f('#58585e', -138, -50, 30, 14); f('#7c7c84', -138, -50, 30, 2)
    f('#2a2a2e', 100, -56, 60, 26)
    for (const a of [108, 122, 136]) { f('#58585e', a, -48, 9, 10); f('#7c7c84', a, -48, 9, 2) }
    // Its stick, on a lead.
    f('#3a3a3e', 150, -20, 34, 2); f('#3a3a3e', 182, -20, 2, 16); f('#3a3a3e', 182, -5, 14, 2)
    f('#58585e', 194, -12, 44, 12); f('#7c7c84', 194, -12, 44, 2); f('#bcbcbc', 204, -22, 3, 11); f('#f83800', 201, -28, 9, 8)
    f('#f8d878', 216, -15, 5, 3); f('#3cbcfc', 223, -15, 5, 3); f('#58d854', 230, -15, 5, 3)
  }

  function thing(i: number): void {
    const at = w.X.st[i]! - 239
    if (i === 0) {
      ;(['claude', 'codex'] as const).forEach((a, j) => {
        const s = stateOf(x, a)
        const lit = w.lit[j]!
        gate(at + (j ? 368 : 200), s === 'ready' ? lit : 0, j ? 'CODEX' : 'CLAUDE CODE',
          !lit ? '...' : s === 'ready' ? 'READY' : s === 'signin' ? 'NOT SIGNED IN' : 'NOT FOUND',
          !lit ? '#24242a' : s === 'ready' ? '#58d854' : s === 'signin' ? '#f8d878' : '#f87858', x.choosing() && x.gate === a)
      })
    } else if (i === 1) {
      const b = x.bell()
      bell(at + 318, w.swing > 0 || !['first', 'fix', 'opened', 'focus', 'without'].includes(b))
      if (x.station !== 1 || x.run?.name === 'walk') return
      const [l, t] = macAt()
      if (b === 'asking') message()
      else if (b === 'fix' || b === 'opened') settings()
      if (b === 'seen' || b === 'now') there(l + 160, t + 26)
      else if (b === 'asking' && w.hop > 0) there(l + 178, t + 2)
    } else lantern(at + 278, x.extras[i - 2]!, x.run?.name === 'flame' && i === x.station ? w.glow : 1)
  }
  /** The set at the end of the road. The picture in it is the board itself, behind a hole in this one. */
  const setBox = (): { l: number; t: number; w: number; h: number } => {
    let h = w.G - 24
    let wide = Math.round((h * w.W) / w.H)
    const most = w.vw - 168
    if (wide > most) { wide = most; h = Math.round((wide * w.H) / w.W) }
    return { l: Math.round(w.X.tv - wide / 2), t: -15 - h, w: wide, h }
  }
  function tv(): void {
    const b = setBox()
    R('#8c887c', b.l + 18, -10, 16, 10); R('#8c887c', b.l + b.w - 34, -10, 16, 10)
    R('#e8e4d8', b.l - 7, b.t - 5, b.w + 14, b.h + 13); R('#f8f6ee', b.l - 7, b.t - 5, b.w + 14, 2); R('#b8b4a8', b.l - 7, b.t + b.h + 2, b.w + 14, 6)
    R('#000000', b.l - 2, b.t - 1, b.w + 4, b.h + 3)
    // Which side of the board is which, as far as this board shows it.
    const y = Math.max(b.t + 12, -w.G + (w.tall ? 64 : 40))
    const said = (what: string, mid: number, dir: 1 | -1): void => {
      text('sign', what, mid, y + 8, '#f8d878', true)
      R('#f8d878', mid - 10, y + 20, 20, 3)
      for (let i = 0; i < 4; i++) R('#f8d878', mid + dir * (10 + i * 2) - (dir < 0 ? 2 : 0), y + 15 + i * 2, 2, 13 - i * 4)
    }
    const side = (w.vw - b.w) / 2 - 7
    if (x.host.board.querySelector('.rail')) said('PARTY', b.l - 7 - side / 2, 1)
    if (x.host.board.querySelector('.quests')) said('QUEST LOG', b.l + b.w + 7 + side / 2, -1)
  }
  /** Where the board is while it is a picture: `k` from the set to the whole window. */
  function set(open: number, k: number): void {
    const b = setBox()
    const px = (n: number): number => Math.round(n * dpr) / dpr
    const l = px(mix((b.l - w.cam.x + w.vw / 2) * w.s, 0, k))
    const t = px(mix((b.t + w.cam.gy) * w.s, 0, k))
    const wide = mix(b.w * w.s, w.W, k)
    const h = mix(b.h * w.s, w.H, k)
    const board = x.host.board.style
    board.transformOrigin = '0 0'
    board.transform = `translate(${l}px,${t}px) scale(${wide / w.W})`
    // A picture is not pressed.
    board.pointerEvents = 'none'
    const mid = t + h / 2
    const half = Math.max(1, (h / 2) * open)
    const [a, z] = [px(mid - half), px(mid + half)]
    const root = x.host.root.style
    root.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l}px ${a}px, ${l + wide}px ${a}px, ${l + wide}px ${z}px, ${l}px ${z}px, ${l}px ${a}px)`
  }
  function unset(): void {
    const board = x.host.board.style
    board.transform = board.transformOrigin = board.pointerEvents = ''
  }

  const zEnd = (): number => Math.max(w.vw / DOOR.w, w.vh / DOOR.h)
  function draw(): void {
    const { vw, vh, cam, party, X } = w
    g.setTransform(1, 0, 0, 1, 0, 0)
    g.imageSmoothingEnabled = false
    g.fillStyle = BG
    g.fillRect(0, 0, canvas.width, canvas.height)
    const up = smooth(w.wins[5]!.fall)
    if (party.show && up > 0 && cam.z < 1) night(up)
    let z = 1
    if (cam.z > 0) {
      const E = zEnd()
      z = Math.pow(E, cam.z)
      const e = (z - 1) / (E - 1)
      KK = K0 * z
      TX = (mix(w.conX() - cam.x + vw / 2, vw / 2, e) - w.conX() * z) * K0
      TY = (mix(cam.gy + DOOR_Y + DOOR.h / 2, vh / 2, e) - (DOOR_Y + DOOR.h / 2) * z) * K0
    } else {
      KK = K0
      TX = Math.round(vw / 2 - cam.x) * KK
      TY = Math.round(cam.gy + w.shake) * K0
    }
    const L = cam.x - vw / 2
    if (z < 3) {
      w.wins.forEach((o, i) => {
        // They stay behind at the start of the road.
        if (!o.up || (o.fall === 1 && i * 64 > vw + 40)) return
        const k = smooth(o.fall)
        const px = mix(i ? (o.a * 0.94 + 0.03 - 0.5) * (vw - o.w - 20) - o.w / 2 : -o.w / 2, -vw / 2 + i * 64, k)
        const py = mix(i ? -o.h - 6 - o.b * (cam.gy * 0.6 - o.h) : -o.h - 30, -o.h, k * k)
        if (px < L - 120 || px > L + vw + 20) return
        const big = o.up < 1 ? 0.5 + 0.5 * o.up : 1
        terminal(px + (o.w * (1 - big)) / 2, py + (o.h * (1 - big)) / 2, o.w * big, o.h * big, o.fall > 0.5 ? '#34343a' : i ? '#7c7c84' : '#bcbcbc', o.n, o.fall < 0.5)
      })
    }
    if (party.show) {
      R('#7c7c84', L - 2, 0, vw + 4, 2)
      R('#2a2a2e', L - 2, 2, vw + 4, 4)
      for (let q = Math.floor(L / 32) * 32; q < L + vw; q += 32) { R('#4a4a50', q, 2, 18, 2); if (cam.x < 1) R('#4a4a50', q + 10, 8, 6, 1) }
    }
    if (cam.x > X.title && cam.z <= 0.6) for (let i = 0; i < 4; i++) if (Math.abs(cam.x - X.st[i]!) < vw * 1.1) thing(i)
    if (Math.abs(cam.x - X.tv) < vw) tv()
    if (cam.x > X.st[3]! && Math.abs(cam.x - X.con) < vw) {
      // Light on the road, in hard steps.
      if (w.door > 0.1 && !w.inCart && cam.z < 0.6) {
        ['#7a6a3a', '#5e5230', '#463e28', '#322e20', '#24221a'].forEach((c, b) => {
          const half = (DOOR.w / 2 + b * 20) * (0.5 + w.door * 0.5)
          R(c, w.conX() - half, 2 + b * 6, half * 2, 6)
        })
      }
      machine(w.conX())
    }
    if (party.show && cast.ready()) {
      // Single file on the road, two ranks at the console.
      const order = party.gather > 0.5 ? [0, 2, 4, 6, 8, 10, 1, 3, 5, 7, 9, 11] : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      for (const i of order) {
        const f = party.run ? 1 + (Math.floor(w.clock / 95) + i) % 2 : party.cheer ? 3 + (Math.floor(w.clock / 170) + i) % 2 : party.pose[i]!
        const im = cast.frame(i, f, party.flip)
        if (im) pic(im, party.x + party.at[i]! - 24, party.gather * (i % 2 ? 9 : 0) - 52, 48, 52)
      }
    }
    place(z)
  }

  /** The words move with the world. */
  function place(z: number): void {
    const { W, H, s, cam } = w
    x.$('titles').style.transform = `translate(${(w.X.title - cam.x) * s}px,${(cam.gy - w.GY.title) * s}px)`
    if (!x.$('gates').hidden) {
      // What can be pressed in the picture lies over what is drawn there.
      const over = (n: string, on: boolean, l: number, t: number, hw: number, hh: number): void => {
        const e = x.$(n)
        e.hidden = !on
        if (!on) return
        e.style.width = `${hw * s}px`
        e.style.height = `${hh * s}px`
        e.style.transform = `translate(${Math.round((l - cam.x + w.vw / 2) * s)}px,${Math.round((t + cam.gy) * s)}px)`
      }
      const rest = x.at === 'st'
      for (let j = 0; j < 2; j++) over(`gate${j}`, rest && x.station === 0 && x.choosing() && stateOf(x, j ? 'codex' : 'claude') !== 'ready', w.X.st[0]! - 239 + (j ? 368 : 200) - 58, w.tall ? -138 : -122, 116, w.tall ? 138 : 122)
      const [l, t] = macAt()
      over('mac', rest && x.station === 1 && x.bell() === 'asking', l, t, 186, 70)
    }
    const shelf = x.$('shelf')
    if (shelf.hidden) return
    if (cam.z >= 1) {
      shelf.style.transform = shelf.style.clipPath = ''
      return
    }
    const E = zEnd()
    const e = (z - 1) / (E - 1)
    const cx = mix((w.conX() - cam.x + w.vw / 2) * s, W / 2, e)
    const cy = mix((cam.gy + DOOR_Y + DOOR.h / 2) * s, H / 2, e)
    shelf.style.transform = `translate(${cx - W / 2}px,${cy - H / 2}px) scale(${z / E})`
    shelf.style.clipPath = `inset(${(1 - w.door) * 100}% 0 0 0)`
  }

  // --- one move at a time; a press finishes it ---
  interface Run { name: Move; segs: Seg[]; i: number; t0: number; begun: boolean; skip: boolean; all: boolean; done(): void }
  let run: Run | null = null
  const setRun = (r: Run | null): void => { run = r; x.run = r }
  function pump(now: number): void {
    while (run) {
      const r: Run = run
      const q = r.segs[r.i]!
      if (!r.begun) {
        r.begun = true
        if (r.skip) x.sfx.mute(!q.must)
        q.on?.()
      }
      const d = (q.must ? q.d : reduced.matches && !q.hold ? 0 : q.d * [1, 0.5, 0.17][x.hurry]!) * 1000
      const skip = r.all || (r.skip && !q.must)
      const k = skip || !d || q.until?.() ? 1 : Math.min(1, (now - r.t0) / d)
      q.f?.(q.lin ? k : smooth(k), k)
      if (k < 1) return
      q.off?.()
      r.t0 = q.until || skip ? now : r.t0 + d
      r.begun = false
      if (++r.i < r.segs.length) continue
      setRun(null)
      x.sfx.mute(false)
      r.done()
    }
  }
  /**
   * A press finishes the move under way, and the moves after it are short. It is
   * never kept for the next screen: a question is answered by a press of its own.
   */
  function press(): void {
    if (run) {
      if (run.name === 'story') x.hurry = Math.max(x.hurry, 1)
      else if (!['on', 'take', 'open', 'pan'].includes(run.name)) x.hurry = 2
      return x.finish()
    }
    if (x.at === 'title') return x.go(0)
    if (!answers(x.shown, performance.now(), false, x.after())) return
    if (x.at === 'st') {
      const act = x.dflt()?.dataset['act']
      if (act) x.answer(act)
    } else if (x.at === 'shelf') x.load()
    else if (x.at === 'board') x.take()
  }

  let frame = 0
  let last = 0
  let trod = 0
  /**
   * DRAWN ONLY WHILE SOMETHING MOVES. Whatever changes the picture calls wake(); a move
   * under way, a bell that swings and a hopping arrow keep it going, and then it is still.
   */
  const tick = (now: number): void => x.safely(() => {
    frame = 0
    w.clock = now
    if (w.swing > 0) w.swing = Math.max(0, w.swing - (now - last) / 900)
    if (w.hop > 0) w.hop = Math.max(0, w.hop - (now - last) / 1_100)
    last = now
    pump(now)
    if (x.over) return
    draw()
    face(...facing)
    if (!cast.ready()) w.wake()
    // Where it is, for whoever drives it in a test.
    const where = run ? `>${run.name}` : x.at === 'st' ? `st${x.station}` : x.at
    if (x.host.root.dataset['at'] !== where) x.host.root.dataset['at'] = where
    if (run || w.swing > 0 || w.hop > 0) w.wake()
  })
  let started = false
  function wake(): void {
    if (!started || frame || x.over) return
    // After a rest the clock starts again from now.
    if (!run && w.swing <= 0 && w.hop <= 0) last = performance.now()
    frame = requestAnimationFrame(tick)
  }

  Object.assign(x, {
    W: 0, H: 0, s: 1, vw: 0, vh: 0, pitch: 36, p: 3, line: 54, G: 138, tall: false,
    U: { t: 21, h: 43, l: 20, n: 18, b: 62, e: 3, nav: 60, cw: 400 },
    X: { title: 0, st: [0, 0, 0, 0], con: 0, tv: 0 }, GY: { title: 0, con: 0 },
    cam: { x: 0, gy: 0, z: 0 },
    party: { x: 0, at: CAST.map(() => 0), pose: CAST.map(() => 0), run: false, flip: false, gather: 0, cheer: false, show: false },
    wins: makeWindows(), door: 0, lamp: false, inCart: null, cartDown: 0,
    lit: [0, 0], swing: 0, shake: 0, clock: 0, hop: 0, glow: 1,
    conX: () => w.X.con + Math.min(96, w.vw / 2 - 250),
    gatherX: () => w.conX() - 178 - Math.min(118, Math.max(96, (w.conX() - 178 - w.X.con + w.vw / 2) / 2)),
    lineUp: () => CAST.map((_, i) => (i - 5.5) * w.pitch),
    still: () => reduced.matches,
    size, draw, wake, face, set, unset,
    play(name: Move, segs: Seg[], done: () => void) {
      setRun({ name, segs, i: 0, t0: performance.now(), begun: false, skip: false, all: false, done })
      x.at = name === 'story' ? 'story' : 'busy'
      last = performance.now()
      w.wake()
    },
    finish(all = false) {
      if (!run) return
      run.skip = true
      run.all ||= all
      x.sfx.mute(run.all || !run.segs[run.i]!.must)
      pump(performance.now())
    },
    press,
    tread() {
      if (w.clock - trod > 270) { trod = w.clock; x.sfx.step() }
    },
    start: () => { started = true; w.wake() },
    stop: () => { cancelAnimationFrame(frame); unset() },
  } satisfies World)
}
