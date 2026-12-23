/**
 * FILES DRAGGED ONTO THE WINDOW. One listener for all of it.
 *
 * EVERY STEP IS ANSWERED, `dragenter` as well as `dragover`. macOS hands a file over
 * only if the page's last answer was yes, and going onto another element is a
 * `dragenter` alone. Every row of a terminal is an element, so a pane that answered
 * only `dragover` said no again at each row, and a file let go while the hand was
 * still moving flew back (measured 2026-12-21).
 *
 * AND THE WHOLE WINDOW ANSWERS: an answer comes one step late, so a file carried in
 * over the top bar or the party list was still refused as it reached the pane.
 *
 * The hint is drawn by hand, not by React: it must be up at the first dragover,
 * and a render of the whole board on a busy Mac is what it would wait for.
 */

import { dropEffect, dropHint, dropTarget, type DropTarget } from '@core/dropTarget'
import { screenOpen } from './keyboard'
import { rlog } from './log'

/** `lost`: let go inside the window, and no file came. `left`: its pane closed under it. */
export type NoDrop = 'no-file' | 'lost' | 'covered' | 'left'

export interface DropBoard {
  /** "P3 EMBERLY", or null for a pane that is not there. */
  nameOf(id: string): string | null
  active(): string | null
  toPane(id: string, files: File[], urls: string[]): void
  toFolder(file: File): void
  /** A drop that did nothing, and why. */
  nothing(why: NoDrop): void
}

/**
 * Is this drag ours to answer? Types, not items: `items` is empty while it is over the page.
 * NO TYPES AT ALL is a promised file (Photos, Mail): Chromium does not take those
 * up (measured, Electron 33), and turned away it would fly back without a word.
 */
export const dragHasFiles = (dt: Pick<DataTransfer, 'types'> | null): boolean =>
  !!dt && (dt.types.length === 0 || Array.from(dt.types).includes('Files'))

/** The local paths in a text/uri-list: file:// lines only, comments skipped. */
export function fileUrlPaths(list: string): string[] {
  const out: string[] = []
  for (const line of list.split(/\r?\n/)) {
    const url = line.trim()
    if (!url.startsWith('file://')) continue
    try {
      out.push(decodeURIComponent(new URL(url).pathname))
    } catch {
      continue
    }
  }
  return out
}

/**
 * WAS IT LET GO IN HERE? A file carried out of the window and one let go and not
 * handed over look the same to the page. Well inside, and not on its way out: let go.
 */
export function letGoInside(at: { x: number; y: number }, speed: { x: number; y: number }, width: number, height: number): boolean {
  const inside = (x: number, y: number, by: number): boolean => x > by && y > by && x < width - by && y < height - by
  return inside(at.x, at.y, 60) && inside(at.x + speed.x * 60, at.y + speed.y * 60, 0)
}

/** `dragover` comes about every 350 ms from a pointer that is still. This many without one: it is gone. */
const IDLE_MS = 1_500

