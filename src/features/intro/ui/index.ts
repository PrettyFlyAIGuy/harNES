/** THE INTRO, put together from its parts and set going. Loaded only when it plays. */

import { PARTY_PACK } from '../../../renderer/assets/partyPack'
import { version } from '../../../../package.json'
import { introVolume } from '../core'
import { cartridgePart } from './cartridge'
import type { Ctx, IntroHost, Sprites } from './ctx'
import { handsPart } from './hands'
import { MARKUP } from './markup'
import { lampsLit, roadPart } from './road'
import { createSounds } from './sound'
import { storyPart } from './story'
import { wayInPart } from './wayin'
import { wordsPart } from './words'
import { worldPart } from './world'
import './intro.css'

/** Begins it; what it gives back takes it away again. */
export function playIntro(host: IntroHost): () => void {
  const { root } = host
  root.innerHTML = MARKUP
  root.style.display = ''
  const parts = new Map([...root.querySelectorAll<HTMLElement>('[data-i]')].map((e) => [e.dataset['i']!, e]))
  const x = {
    host,
    sprites: PARTY_PACK as unknown as Sprites,
    sfx: createSounds(() => introVolume(host.settings(), new Date().getHours())),
    run: null, at: 'busy', hurry: 0, shown: 0, station: -1,
    agents: null, extras: lampsLit(host.settings().features), projects: [], chosen: null, asking: false, over: false,
    $: (name: string) => parts.get(name)!,
    all: (sel: string, inside: Element = root) => [...inside.querySelectorAll<HTMLElement>(sel)],
    focus: (el: Element | null) => (el as HTMLElement | null)?.focus({ preventScroll: true }),
    safely(what: () => void) {
      if (x.over) return
      try {
        what()
      } catch (err) {
        console.error('the intro broke and was closed', err)
        stop()
        host.ended()
      }
    },
  } as unknown as Ctx
  let letGo: (() => void) | null = null
  const stop = (): void => {
    if (x.over) return
    x.over = true
    letGo?.()
    x.stop?.()
    x.terminal?.drop()
    x.sfx.close()
    root.innerHTML = ''
    // Nothing left to cover the board with, should main be slow to hear.
    root.style.display = 'none'
  }
  x.safely(() => begin())
  return stop

  function begin(): void {
    for (const part of [worldPart, storyPart, roadPart, wayInPart, cartridgePart, wordsPart]) part(x)
    x.$('version').textContent = `VERSION ${version.replace(/\.0$/, '')}`
    letGo = handsPart(x)
    // Asked while the story plays, so the gates know by the time the party is there.
    void x.look()
    void document.fonts.ready.then(() => {
      x.safely(() => {
        x.size()
        x.story()
        x.start()
      })
    })
  }
}
