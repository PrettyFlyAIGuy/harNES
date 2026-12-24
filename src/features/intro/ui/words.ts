/**
 * THE LAST SCENE. The board shows in the set at the end of the road, the real one,
 * small: PARTY on its left, QUEST LOG on its right. The newest member says whose move
 * it is. BEGIN YOUR QUEST and the picture grows into the window.
 *
 * NOTHING OF THE INTRO EVER LIES OVER THE BOARD, and the keyboard is not the agent's
 * until the stage is taken and the keys have been still for a moment: the first thing
 * a new agent does is ask whether it may trust the folder (core.ts hushLeft).
 */

import { hushLeft, standsFor } from '../core'
import { BUTTONS, WORDS } from '../words'
import { CAST, act, found, say, type Ctx } from './ctx'

const DANCER = CAST.indexOf('dancer')
/** How often the words are held against the board: an agent may come to its question while they are read. */
const REREAD_MS = 400

export function wordsPart(x: Ctx): void {
  const said = x.$('said')
  let timer = 0
  let gone = false
  x.lastKey = -Infinity

  function words(): string {
    const p = x.chosen
    if (x.host.replay) return say({ title: WORDS['last.replay.title'], lines: [WORDS['last.replay']], acts: act('take', BUTTONS.back) })
    const acts = act('take', BUTTONS.begin)
    if (p?.term) return say({ title: WORDS['last.title'], lines: [WORDS['last.terminal']], acts })
    if (found(x) === 'none') return say({ title: WORDS['last.none.title'], lines: [WORDS['last.none']], acts })
    // A board that hides one of these has no line about it.
    const shows = (sel: string): boolean => x.host.board.querySelector(sel) !== null
    return say({
      title: WORDS['last.title'],
      lines: [
        WORDS[x.host.asks() ? 'last.asks.1' : 'last.idle.1'],
        ...(shows('.quests') ? [WORDS['last.2']] : []),
        ...(shows('.spellbar') ? [WORDS['last.3']] : []),
      ],
      acts,
    })
  }
  x.reword = () => {
    const html = words()
    if (said.dataset['said'] === html) return
    const had = said.contains(document.activeElement)
    said.innerHTML = html
    said.dataset['said'] = html
    x.since = performance.now()
    if (had) x.focus(said.querySelector('.b'))
  }

  const lead = (): number => {
    const who = x.host.replay ? null : x.host.member()
    return who === null ? DANCER : Math.max(0, CAST.indexOf(who as (typeof CAST)[number]))
  }
  x.seat = () => {
    const { party } = x
    Object.assign(x.cam, { x: x.X.tv, gy: x.G, z: 0 })
    const left = x.X.tv - x.vw / 2
    const me = lead()
    party.at = CAST.map(() => left - 200)
    party.at[me === 0 ? DANCER : 0] = left + 34
    party.at[me] = left + x.vw - 34
    party.pose = CAST.map(() => 3)
    party.gather = 0
  }

  x.meet = () => {
    x.hushed()
    x.station = 4
    x.$('gates').hidden = true
    x.$('say').hidden = false
    x.$('say').inert = true
    // Its bar has the five steps and nothing to press: there is one thing left to do.
    x.$('nav').hidden = false
    x.$('back').hidden = x.$('esc').hidden = true
    x.seat()
    // Nobody in the window but the terminal's own prompt, when a terminal is what was opened.
    const speaker = x.chosen?.term && !x.host.replay ? null : lead()
    x.play('on', [
      { d: 0.35, hold: true, on: () => x.set(0, 0) },
      { d: 0.45, lin: true, on: () => x.sfx.power(), f: (k) => x.set(Math.ceil(k * 8) / 8, 0) },
      { d: 0.1, hold: true, on: () => { x.face(speaker, 3); x.reword(); x.sfx.done() } },
    ], () => {
      x.at = 'board'
      x.$('say').inert = false
      x.shown = performance.now()
      x.focus(said.querySelector('.b'))
      timer = window.setInterval(() => (x.at === 'board' ? standsFor(x.since, performance.now()) || x.safely(x.reword) : clearInterval(timer)), REREAD_MS)
    })
  }

  x.take = () => {
    if (x.at !== 'board') return
    clearInterval(timer)
    x.$('say').inert = true
    x.sfx.start()
    // The board is about to be in front of them: what they type from this press on is their agent's.
    gone = !x.host.replay && x.host.letGo()
    x.play('take', [{
      d: 0.6,
      f: (k) => x.set(1, k),
      // The windows of the intro go before the picture reaches them.
      on: () => { x.$('say').hidden = x.$('nav').hidden = true },
    }], () => {
      x.unset()
      for (const i of ['canvas', 'titles', 'gates', 'shelf']) x.$(i).hidden = true
      x.host.root.style.clipPath = ''
      x.host.root.style.background = 'transparent'
      x.leave()
    })
  }
  x.leave = (now = false) => {
    if (x.at === 'over') return
    // That pane has a keeper, and no early ENTER gets past it to a question (renderer/keeper).
    const left = now || gone ? 0 : hushLeft(x.lastKey, performance.now())
    if (left <= 0) {
      x.at = 'over'
      x.host.ended()
      return
    }
    x.at = 'hush'
    x.host.root.dataset['at'] = 'hush'
    setTimeout(() => x.safely(() => x.leave()), left)
  }
}
