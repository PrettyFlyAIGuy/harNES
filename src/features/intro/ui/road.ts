/**
 * THE ROAD: four stations, one question at each. The gates (is there an agent
 * here), the bell (can harNES reach you), and two lanterns (two extras that use
 * the person's own allowance, and so start dark).
 */

import { BELL, bellMissed, bellNext, type BellMove, type BellStep } from '@core/bannerHelp'
import { whenBack } from '../../../renderer/comeBack'
import { AGENTS, AGENT_WORDS, ANSWER_AFTER_MS, LAMPS, STAND_MS, lookEvery, standsFor, type AgentId } from '../core'
import { BUTTONS, WORDS, line } from '../words'
import { CAST, act, esc, found, mix, say, stateOf, type Ctx, type Seg } from './ctx'
import { createTerminal } from './terminal'

/** The first look may take this long before the gates say what they know. */
const FIRST_LOOK_S = 6

/** Who stands where at each station, on a stage 478 wide: member, place, pose. The last of them speaks. */
const MAGE = 0
const BARD = 6
const NINJA = 9
const CREWS: ReadonlyArray<ReadonlyArray<readonly [who: number, at: number, pose: number]>> = [
  [[6, -34, 0], [0, 16, 0], [NINJA, 70, 0]],
  [[3, 4, 0], [0, 56, 0], [NINJA, 116, 0], [BARD, 174, 0]],
  [[3, 26, 0], [9, 78, 0], [6, 130, 0], [MAGE, 190, 0]],
  [[3, 26, 0], [9, 78, 0], [6, 130, 0], [MAGE, 190, 0]],
]
/** At the bell the camera steps to the right when the Mac has something to show there. */
const ASIDE = 132
const STEPS = ['The gates', 'The bell', 'The first lantern', 'The second lantern', 'Your project']

export const lampsLit = (features: Readonly<Record<string, unknown>>): [boolean, boolean] =>
  LAMPS.map((l) => features[l.key] !== undefined && features[l.key] !== 'off') as [boolean, boolean]

/** They said once that they saw a banner: the Mac has asked, and does not again. Kept by the window, beside no data of theirs. */
const HEARD = 'harnes.bell'
function heard(): boolean {
  try { return localStorage.getItem(HEARD) === 'seen' } catch { return false }
}
function hasHeard(): void {
  try { localStorage.setItem(HEARD, 'seen') } catch { /* asked again next time */ }
}

