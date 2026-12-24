/** THE HANDS: every click and key while the intro is up. Nothing of it reaches a pane. */

import { CLICK_AFTER_MS, answering, answers, type AgentId } from '../core'
import type { Ctx } from './ctx'

/** Let go of what this put on the window. */
export function handsPart(x: Ctx): () => void {
  const { root } = x.host

  /** ESC: to the board, as it is. */
  async function skip(): Promise<void> {
    if (x.over || x.at === 'over') return
    if (x.at === 'hush') return
    if (x.at === 'board') return x.take()
    // The set comes on, or the pane is on its way: a press like any other.
    if (x.run && ['on', 'take', 'load'].includes(x.run.name)) return x.press()
    const left = await x.terminal.leave()
    // Something still runs in it, or it ended while that was being asked.
    if (!left || (x.at as Ctx['at']) === 'over') return
    for (const e of x.all('.fly')) e.remove()
    x.hurry = 0
    x.$('nav').hidden = true
    x.play('reveal', [x.tv(() => {})], x.leave)
  }

  const onClick = (e: MouseEvent): void => x.safely(() => click(e))
  const onKey = (e: KeyboardEvent): void => x.safely(() => key(e))
  const onResize = (): void => x.safely(resize)

  const click = (e: MouseEvent): void => {
    x.stir()
    x.sfx.touch()
    const b = (e.target as Element).closest('button')
    if (b?.dataset['i'] === 'back') return x.back()
    if (b?.dataset['i'] === 'esc') return void skip()
    if (b?.dataset['tty']) return x.terminal.answer(b.dataset['tty'])
    if (b?.dataset['copy'] || x.terminal.isOpen()) return
    if (x.at === 'hush') return x.leave(true)
    // The drawn message is a picture: it points at the real one, and that is all it does.
    if (!x.run && (e.target as Element).closest('[data-point]')) {
      x.hop = 1
      return x.wake()
    }
    // Its own keys are judged in onKey; this is for the mouse.
    if (e.isTrusted && !x.run && (x.at === 'st' || x.at === 'shelf' || x.at === 'board') && performance.now() - x.shown < CLICK_AFTER_MS) return
    if (b?.dataset['gate']) {
      if (!x.run) x.chooseGate(b.dataset['gate'] as AgentId)
      return x.focus(x.dflt())
    }
    if (b?.dataset['act']) {
      if (!x.run) x.answer(b.dataset['act'])
      return
    }
    if (x.at === 'shelf' && !x.run) {
      if (b?.dataset['a']) return x.pickAgent(b.dataset['a'] as AgentId)
      if (b?.dataset['n']) return Number(b.dataset['n']) === x.cur ? x.load() : x.pick(Number(b.dataset['n']))
      const o = (e.target as Element).closest<HTMLElement>('.opt')
      if (o && Number(o.dataset['o']) !== x.opt()) x.choose(Number(o.dataset['o']))
      if (b) x.load()
      return
    }
    if ((x.at === 'st' || x.at === 'board') && !x.run) return
    x.press()
  }

  const key = (e: KeyboardEvent): void => {
    // The last button was pressed: the keys are the pane's.
    if ('leaving' in root.dataset) return
    const own = (e.target as Element | null)?.closest?.('[data-own-terminal]')
    if (own && e.isTrusted) return
    if (e.metaKey || e.ctrlKey || e.altKey || /^(Tab|Shift|CapsLock|Dead|F\d+)$/.test(e.key)) return
    // The board's own keys stay asleep behind it.
    e.stopPropagation()
    if (answering(e.key)) x.lastKey = performance.now()
    if (x.at === 'hush') {
      e.preventDefault()
      // Any other key is somebody who has looked up.
      if (!answering(e.key)) x.leave(true)
      return
    }
    x.sfx.touch()
    x.stir()
    if (e.key === 'Escape') {
      e.preventDefault()
      if (x.terminal.isOpen() && !x.run) x.terminal.answer(x.$('tty').querySelector('[data-tty="keep"]') ? 'keep' : 'close')
      else void skip()
      return
    }
    const arrow = e.key.startsWith('Arrow')
    const at = document.activeElement as HTMLElement | null
    const go = e.key === 'Enter' || e.key === ' '
    if (x.terminal.isOpen()) {
      if (!go && !arrow) return
      e.preventDefault()
      const l = x.all('.acts button', x.$('tty'))
      if (arrow) x.focus(l[(l.indexOf(at!) + (/Right|Down/.test(e.key) ? 1 : -1) + l.length) % l.length] ?? null)
      else if (at instanceof HTMLButtonElement) at.click()
      return
    }
    const first = x.at === 'shelf' && (x.firstTime() ? x.opt() === 0 : x.cur === 0)
    if (e.key === 'Backspace' || e.key === 'Delete' || (e.key === 'ArrowLeft' && (first || (x.run && ['walk', 'door', 'flame'].includes(x.run.name))))) {
      e.preventDefault()
      if (!e.repeat) x.back()
      return
    }
    e.preventDefault()
    if (e.repeat && !arrow) return
    if (x.run) {
      if (!e.repeat) x.press()
      return
    }
    if (x.at === 'shelf' && arrow) {
      if (x.firstTime()) {
        if (/Left|Right/.test(e.key)) return x.choose(e.key === 'ArrowRight' ? 1 : 0)
        const q = x.all('button', x.$('first'))
        return x.focus(q[(q.indexOf(at!) + (e.key === 'ArrowDown' ? 1 : -1) + q.length) % q.length] ?? null)
      }
      const c = x.$('carts')
      const per = Math.max(1, Math.floor((c.clientWidth + 12) / ((c.children[0] as HTMLElement).offsetWidth + 12)))
      return x.pick(x.cur + ({ ArrowRight: 1, ArrowLeft: -1, ArrowDown: per, ArrowUp: -per }[e.key] ?? 0))
    }
    if ((x.at === 'st' || x.at === 'board') && arrow) {
      const l = [...x.all('.hit[data-gate]:not([hidden])'), ...x.all('.acts button, .cmd button', x.$('said'))]
      const to = l[(l.indexOf(at!) + (/Right|Down/.test(e.key) ? 1 : -1) + l.length) % l.length] ?? null
      // On a gate, its own command is in the window, as on the shelf.
      if (to?.dataset['gate'] && x.at === 'st') x.chooseGate(to.dataset['gate'] as AgentId)
      return x.focus(to)
    }
    if (x.at === 'st' || x.at === 'shelf' || x.at === 'board') {
      if (!go) return
      const b = at instanceof HTMLButtonElement && root.contains(at) && !at.classList.contains('icart') ? at : null
      // BACK and ESC SKIP ask nothing, and a gate only hands the keyboard to its button.
      if (!b?.closest('[data-i="nav"], [data-gate]') && !answers(x.shown, performance.now(), e.repeat, x.after())) return
      if (b) b.click()
      else x.press()
      return
    }
    x.press()
  }

  function resize(): void {
    if (x.over) return
    x.size()
    // A window resized in the middle of a move: the move is finished, then put right.
    if (x.run) x.finish(true)
    const { cam, party } = x
    if (x.at === 'title') {
      Object.assign(cam, { x: x.X.title, gy: x.GY.title })
      party.at = x.lineUp()
    } else if (x.at === 'st') {
      Object.assign(cam, x.camAt(x.station))
      party.at = x.crewAt(x.station).at
      x.resetRoad()
      if (!x.terminal.isOpen()) x.focus(x.dflt())
    } else if (x.at === 'shelf') {
      Object.assign(cam, { x: x.X.con, gy: x.GY.con })
      party.at = party.at.map((_, i) => x.gatherX() + (i - 5.5) * 15)
      x.focus(x.current())
    } else if (x.at === 'board') {
      x.seat()
      x.set(1, 0)
    }
    x.wake()
  }

  // A press on the picture leaves the keyboard on the button it was on.
  const onDown = (e: MouseEvent): void => {
    if (!(e.target as Element).closest('button, [data-i="tty"]')) e.preventDefault()
  }

  root.addEventListener('mousedown', onDown)
  root.addEventListener('click', onClick)
  // On the way down, so the app's own handler never hears a key of the intro's.
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('resize', onResize)
  return () => {
    root.removeEventListener('mousedown', onDown)
    root.removeEventListener('click', onClick)
    document.removeEventListener('keydown', onKey, true)
    window.removeEventListener('resize', onResize)
  }
}
