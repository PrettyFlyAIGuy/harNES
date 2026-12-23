/** THE WAY IN: up to the console, through its door, and the shelf inside it. */

import { labelArt, labelColor, projectName, sortProjects, visibleProjects } from '@core/projects'
import { AGENTS, AGENT_WORDS, type AgentId } from '../core'
import { BUTTONS, WORDS, line as say } from '../words'
import { clamp, esc, found, mix, smooth, stateOf, type Cart, type Ctx } from './ctx'

/** The most projects the shelf shows; a small window shows fewer, larger. */
const MOST = 9
const PROMPT = [[11, 3, 11, 1], [12, 6, 1.4, 1.4], [13.4, 7.4, 1.4, 1.4], [14.8, 8.8, 1.4, 1.4], [13.4, 10.2, 1.4, 1.4], [12, 11.6, 1.4, 1.4], [17, 11.6, 4, 1.4]] as const

type Rect = [number, number, number, number, string]

/** A cartridge, in its own 26 by 32 grid. */
export function cartRects(p: Cart, bright = false): Rect[] {
  const up = p.cur || bright
  const [face, lit, dim] = p.term ? (up ? ['#5c5c68', '#8c8c98', '#3a3a44'] : ['#3c3c46', '#5c5c68', '#26262c'])
    : up ? ['#d8d8d8', '#f8f8f8', '#a8a8a8'] : p.folder ? ['#6c6c6c', '#8a8a8a', '#4c4c4c'] : ['#8a8a8a', '#a8a8a8', '#6c6c6c']
  const o: Rect[] = [
    [0, 24, 26, 8, face!], [0, 24, 26, 1, lit!], [0, 31, 26, 1, dim!], [7, 27, 12, 3, '#3c3c3c'],
    [2, 2, 22, 22, face!], [3, 1, 20, 1, lit!], [2, 2, 1, 22, lit!], [23, 2, 1, 22, dim!],
  ]
  for (let i = 0; i < 6; i++) o.push([4, 4 + i * 3, 5, 2, dim!])
  o.push([11, 3, 11, 15, '#101010'])
  if (p.blank !== undefined) {
    o.push([11, 3, 11, 20, '#f8ecc0'])
    const top = Math.round(p.blank * 15)
    if (top) o.push([11, 3, 11, top, '#101010'])
  }
  if (p.first) o.push([11, 18, 11, 5, '#f8ecc0'])
  if (p.blank === 0) return o
  if (p.term) return [...o, ...PROMPT.map((q): Rect => [q[0], q[1], q[2], q[3], '#58d854'])]
  const art: Rect[] = []
  if (p.folder) art.push([11, 3, 11, 1, '#f8d878'], [12.5, 7, 4, 1.5, '#f8d878'], [12.5, 8.5, 8, 6, '#f8d878'], [14, 10, 5, 3, '#101010'])
  else {
    // The picture this project has on harNES's own shelf.
    const path = p.path ?? p.name
    art.push([11, 3, 11, 1, labelColor(path)])
    labelArt(path).forEach((c, j) => { if (c) art.push([12 + (j % 4) * 2.25, 6 + Math.floor(j / 4) * 2.6, 2.25, 2.6, c]) })
  }
  const printed = p.blank !== undefined && p.blank < 1 ? 3 + p.blank * 15 + 0.1 : Infinity
  return [...o, ...art.filter((r) => r[1] + r[3] <= printed)]
}
export const cartSvg = (p: Cart): string =>
  `<svg viewBox="0 0 26 32" aria-hidden="true">${cartRects(p).map(([a, b, w, h, c]) => `<rect x="${a}" y="${b}" width="${w}" height="${h}" fill="${c}"/>`).join('')}</svg>`

/** `/Users/me/code/app` as `~/code/app`. */
const short = (path: string): string => path.replace(/^\/Users\/[^/]+/, '~')
/** A path keeps its beginning and its end: the end says which folder. */
const middle = (s: string, n: number): string => {
  if (s.length <= n) return s
  const end = Math.ceil((n - 1) * 0.65)
  return `${s.slice(0, n - 1 - end)}…${s.slice(-end)}`
}
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s)