export function roadPart(x: Ctx): void {
  let bell: BellStep = 'first'
  let triedFocus = false
  /** Stop waiting for them to come back from the settings. */
  let forget: (() => void) | null = null
  /** CHECK AGAIN found nothing. */
  let tried = false
  /** The command that was copied last. */
  let copied: AgentId | null = null

  /** What gets an agent going, and what COPY copies. */
  const lineOf = (a: AgentId): string => (stateOf(x, a) === 'signin' ? x.agents?.signIn?.[a] ?? `${a} ${AGENT_WORDS[a].signIn}` : AGENT_WORDS[a].install)
  const command = (a: AgentId): string => `<div class="cmd"><code>${esc(lineOf(a))}</code>`
    + `<button type="button" class="b ${copied === a ? 'done' : 'quiet'}" data-copy="${a}" aria-label="Copy the ${AGENT_WORDS[a].name} command">${copied === a ? BUTTONS.copied : BUTTONS.copy}</button></div>`

  /** The first gate worth asking about: the one that only wants a sign-in, else the first that is shut. */
  const firstGate = (): AgentId => AGENTS.find((a) => stateOf(x, a) === 'signin') ?? AGENTS.find((a) => stateOf(x, a) !== 'ready') ?? 'claude'
  function gateWords(): string {
    if (x.run?.name === 'walk' && x.lit[1] < 1) return say({ title: WORDS['gates.looking.title'], lines: [WORDS['gates.looking']] })
    const n = found(x)
    if (n === 'both') return say({ title: WORDS['gates.both.title'], lines: [WORDS['gates.both.1'], WORDS['gates.both.2']], acts: act('on', BUTTONS.on) })
    if (stateOf(x, x.gate) === 'ready') x.gate = firstGate()
    const a = x.gate
    const { name } = AGENT_WORDS[a]
    const signin = stateOf(x, a) === 'signin'
    // Once it is copied they paste it themselves: what is left to press is another look.
    const kind = n === 'one' ? 'pale' : 'gold'
    const next = copied || tried ? act('check', BUTTONS.check, kind) : act(`inst-${a}`, signin ? BUTTONS.signin : BUTTONS.install, kind)
    const word = tried ? WORDS['gates.tried'] : copied ? WORDS['gates.copied'] : null
    if (n === 'one') {
      const here = AGENTS.find((q) => stateOf(x, q) === 'ready')!
      const lines = word ? [word] : [WORDS['gates.one.1'], line(signin ? 'gates.one.signin' : 'gates.one.2', { other: name })]
      return say({ title: line('gates.one.title', { AGENT: AGENT_WORDS[here].name.toUpperCase() }), lines, more: command(a), acts: act('on', BUTTONS.on) + next })
    }
    return say({
      title: WORDS[signin ? 'gates.signin.title' : 'gates.none.title'],
      lines: [word ?? (signin ? line('gates.signin', { Agent: name }) : WORDS['gates.none'])],
      more: command(a), acts: next + act('on', BUTTONS.skip, 'pale'),
    })
  }
  const bellWords = (step: BellStep): string => {
    const { title, lines, acts } = BELL[step]
    return say({ title, lines, acts: acts.map(([a, label], j) => act(a, label, j ? 'pale' : 'gold')).join('') })
  }
  function lampWords(n: number): string {
    const l = LAMPS[n]!
    const lit = x.extras[n]!
    if (lit) return say({ title: WORDS['lamp.lit.title'], lines: l.litLines, acts: act('light', BUTTONS.keepLit) + act('dark', BUTTONS.putOut, 'pale') })
    if (stateOf(x, 'claude') === 'missing') return say({ title: l.title, lines: [...l.lines.slice(0, 2), WORDS['lamp.needs-claude']], acts: act('on', BUTTONS.on) })
    return say({ title: l.title, lines: l.lines, acts: act('light', BUTTONS.light) + act('dark', BUTTONS.dark, 'pale') })
  }

  x.gate = 'claude'
  x.bell = () => bell
  // A lantern spends their allowance, and LIGHT IT is what ENTER presses: its question is read first, for longer.
  x.after = () => (x.station === 2 || x.station === 3 ? STAND_MS : ANSWER_AFTER_MS)
  x.since = -Infinity
  x.settle = async () => {
    while (!x.over && standsFor(Math.max(x.since, x.terminal.since()), performance.now()) > 0) await new Promise((r) => setTimeout(r, 50))
  }
  x.words = (i) => (i === 0 ? gateWords() : i === 1 ? bellWords(bell) : lampWords(i - 2))
  x.choosing = () => x.lit[1] === 1 && found(x) !== 'both'
  x.chooseGate = (a) => {
    if (stateOf(x, a) === 'ready' || a === x.gate) return
    x.gate = a
    copied = null
    tried = false
    x.sfx.pop(AGENTS.indexOf(a))
    x.panel(0)
  }

  /** What the signs say, for somebody who hears the gates. */
  function signs(): void {
    AGENTS.forEach((a, j) => {
      const s = stateOf(x, a)
      const e = x.$(`gate${j}`)
      e.setAttribute('aria-label', `${AGENT_WORDS[a].name}: ${s === 'ready' ? 'ready' : s === 'signin' ? 'not signed in' : 'not found'}`)
      e.setAttribute('aria-pressed', String(x.gate === a))
    })
  }
  const SPEAKS = [NINJA, BARD, MAGE, MAGE]
  const said = x.$('said')
  x.panel = (i) => {
    x.wake()
    if (i !== x.station) return
    const html = x.words(i)
    if (i === 0) signs()
    const glad = i === 0 ? found(x) === 'both' && x.lit[1] === 1 : i === 1 && (bell === 'asking' || bell === 'works')
    x.face(SPEAKS[i]!, glad ? 3 : 0)
    if (x.at === 'st') x.party.pose[SPEAKS[i]!] = glad ? 3 : 0
    // Left alone when it says the same: a look every few seconds must not take the focus off a button.
    if (said.dataset['said'] === html) return
    said.innerHTML = html
    said.dataset['said'] = html
    x.since = performance.now()
    if (x.at === 'st') x.shown = performance.now()
  }
  /** On the way somewhere the window has nothing to say. */
  function hush(): void {
    said.innerHTML = ''
    delete said.dataset['said']
    x.face(-1)
  }
  function refresh(): void {
    const now = document.activeElement as HTMLElement | null
    // Choosing between the gates: a look must not take that away.
    if (now?.dataset['gate'] && !now.hidden) return x.panel(x.station)
    const had = now?.dataset['act'] ?? null
    x.panel(x.station)
    const same = had && said.querySelector<HTMLElement>(`[data-act="${had}"]`)
    if (!x.terminal.isOpen()) x.focus(same || x.dflt())
  }
  x.dflt = () => {
    if (x.terminal.isOpen()) return x.terminal.main()
    const n = found(x)
    const on = said.querySelector<HTMLElement>('[data-act="on"]')
    // Somebody pressing ENTER without looking must not start an installer: for them it is the other button.
    if (x.station === 0 && n === 'none') return x.hurry === 2 ? on : said.querySelector<HTMLElement>('.acts .b')
    return said.querySelector<HTMLElement>('.acts .b')
  }

  x.camAt = (i) => ({ x: x.X.st[i]! + (i === 1 && !['first', 'works', 'without'].includes(bell) ? ASIDE : 0), gy: x.G })
  x.crewAt = (i) => {
    const left = x.X.st[i]! - 239
    const crew = new Map(CREWS[i]!.map(([who, at, pose]) => [who, { at, pose }]))
    // Whoever has no part in it waits behind, out of the picture.
    const behind = Math.min(-90, (478 - x.vw) / 2 - 50)
    return { at: CAST.map((_, j) => left + (crew.get(j)?.at ?? behind - j * 14)), pose: CAST.map((_, j) => crew.get(j)?.pose ?? 0) }
  }

  x.go = (i, back = false) => {
    const far = i === 0 && !back
    if (far && !x.agents) {
      // Asked as the intro opened; a Mac that has not answered yet gets a moment more.
      x.play('open', [{ d: FIRST_LOOK_S, hold: true, must: true, on: () => { x.party.cheer = true }, until: () => x.agents !== null }], () => {
        x.party.cheer = false
        x.agents ??= { claude: 'missing', codex: 'missing' }
        x.go(0)
      })
      return
    }
    if (far) {
      x.lit = [0, 0]
      x.gate = firstGate()
    }
    const { cam, party } = x
    const from = { x: cam.x, gy: cam.gy, at: [...party.at] }
    x.station = i
    const to = x.camAt(i)
    const crew = x.crewAt(i)
    x.$('nav').hidden = false
    x.marks(i)
    x.$('gates').hidden = false
    // The first time it opens at the gates: until then the road is still coming up to where it runs.
    x.$('say').hidden = far
    x.$('say').inert = true
    hush()
    const segs: Seg[] = []
    if (far) segs.push({ d: 0.35, on: () => { x.sfx.start(); party.cheer = true }, off: () => { party.cheer = false } })
    segs.push({
      d: far ? 1.7 : back ? 0.6 : 1.1,
      on: () => { party.run = true; party.flip = back },
      f: (e, l) => {
        const k = mix(l, e, 0.6)
        cam.x = mix(from.x, to.x, k)
        cam.gy = mix(from.gy, to.gy, e)
        party.at = crew.at.map((q, j) => mix(from.at[j]!, q, k))
        x.tread()
      },
      off: () => {
        party.run = party.flip = false
        party.pose = crew.pose
        x.$('titles').hidden = true
      },
    })
    if (far) {
      // Read to its end however much somebody hurries: these words come and go by themselves.
      segs.push({ d: 0.35, hold: true, must: true, on: () => { x.$('say').hidden = false; x.panel(0) } })
      AGENTS.forEach((a, n) => {
        const j = n as 0 | 1
        segs.push({
          d: 0.4, hold: true, must: true,
          on: () => {
            x.lit[j] = 0.01
            if (stateOf(x, a) === 'ready') x.sfx.yes()
            else x.sfx.not()
          },
          f: (k) => { x.lit[j] = Math.max(0.01, k) },
          off: () => { x.lit[j] = 1 },
        })
      })
    }
    // NOBODY WALKS ON BY THEMSELVES: every station waits for a press, also when there is nothing to decide.
    x.play('walk', segs, () => x.arriveAt(i))
  }
  x.arriveAt = (i) => {
    x.at = 'st'
    x.station = i
    x.$('say').inert = false
    x.panel(i)
    x.shown = performance.now()
    x.focus(x.dflt())
  }

  /** One step at the bell: its screen, and the banner or the settings that go with it. */
  function ringing(to: BellMove): void {
    forget?.()
    forget = null
    bell = to.step
    if (to.ring) {
      x.swing = 1
      x.wake()
      x.sfx.bell()
      void x.host.api.testBanner()
    }
    if (to.open) {
      // Back from the settings, it rings by itself, once. Not over a walk, and not from another station.
      forget = whenBack(() => void x.settle().then(() => x.safely(() => {
        if (x.station === 1 && (x.at === 'st' || x.run?.name === 'pan')) ringing(bellNext(bell, 'returned', false))
      })))
      void x.host.api.bannerSettings()
    }
    // A new question: the keyboard is on its first answer, not where the last one was.
    x.panel(1)
    const { cam } = x
    const from = cam.x
    const there = x.camAt(1).x
    if (from === there) return x.focus(x.dflt())
    // Its words are there at once; it can be answered when the picture stands still.
    x.play('pan', [{ d: 0.35, f: (k) => { cam.x = mix(from, there, k) } }], () => x.arriveAt(1))
  }

  x.answer = (a) => {
    const next = (): void => (x.station === 3 ? x.toConsole() : x.go(x.station + 1))
    if (a === 'take') x.take()
    else if (a === 'on') next()
    else if (a.startsWith('inst-')) {
      x.sfx.pop(4)
      copied = null
      tried = false
      x.panel(0)
      x.terminal.open(a.slice(5) as AgentId)
    } else if (a === 'check') {
      x.sfx.pop(2)
      void x.look().then(() => {
        if (found(x) !== 'none' || x.station !== 0 || x.run) return
        tried = true
        x.panel(0)
        x.focus(x.dflt())
      })
    } else if (a === 'saw') {
      hasHeard()
      x.sfx.yes()
      // It says so, and they walk on when they like.
      ringing(bellNext(bell, 'saw', false))
    } else if (a === 'ring' || a === 'settings') ringing(bellNext(bell, a, !heard()))
    else if (a === 'missed') {
      const to = bellMissed(bell, triedFocus)
      if (to.step === 'focus') triedFocus = true
      ringing(to)
    } else if (a === 'light' || a === 'dark') {
      const n = (x.station - 2) as 0 | 1
      const was = x.extras[n]
      const lit = a === 'light'
      const lamp = LAMPS[n]!
      x.extras[n] = lit
      // Only a change is written: a lantern left dark leaves the setting as it is.
      if (lit !== was) void x.host.api.setSetting(lamp.key as never, (lit ? lamp.lit : 'off') as never)
      // What they answered stays in the window, its button down, until the walk empties it. THIS ONE IS LIT is for coming back.
      said.querySelector(`[data-act="${a}"]`)?.classList.add('down')
      x.$('say').inert = true
      if (lit && !was) {
        x.sfx.lamp()
        x.party.pose[MAGE] = 3
        x.play('flame', [{ d: 1, lin: true, hold: true, must: true, f: (k) => { x.glow = k }, off: () => { x.glow = 1 } }], next)
      } else {
        if (!lit && was) x.sfx.pop(0)
        x.play('flame', [{ d: 0.3, hold: true }], next)
      }
    }
  }

  // --- the look for the agents ---
  /** An agent is ready that was not: its gate opens, and the window says so. They walk on when they like. */
  function opens(which: AgentId[]): void {
    tried = false
    copied = null
    x.sfx.yes()
    const js = which.map((a) => AGENTS.indexOf(a) as 0 | 1)
    for (const j of js) x.lit[j] = 0.01
    x.panel(0)
    x.$('say').inert = true
    x.play('open', [
      { d: 0.5, f: (k) => { for (const j of js) x.lit[j] = Math.max(0.01, k) }, off: () => { for (const j of js) x.lit[j] = 1; x.panel(0) } },
    ], () => x.arriveAt(0))
  }
  let missed: AgentId[] = []
  /** At most one look at a time: another that is asked for meanwhile is the same one. */
  let looking: Promise<void> | null = null
  x.look = () => {
    looking ??= look().finally(() => { looking = null })
    return looking
  }
  async function look(): Promise<void> {
    const got = await x.host.api.introAgents().catch(() => null)
    if (!got || x.over) return
    // What is in view is read before it changes by itself.
    if (x.agents && AGENTS.some((a) => x.agents![a] !== got[a]) && (x.at === 'st' || x.at === 'shelf')) await x.settle()
    if (x.over) return
    const before = x.agents
    x.agents = got
    if (!before) return
    const now = AGENTS.filter((a) => before[a] !== 'ready' && got[a] === 'ready')
    const moved = AGENTS.some((a) => before[a] !== got[a])
    if (moved && !(x.run && x.run.name === 'load')) x.shelfFit()
    // Ready, and the terminal is about to go: it says nothing more that nobody could read.
    if (!now.length) x.terminal.heard(got)
    if (x.station !== 0 || x.at !== 'st') return
    if (now.length) missed = [...missed, ...now]
    if (missed.length) {
      // The terminal is left first, and only when nothing runs in it any more.
      if (x.terminal.isOpen()) {
        const shut = await x.host.api.introTermClose(false)
        if (!shut.closed) return x.terminal.heard(got)
        x.terminal.drop()
      }
      if (x.station === 0 && x.at === 'st' && !x.run) {
        const which = missed
        missed = []
        opens(which)
      }
    } else if (moved) refresh()
  }
  let stirred = Date.now()
  x.stir = () => { stirred = Date.now() }
  /** The next look is timed from the end of the last, and not before somebody is at the gates. */
  let lookedAt = Date.now()
  const timer = setInterval(() => {
    if (x.over) return clearInterval(timer)
    const now = Date.now()
    if (x.station !== 0 || x.at !== 'st' || looking || now - lookedAt < lookEvery(now - stirred)) return
    void x.look().finally(() => { lookedAt = Date.now() })
  }, 500)

  // --- one step back: what was chosen stays chosen ---
  x.back = () => {
    if (x.terminal.isOpen()) return void x.terminal.leave().then((gone) => { if (gone) refresh() })
    if (x.run) {
      if (!['walk', 'door', 'flame', 'open', 'pan'].includes(x.run.name)) return
      const first = x.run
      x.finish(true)
      // Its end may have begun the next move: that one too.
      if (x.run && x.run !== first) x.finish(true)
    }
    x.hurry = 0
    if (x.at === 'shelf') outOf()
    else if (x.at === 'st') {
      // One step back at the bell is its first screen; the next is the gates.
      if (x.station === 1 && bell !== 'first' && bell !== 'works') ringing({ step: 'first' })
      else if (x.station > 0) x.go(x.station - 1, true)
      else home()
    }
  }
  function outOf(): void {
    x.$('gates').hidden = false
    x.play('door', [
      { d: 0.5, f: (k) => { x.cam.z = 1 - k }, off: () => { x.cam.z = 0; x.$('shelf').hidden = true } },
      { d: 0.15, on: () => x.sfx.door(), f: (k) => { x.door = 1 - k; x.party.gather = 1 - k } },
    ], () => x.go(3, true))
  }
  function home(): void {
    const { cam, party } = x
    const f = { x: cam.x, gy: cam.gy, at: [...party.at] }
    const line = x.lineUp()
    x.$('titles').hidden = false
    x.$('nav').hidden = x.$('say').hidden = true
    x.station = -1
    x.play('home', [{
      d: 0.7,
      on: () => { party.run = party.flip = true },
      f: (k) => {
        cam.x = mix(f.x, x.X.title, k)
        cam.gy = mix(f.gy, x.GY.title, k)
        party.at = line.map((q, j) => mix(f.at[j]!, q, k))
        x.tread()
      },
      off: () => { party.run = party.flip = false; x.$('gates').hidden = true },
    }], () => {
      x.at = 'title'
      x.focus(x.$('start'))
    })
  }

  x.marks = (i) => {
    x.$('marks').innerHTML = STEPS.map((_, j) => `<i class="${j < i ? 'done' : j === i ? 'here' : ''}" style="--n:${j}"></i>`).join('')
    x.$('marks').setAttribute('aria-label', `Step ${i + 1} of 5: ${STEPS[i]}`)
  }
  x.resetRoad = () => {
    delete said.dataset['said']
    x.panel(x.station)
  }
  x.terminal = createTerminal(x)
  x.hushed = hush

  x.host.root.addEventListener('click', (e) => {
    const b = (e.target as Element).closest<HTMLElement>('[data-copy]')
    if (!b) return
    const a = b.dataset['copy'] as AgentId
    void navigator.clipboard.writeText(lineOf(a)).then(() => {
      copied = a
      tried = false
      x.sfx.yes()
      x.panel(0)
      x.focus(x.dflt())
    }, () => { b.textContent = BUTTONS.copy })
  })
}
