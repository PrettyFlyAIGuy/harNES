/** THE STORY, then the title: three short lines while the terminals crowd in, fall, and become the skyline. */

import { WORDS } from '../words'
import { clamp, mix, type Ctx } from './ctx'

const LINES = [WORDS['story.1'], WORDS['story.2'], WORDS['story.3']] as const

export function storyPart(x: Ctx): void {
  const say = (i: number): void => { x.$('story').textContent = LINES[i] ?? '' }
  x.story = () => {
    const { vw, H, wins, party } = x
    Object.assign(x.cam, { x: x.X.title, gy: x.GY.title, z: 0 })
    Object.assign(party, { x: -vw, at: x.lineUp() })
    x.play('story', [
      { d: 0.35, hold: true },
      { d: 0.25, on: () => { say(0); x.sfx.pop(0) }, f: (k) => { wins[0]!.up = k } },
      { d: 1.45, hold: true },
      {
        d: 0.9, lin: true, on: () => say(1),
        f: (k) => wins.forEach((w, i) => {
          if (!i || i >= 24) return
          const u = clamp(k * 24 - i, 0, 1)
          if (u > 0 && !w.up) x.sfx.pop(i % 9)
          w.up = u
        }),
      },
      // Without the movement before it, a line needs its time all the same.
      { d: x.still() ? 1.1 : 0.75, hold: true },
      {
        d: 0.55,
        on: () => {
          say(2)
          party.show = party.run = true
          for (const w of wins) w.up = 1
        },
        f: (k) => {
          for (const w of wins) w.fall = k
          party.x = -vw + vw * 0.28 * k
        },
      },
      { d: 1.3, lin: true, f: (k) => { party.x = mix(-vw * 0.72, 0, k); x.tread() }, off: () => { party.run = false; party.x = 0 } },
      { d: x.still() ? 1.1 : 0.35, hold: true },
      {
        d: 0.45, lin: true,
        on: () => { x.$('story').textContent = ''; x.$('logo').hidden = false },
        f: (k) => {
          const y = k < 0.7 ? -(1 - (k / 0.7) ** 2) * H * 0.6 : -Math.sin(((k - 0.7) / 0.3) * Math.PI) * 10
          x.$('logo').style.transform = `translateY(${Math.round(y / x.s) * x.s}px)`
        },
        off: () => { x.$('logo').style.transform = ''; x.sfx.clunk() },
      },
      { d: 0.16, lin: true, f: (k) => { x.shake = k < 1 ? Math.round(Math.sin(k * 9) * 2) : 0 } },
    ], () => {
      x.at = 'title'
      x.$('start').hidden = x.$('version').hidden = false
      x.focus(x.$('start'))
    })
  }
}