export function watchDrops(board: DropBoard, doc: Document = document): () => void {
  const win = doc.defaultView!
  /** The drag began in harNES itself: a card or a spell being moved, or a picture of the page. */
  let own = false
  /** What the drag now over the window last entered. Leaving anything else is not leaving the window. */
  let inside: EventTarget | null = null
  let since = 0
  let answered = 0
  let at = { x: 0, y: 0 }
  let last: DropTarget | null = null
  /** How fast it was going, in pixels a millisecond. */
  let speed = { x: 0, y: 0, at: 0 }
  let idle: ReturnType<typeof setTimeout> | null = null

  const frame = doc.createElement('div')
  frame.className = 'drop-frame'
  frame.setAttribute('aria-hidden', 'true')
  const plate = doc.createElement('div')
  plate.className = 'drop-hint silk'
  plate.setAttribute('role', 'status')
  let drawn = ''

  const find = (x: number, y: number): DropTarget => {
    const el = doc.elementFromPoint(x, y)
    const cells = [...doc.querySelectorAll<HTMLElement>('[data-stage-pane]')]
    const active = board.active()
    cells.sort((a, b) => Number(b.dataset['stagePane'] === active) - Number(a.dataset['stagePane'] === active))
    return dropTarget(x, y, {
      covered: screenOpen(doc),
      stage: el?.closest<HTMLElement>('[data-stage-pane]')?.dataset['stagePane'] ?? null,
      card: el?.closest<HTMLElement>('[data-pane]')?.dataset['pane'] ?? null,
      boxes: cells.map((c) => ({ id: c.dataset['stagePane']!, box: c.getBoundingClientRect() })),
      active,
      has: (id) => board.nameOf(id) !== null,
    })
  }

  const place = (el: HTMLElement, b: { left: number; top: number; width: number; height: number }): void => {
    el.style.left = `${b.left}px`
    el.style.top = `${b.top}px`
    el.style.width = `${b.width}px`
    el.style.height = `${b.height}px`
  }
  const show = (t: DropTarget, effect: 'copy' | 'link' | 'none'): void => {
    const stage = doc.querySelector<HTMLElement>('.stage-col')
    const target = t.kind === 'pane'
      ? doc.querySelector<HTMLElement>(`${t.via === 'card' ? '[data-pane=' : '[data-stage-pane='}"${CSS.escape(t.id)}"]`)
      : t.kind === 'folder' ? stage : null
    const text = dropHint(t, t.kind === 'pane' ? board.nameOf(t.id) ?? '' : '', effect)
    const box = (target ?? stage ?? doc.body).getBoundingClientRect()
    const key = `${text} ${box.left} ${box.top} ${box.width} ${box.height}`
    if (key === drawn) return
    drawn = key
    place(frame, box)
    frame.style.display = target && effect !== 'none' ? '' : 'none'
    // The words go in the middle of the stage's pane, or of the stage when it is a card that is aimed at.
    const over = t.kind === 'pane' && t.via !== 'card' ? box : (stage ?? doc.body).getBoundingClientRect()
    plate.textContent = text
    plate.style.left = `${over.left + over.width / 2}px`
    plate.style.top = `${over.top + over.height / 2}px`
    plate.style.maxWidth = `${Math.max(120, over.width - 32)}px`
    if (!frame.isConnected) doc.body.append(frame, plate)
  }
  const hide = (): void => {
    if (idle) clearTimeout(idle)
    idle = null
    drawn = ''
    frame.remove()
    plate.remove()
  }

  /** The drag is over for this window, dropped or not. */
  const finish = (how: 'dropped' | 'left' | 'idle' | 'other-input'): void => {
    if (since && how !== 'dropped') {
      const edge = Math.min(at.x, at.y, win.innerWidth - at.x, win.innerHeight - at.y)
      // NOT KNOWN TO BE A REFUSAL: macOS says the same thing for a file carried out and one let go
      // and refused. Far from every edge it was hardly carried out, so that is what is recorded.
      const lost = how !== 'other-input' && last?.kind === 'pane' && letGoInside(at, speed, win.innerWidth, win.innerHeight)
      if (lost) board.nothing('lost')
      rlog.info('drop-none', { how, ms: Math.round(performance.now() - since), answeredMs: answered ? Math.round(answered - since) : null, edge: Math.round(edge), over: last?.kind ?? null, said: lost })
    }
    since = answered = 0
    speed = { x: 0, y: 0, at: 0 }
    inside = null
    last = null
    hide()
  }
  const alive = (): void => {
    if (idle) clearTimeout(idle)
    // Twice round: on a page that was busy the timer comes due before the dragovers waiting behind it.
    idle = setTimeout(() => { idle = setTimeout(() => finish('idle'), 200) }, IDLE_MS)
  }

  const onOver = (e: DragEvent): void => {
    if (own || !dragHasFiles(e.dataTransfer)) return
    if (e.type === 'dragenter') inside = e.target
    // Ours, all of it: a party card under it would take it for a card being moved.
    e.preventDefault()
    e.stopPropagation()
    if (!since) since = performance.now()
    const t = performance.now()
    if (speed.at && t > speed.at) speed = { x: (e.clientX - at.x) / (t - speed.at), y: (e.clientY - at.y) / (t - speed.at), at: t }
    else if (!speed.at) speed.at = t
    at = { x: e.clientX, y: e.clientY }
    last = find(at.x, at.y)
    const effect = dropEffect(e.dataTransfer!.effectAllowed)
    e.dataTransfer!.dropEffect = last.kind === 'covered' ? 'none' : effect
    if (!answered && e.type === 'dragover') answered = performance.now()
    show(last, effect)
    alive()
  }
  const onLeave = (e: DragEvent): void => {
    if (own || !since) return
    e.stopPropagation()
    if (e.target === inside) finish('left')
  }
  const onDrop = (e: DragEvent): void => {
    const mine = own
    own = false
    if (mine || !dragHasFiles(e.dataTransfer)) return
    e.preventDefault()
    e.stopPropagation()
    const dt = e.dataTransfer!
    // WHERE THE PLATE SAID, even if the board has changed since it was last asked: what was read is what is done.
    const to = last ?? find(e.clientX, e.clientY)
    const blocked = screenOpen(doc)
    const files = Array.from(dt.files)
    // NO FILE CAME WITH IT: only promised. A file:// address is the next best thing.
    const urls = files.length > 0 ? [] : fileUrlPaths(dt.getData('text/uri-list'))
    rlog.info('drop', {
      pane: to.kind === 'pane' ? to.id : null, to: to.kind === 'pane' ? to.via : to.kind,
      files: files.length, urls: urls.length, types: Array.from(dt.types),
      ms: since ? Math.round(performance.now() - since) : null, answeredMs: answered ? Math.round(answered - since) : null,
    })
    finish('dropped')
    if (to.kind === 'covered' || blocked) board.nothing('covered')
    else if (to.kind === 'pane' && board.nameOf(to.id) === null) board.nothing('left')
    else if (files.length === 0 && urls.length === 0) board.nothing('no-file')
    else if (to.kind === 'pane') board.toPane(to.id, files, urls)
    else if (files[0]) board.toFolder(files[0])
  }

  const onStart = (): void => { own = true }
  const onEnd = (): void => { own = false }
  // NOTHING IS BEING DRAGGED IN by somebody who types or moves the mouse: neither
  // happens during a drag. It ends a hint whose drag never said it was over.
  const onInput = (e: Event): void => {
    if (e.type === 'mousemove' && (e as MouseEvent).buttons !== 0) return
    own = false
    if (since) finish('other-input')
  }

  const drag = [['dragenter', onOver], ['dragover', onOver], ['dragleave', onLeave], ['drop', onDrop]] as const
  for (const [k, f] of drag) win.addEventListener(k, f, true)
  win.addEventListener('dragstart', onStart, true)
  win.addEventListener('dragend', onEnd, true)
  for (const k of ['keydown', 'mousedown', 'mousemove']) win.addEventListener(k, onInput, true)
  return () => {
    for (const [k, f] of drag) win.removeEventListener(k, f, true)
    win.removeEventListener('dragstart', onStart, true)
    win.removeEventListener('dragend', onEnd, true)
    for (const k of ['keydown', 'mousedown', 'mousemove']) win.removeEventListener(k, onInput, true)
    hide()
  }
}