export function wayInPart(x: Ctx): void {
  let shown: Ctx['projects'] = []
  let fit = MOST
  /** -1 until somebody chooses between the two ways to start. */
  let kind = -1
  /** The agent was chosen by hand: a new look does not change it. */
  let agentChosen = false

  Object.assign(x, { items: [], cur: 0, agent: 'claude' })
  x.cartRects = cartRects
  x.svg = cartSvg

  const carts = (): HTMLElement[] => x.all('.icart')
  x.toConsole = () => {
    const { cam, party } = x
    const f = { x: cam.x, gy: cam.gy, at: [...party.at] }
    const gx = x.gatherX()
    x.$('say').hidden = true
    x.station = 4
    x.marks(4)
    x.shelfFit()
    x.play('door', [
      {
        d: 1.9,
        on: () => { party.run = true },
        f: (e, l) => {
          const k = mix(l, e, 0.5)
          cam.x = mix(f.x, x.X.con, k)
          cam.gy = mix(f.gy, x.GY.con, e)
          party.gather = clamp(l * 1.6 - 0.5, 0, 1)
          party.at = f.at.map((q, i) => mix(q, gx + (i - 5.5) * 15, k))
          x.tread()
        },
        off: () => { party.run = false; x.$('gates').hidden = true },
      },
      // The list is the app's own; a slow disk gets a moment more, unseen.
      { d: 4, hold: true, must: true, until: () => listed },
      {
        d: 0.55,
        on: () => {
          x.sfx.door()
          x.shelfFit()
          x.$('shelf').hidden = false
          party.cheer = true
          for (const c of carts()) c.style.translate = '0 60px'
        },
        f: (k) => { x.door = Math.round(k * 8) / 8 },
      },
      { d: 0.25 },
      { d: 1.15, f: (k) => { cam.z = k }, off: () => { cam.z = 1 } },
      {
        d: 0.4, lin: true,
        f: (k) => carts().forEach((c, i, l) => { c.style.translate = `0 ${Math.round(60 * (1 - smooth(clamp(k * 1.8 - (i / l.length) * 0.8, 0, 1))))}px` }),
        off: () => { for (const c of carts()) c.style.translate = '' },
      },
    ], x.arrive)
  }
  x.arrive = () => {
    x.at = 'shelf'
    x.party.cheer = false
    x.shown = x.since = performance.now()
    x.focus(x.current())
  }

  let listed = false
  /** The person chose a cartridge: it stays chosen. Until then it is the first, the newest project. */
  let picked = false
  void x.host.api.listProjects().then(async (list) => {
    // So late that the shelf is up: what is on it is read first.
    if (x.at === 'shelf') await x.settle()
    return list
  }).then((list) => x.safely(() => {
    // So late that the shelf is up and something was chosen on it: it stays as it is.
    if (x.at === 'shelf' && (picked || kind >= 0 || x.asking)) return
    x.projects = sortProjects(visibleProjects(list, x.host.settings().hiddenProjects), 'recent')
    if (x.at !== 'shelf') return
    x.shelfFit()
    x.shown = x.since = performance.now()
    x.focus(x.current())
  })).catch(() => {}).finally(() => { listed = true })

  /** The first time there are two ways to start: nothing to pick from, or no agent to open it. */
  x.firstTime = () => x.projects.length === 0 || found(x) === 'none'
  /** Without an agent a terminal is the one that can do something today. */
  x.opt = () => (kind < 0 ? (found(x) === 'none' ? 1 : 0) : kind)
  const optButton = (): HTMLElement => x.$(x.opt() ? 'openterm' : 'choose')
  x.choose = (k) => {
    kind = k
    x.paint()
    x.focus(optButton())
    x.sfx.pop(k)
  }
  x.current = () => (x.firstTime() ? optButton() : carts()[x.cur] ?? null)

  /** The cartridges are as large as the room allows: fewer projects, larger cartridges. */
  x.shelfFit = () => {
    const { W, H, U } = x
    const e = x.$('shelf')
    const cap = U.l * 9.5
    const wide = W - U.t * 3.4 - U.e * 2
    const detail = U.t * 1.4 + x.line + U.b + U.e * 2 + x.p * 4
    const high = H - U.l * 3.9 - U.nav - U.h * 1.25 - x.line - detail - U.t * (H < 700 ? 2.7 : 3.6) - U.e * 2
    let art = 0
    let per = 1
    for (fit = Math.max(1, Math.min(MOST, x.projects.length)); ; fit--) {
      art = 0
      for (let n = 1; n <= fit + 2; n++) {
        const rows = Math.ceil((fit + 2) / n)
        const a = Math.min((wide / n - 12) * 0.86, (((high - (rows - 1) * U.t * 0.35) / rows - U.l * 1.65 - U.e * 3) * 26) / 32, U.t * 15)
        if (wide / n - 12 >= cap && a > art + 0.5) {
          art = a
          per = n
        }
      }
      if (art >= U.t * (H < 700 ? 4 : 5) || fit === 1) break
    }
    const cw = Math.ceil(Math.max(art / 0.86, cap))
    e.style.setProperty('--cw', `${cw}px`)
    e.style.setProperty('--art', `${Math.floor(art)}px`)
    x.$('carts').style.maxWidth = `${per * (cw + 12)}px`
    const bh = H - U.l * 3.9 - U.nav - U.h * 1.3 - U.t * (H < 700 ? 4.6 : 8.2) - x.line * 2 - U.b * (found(x) === 'both' ? 2.15 : 1.1) - (x.host.replay ? x.line : 0)
    e.style.setProperty('--bw', `${26 * Math.max(2, Math.min(13, Math.floor(Math.min(bh / 32, (W * 0.3) / 26))))}px`)
    const at = x.items[x.cur]
    shown = x.projects.slice(0, fit)
    x.items = [...shown.map((project): Cart => ({ name: projectName(project.path), path: project.path, project })), { name: 'LOAD FOLDER', folder: true }, { name: 'terminal', term: true }]
    x.cur = Math.max(0, x.items.findIndex((p) => picked && at && p.path === at.path && p.folder === at.folder && p.term === at.term))
    if (!agentChosen) x.agent = usual()
    x.$('pick').hidden = x.firstTime()
    x.$('first').hidden = !x.firstTime()
    x.$('replay').hidden = !x.host.replay
    x.paint()
  }
  /** The agent CONFIG loads, when it is here; else the one that is. */
  function usual(): AgentId {
    const want = x.host.settings().loadAgent as AgentId
    if (AGENTS.includes(want) && stateOf(x, want) === 'ready') return want
    return AGENTS.find((a) => stateOf(x, a) === 'ready') ?? 'claude'
  }
  /** What the cartridge in hand opens with: its own choice, when it has one that can work. */
  function agentOf(p: Cart | undefined): AgentId {
    const own = p?.project?.agentId as AgentId | undefined
    return !agentChosen && own && AGENTS.includes(own) && stateOf(x, own) === 'ready' ? own : x.agent
  }
  x.pickAgent = (a) => {
    agentChosen = true
    x.agent = a
    x.paint()
    x.focus(x.$('shelf').querySelector(`${x.firstTime() ? '[data-i="first"]' : '[data-i="pick"]'} [data-a="${a}"]`))
  }

  x.big = (printed, name) => {
    x.$('big').innerHTML = cartSvg({ ...(x.chosen ?? { name: 'new' }), cur: true, first: false, blank: printed }) + (name ? `<b>${esc(name)}</b>` : '')
  }
  /** Which agent: only a question when there are two to choose from. */
  const agents = (now: AgentId): string => (found(x) !== 'both' ? '' : `<span class="lab">AGENT</span>${AGENTS.map((a) =>
    `<button type="button" class="b${x.firstTime() && x.U.t * 27 > x.W / 2 - x.p * 12 ? ' lt' : ''} ag${a === now ? ' gold' : ''}" data-a="${a}" aria-pressed="${a === now}">${AGENT_WORDS[a].name.toUpperCase()}</button>`).join('')}`)

  x.paint = () => {
    if (x.firstTime()) {
      x.chosen = null
      x.big(0, '')
      x.$('big1').innerHTML = cartSvg({ name: 'terminal', term: true, cur: x.opt() === 1 })
      for (const i of ['big', 'big1', 'choose', 'agents0']) x.$(i).style.visibility = ''
      for (const k of [0, 1]) {
        x.$(`o${k}`).classList.toggle('on', x.opt() === k)
        x.$(k ? 'openterm' : 'choose').classList.toggle('gold', x.opt() === k)
      }
      x.$('agents0').innerHTML = agents(x.agent)
      return
    }
    const n = x.projects.length
    x.$('count').textContent = x.host.replay ? WORDS['shelf.replay'] : shown.length < n ? say('shelf.count', { n, m: shown.length })
      : n === 1 ? WORDS['shelf.count.one'] : say('shelf.count.all', { n })
    const per = Math.floor(x.U.cw && parseInt(x.$('shelf').style.getPropertyValue('--cw')) / (x.U.l * 0.72))
    x.$('carts').innerHTML = x.items.map((p, i) => {
      p.cur = i === x.cur
      return `<button type="button" class="icart${p.cur ? ' cur' : ''}" data-n="${i}" aria-pressed="${p.cur}" aria-label="${esc(p.name)}">${cartSvg(p)}<span>${esc(cut(p.name.toUpperCase(), per))}</span></button>`
    }).join('')
    const p = x.items[x.cur]!
    const words = p.term ? WORDS['shelf.terminal'] : p.folder ? WORDS['shelf.folder'] : esc(middle(short(p.path!), Math.floor((x.W / x.p - 44 - Math.min(28, p.name.length) * ((x.U.t * 0.95) / x.p)) / 7.4)))
    x.$('detail').innerHTML = `<div class="dtop"><span class="lab">${esc(cut(p.name.toUpperCase(), 28))}</span><p>${words}</p></div>`
      + `<div class="opens">${p.term ? '' : agents(agentOf(p))}<button type="button" class="b gold main" data-go>${p.term ? BUTTONS.terminal : p.folder ? BUTTONS.folder : BUTTONS.load}</button></div>`
  }
  x.pick = (i) => {
    if (x.firstTime()) return
    picked = true
    x.cur = clamp(i, 0, x.items.length - 1)
    agentChosen = false
    x.agent = usual()
    x.paint()
    x.focus(carts()[x.cur] ?? null)
    x.sfx.pop(x.cur)
  }
  x.agentFor = () => agentOf(x.firstTime() ? undefined : x.items[x.cur])
}
