/**
 * THE CARTRIDGE GOES IN, the power comes on, and the picture is the real board.
 * The pane is started here, the same way LOAD and ⌘T start one, while the
 * cartridge is on its way. A replay starts nothing.
 */

import { projectName } from '@core/projects'
import { clamp, esc, mix, type Cart, type Ctx, type Seg } from './ctx'

/** A pane that is this slow to come is waited for behind the lit console, no longer. */
const PANE_S = 8

export function cartridgePart(x: Ctx): void {
  let started = true
  /** As App onPickProject, onBrowse and onOpenTerminal do it. */
  async function start(p: Cart): Promise<void> {
    const { api } = x.host
    if (p.term) {
      await api.openTerminal(null)
      return
    }
    const cwd = p.path!
    const agent = x.agentFor()
    if (p.project) {
      if (p.project.agentId !== agent) await api.setProjectChoice(cwd, agent, 'auto', p.project.worktree, true)
      await api.createSession({ cwd, account: null })
      return
    }
    // A folder chosen by hand goes on the shelf, wherever it is.
    await api.restoreProjects([cwd])
    const made = (await api.listProjects()).find((q) => q.path === cwd)
    if (made ? made.agentId !== agent : agent !== x.host.settings().loadAgent) await api.setProjectChoice(cwd, agent, 'auto', made?.worktree ?? false, true)
    await api.createSession({ cwd, account: null, chosen: true })
  }

  x.load = () => {
    if (x.asking || x.at !== 'shelf') return
    const two = x.firstTime()
    const p: Cart = two ? (x.opt() ? { name: 'terminal', term: true } : { name: '', folder: true }) : x.items[x.cur]!
    if (!p.folder) return go(p, two)
    // A replay leaves the folder window shut: nothing would come of it.
    if (x.host.replay) return go({ name: 'my-app', path: '/my-app', first: two }, two)
    x.asking = true
    void x.host.api.browseForProject().catch(() => null).then((path) => {
      x.asking = false
      if (x.over || x.at !== 'shelf') return
      if (!path) return x.focus(x.current())
      x.safely(() => go({ name: projectName(path), path, first: two }, two))
    })
  }

  function go(p: Cart, two: boolean): void {
    x.chosen = p
    x.$('nav').hidden = true
    if (!x.host.replay) {
      started = false
      const was = x.host.panes()
      const done = (): void => { started = true }
      void start(p).then(() => {
        // Until the window has been told of it, so the board opens with the pane on it.
        const until = performance.now() + 3_000
        const wait = (): void => { if (x.host.panes() > was || performance.now() > until || x.over) done(); else setTimeout(wait, 50) }
        wait()
      }, done)
    }
    const print = two && !p.term
    const el = (two ? (p.term ? x.$('big1').firstElementChild : x.$('big')) : x.all('.icart')[x.cur]!.querySelector('svg')) as HTMLElement
    const a = x.host.root.getBoundingClientRect()
    const r = el.getBoundingClientRect()
    const f = document.createElement('div')
    f.className = 'fly'
    f.style.width = `${r.width}px`
    f.style.setProperty('--bw', `${r.width}px`)
    f.innerHTML = x.svg({ ...p, cur: true, folder: false }) + (p.first ? `<b>${esc(strip(p.name))}</b>` : '')
    const lift = (): void => { x.host.root.append(f); el.style.visibility = 'hidden' }
    if (!print) lift()
    const x0 = r.left - a.left
    const y0 = r.top - a.top
    const put = (px: number, py: number, k: number): void => { f.style.transform = `translate(${px}px,${py}px) scale(${k})` }
    put(x0, y0, 1)
    const { s, cam } = x
    const ex = (x.conX() - cam.x + x.vw / 2 - 26) * s
    const ey = (x.GY.con - 148 + 9) * s
    const ek = (52 * s) / r.width
    x.play('load', [
      ...(print ? printing(p, lift) : []),
      { d: 0.35, on: () => x.sfx.lamp(), f: (k) => put(x0, y0 - 46 * k, 1) },
      {
        d: 0.95,
        f: (k) => { cam.z = 1 - k; put(mix(x0, ex, k), mix(y0 - 46, ey - 40 * s, k), mix(1, ek * 1.5, k)) },
        off: () => { cam.z = 0; x.$('shelf').hidden = true; x.party.cheer = true },
      },
      { d: 0.4, f: (k) => put(mix(ex - 13 * s, ex, k), mix(ey - 40 * s, ey, k), mix(ek * 1.5, ek, k)), off: () => { f.remove(); x.inCart = p } },
      { d: 0.14, f: (k) => { x.cartDown = k }, off: () => x.sfx.clunk() },
      { d: 0.1, lin: true, f: (k) => { x.shake = k < 1 ? 2 : 0 } },
      { d: 0.3, f: (k) => { x.door = Math.round((1 - k) * 8) / 8 }, off: () => { x.door = 0; x.sfx.click() } },
      { d: 0.3, on: () => { x.lamp = true; x.sfx.power() } },
      { d: PANE_S, hold: true, must: true, until: () => started },
    ], () => {
      x.party.cheer = false
      x.host.reached()
      x.meet()
    })
  }
  /** What fits on the paper strip of the label. */
  const strip = (name: string): string => (name.length > 8 ? `${name.slice(0, 7)}…` : name).toUpperCase()

  /** The first project: its picture and its name print themselves onto the blank label. */
  function printing(p: Cart, lift: () => void): Seg[] {
    let ticks = 0
    const name = strip(p.name)
    return [
      { d: 0.2, hold: true, on: () => { for (const i of ['choose', 'agents0']) x.$(i).style.visibility = 'hidden' } },
      {
        d: 1.1, lin: true,
        f: (k) => {
          const n = Math.floor(k * 15)
          if (n !== ticks) {
            ticks = n
            x.sfx.pop(n % 4)
          }
          x.big(Math.max(0.01, Math.min(1, k * 1.5)), name.slice(0, Math.round(clamp(k * 3 - 2, 0, 1) * name.length)))
        },
        off: () => x.sfx.yes(),
      },
      { d: 0.4, hold: true, off: lift },
    ]
  }

  /** ESC: a bright line across the middle opens into the picture, harNES's own board behind it. */
  x.tv = (make) => ({
    d: 0.45, lin: true, on: make,
    f: (k) => {
      const t = k < 0.35 ? 0 : Math.ceil(((k - 0.35) / 0.65) * 8) / 8
      const line = x.$('line')
      line.hidden = t > 0
      line.style.left = line.style.right = `${(Math.round((1 - Math.min(1, k / 0.35)) * 6) / 6) * 48}%`
      const [a, b] = [`${50 - t * 50}%`, `${50 + t * 50}%`]
      x.host.root.style.clipPath = t ? `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, 0 ${a}, 100% ${a}, 100% ${b}, 0 ${b}, 0 ${a})` : ''
    },
    off: () => {
      x.$('line').hidden = true
      for (const i of ['canvas', 'titles', 'gates', 'shelf', 'nav', 'say']) x.$(i).hidden = true
      x.host.root.style.clipPath = ''
      x.host.root.style.background = 'transparent'
    },
  })
}
