/**
 * WHAT THE INTRO'S PARTS SHARE. Each part of the journey is a file of its own and
 * can be changed or left out on its own: the world they all draw in (world.ts),
 * the story and title (story.ts), the four stations (road.ts), the way into the
 * console and the shelf (wayin.ts), the cartridge going in (cartridge.ts), the
 * real board in its set (words.ts), and the keys and clicks (hands.ts).
 *
 * It is drawn by hand, not by React: sixty frames a second of a small pixel world
 * on one canvas, with the words over it as ordinary elements that can be read out,
 * reached with TAB and pressed.
 */

import type { HarnesApi, ProjectOption } from '@shared/ipc'
import type { Settings } from '@core/settings'
import type { BellStep } from '@core/bannerHelp'
import type { AgentId, AgentState, AgentStates } from '../core'
import type { IntroApi } from '../ipc'
import type { Sounds } from './sound'

/** What the intro needs from the window it plays in. */
export interface IntroHost {
  root: HTMLElement
  api: HarnesApi & IntroApi
  /** The board as it stands now: read each time it is asked. */
  settings(): Settings
  /** A replay from the Help menu: nothing is started. */
  replay: boolean
  /** The keyboard is the new pane's from here on, whatever the picture still does. False when there is none. */
  letGo(): boolean
  /** The board shows with what they chose on it: from here on a start does not show the intro again. */
  reached(): void
  /** What the board is drawn in: at the end it is shown small, as a picture in a set. */
  board: HTMLElement
  /** It is over, by its end or by ESC. */
  ended(): void
  /** The pixel class of the pane on stage, for the member that walks to its card. Null: a terminal, or not here yet. */
  member(): string | null
  /** The pane on stage is asking something. */
  asks(): boolean
  /** How many panes and terminals the board has. */
  panes(): number
}

/** A cartridge as it is drawn. */
export interface Cart {
  /** A project's folder; its label is the app's own (core/projects labelArt). */
  path?: string
  name: string
  folder?: boolean
  term?: boolean
  cur?: boolean
  /** The blank one: how much of its picture is printed, 0 to 1. */
  blank?: number
  /** Printed on the spot, with its name on a paper strip. */
  first?: boolean
  project?: ProjectOption
}

/** One stretch of a move. `f` is given the eased and the plain progress. */
export interface Seg {
  /** Seconds. */
  d: number
  /** Kept under reduced motion: time to read, not movement. */
  hold?: boolean
  lin?: boolean
  on?(): void
  f?(k: number, l: number): void
  off?(): void
  /** Seen through at its own pace however much somebody hurries: something to read, or to wait for. */
  must?: boolean
  /** Ends as soon as this says so. */
  until?(): boolean
}

export type Move = 'story' | 'walk' | 'home' | 'flame' | 'open' | 'pan' | 'door' | 'load' | 'on' | 'take' | 'reveal'
export type Place = 'story' | 'title' | 'st' | 'shelf' | 'board' | 'busy' | 'hush' | 'over'

export interface World {
  W: number; H: number; s: number; vw: number; vh: number; pitch: number
  /** Page pixels to one pixel of the words. */
  p: number
  /** A line of what is said, in page pixels: the same on every screen. */
  line: number
  /** The road at the stations, from the top of the window, in the picture's pixels; and whether there is room for the tall things. */
  G: number; tall: boolean
  /** The one scale of the title, the shelf and the terminal: text, heading, label, bar text, button, edge, bar height. */
  U: { t: number; h: number; l: number; n: number; b: number; e: number; nav: number; cw: number }
  X: { title: number; st: number[]; con: number; tv: number }
  GY: { title: number; con: number }
  cam: { x: number; gy: number; z: number }
  /** `at`: where each member stands, `pose`: how, while nobody walks. `x` moves them all. */
  party: { x: number; at: number[]; pose: number[]; run: boolean; flip: boolean; gather: number; cheer: boolean; show: boolean }
  wins: Array<{ a: number; b: number; w: number; h: number; n: number; up: number; fall: number }>
  door: number; lamp: boolean; inCart: Cart | null; cartDown: number
  lit: [number, number]; swing: number; shake: number; clock: number
  /** The arrow to the real message hops. */
  hop: number
  /** How far a lantern that is just being lit has come, 0 to 1. */
  glow: number
  /** The person wants no movement. */
  still(): boolean
  /** The picture stands still until something calls this. */
  wake(): void
  /** The member in the window: a class of the party and its pose, a class by name, or a terminal's own sign. */
  face(who: number | string | null, pose?: number): void
  /** The real board, small, in the set: `open` from a line to a picture, `k` from the set to the whole window. */
  set(open: number, k: number): void
  /** Where the party stands under the title. */
  lineUp(): number[]
  /** The board as it was. */
  unset(): void
  conX(): number
  gatherX(): number
  size(): void
  draw(): void
  play(name: Move, segs: Seg[], done: () => void): void
  /** Finish the move under way, at once and silently. What must be seen still is, unless `all`. */
  finish(all?: boolean): void
  press(): void
  tread(): void
  start(): void
  stop(): void
}

/** The party's frames: class, then pose. */
export type Sprites = Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>

export interface Shared {
  host: IntroHost
  sprites: Sprites
  sfx: Sounds
  run: { name: Move } | null
  at: Place
  /** 1: the story was skipped; 2: a move was. */
  hurry: number
  /** When the question on the screen became fully visible (performance.now). See core.ts answers. */
  shown: number
  /** When the words in view came up, whoever brought them. */
  since: number
  /** Before anything that happens by itself changes them: they have stood long enough to be read (core.ts STAND_MS). */
  settle(): Promise<void>
  station: number
  agents: AgentStates | null
  extras: [boolean, boolean]
  projects: ProjectOption[]
  chosen: Cart | null
  /** The Mac's folder window is open. */
  asking: boolean
  over: boolean
  /** Run this; if it throws, the intro ends and the board is there. React's error boundaries do not see what is drawn by hand. */
  safely(what: () => void): void
}

export interface Story { story(): void }
export interface Road {
  /** The gate whose command is in the window. */
  gate: AgentId
  chooseGate(a: AgentId): void
  /** It waits for somebody to choose between the gates. */
  choosing(): boolean
  /** What the bell is about just now. */
  bell(): BellStep
  /** How long the question here must have been in view before a key answers it. */
  after(): number
  words(i: number): string
  panel(i: number): void
  go(i: number, back?: boolean): void
  arriveAt(i: number): void
  answer(act: string): void
  dflt(): HTMLElement | null
  back(): void
  marks(i: number): void
  camAt(i: number): { x: number; gy: number }
  crewAt(i: number): { at: number[]; pose: number[] }
  look(): Promise<void>
  /** Somebody did something: the looks come quickly again for a while. */
  stir(): void
  /** The real terminal is up. */
  terminal: { open(agent: AgentId): void; isOpen(): boolean; leave(): Promise<boolean>; heard(states: AgentStates): void; since(): number; main(): HTMLElement | null; answer(act: string): void; drop(): void }
  resetRoad(): void
  /** The window has nothing to say. */
  hushed(): void
}
export interface WayIn {
  items: Cart[]
  cur: number
  agent: AgentId
  pickAgent(a: AgentId): void
  arrive(): void
  toConsole(): void
  shelfFit(): void
  paint(): void
  firstTime(): boolean
  opt(): number
  choose(k: number): void
  pick(i: number): void
  cartRects(p: Cart, lit?: boolean): Array<[number, number, number, number, string]>
  svg(p: Cart): string
  big(printed: number, name: string): void
  current(): HTMLElement | null
  /** What the cartridge in hand opens with. */
  agentFor(): AgentId
}
export interface Cartridge { load(): void; tv(make: () => void): Seg }
export interface Words {
  /** The last scene: the set, the board in it, and whose move it is. */
  meet(): void
  /** Everybody in their place beside the set. */
  seat(): void
  /** The stage is taken: the board is the window again, and then the keyboard is the agent's. */
  take(): void
  /** The end, once the keys are still; `now`: at once. */
  leave(now?: boolean): void
  reword(): void
  /** When a key that could answer an agent was last down. */
  lastKey: number
}

export type Ctx = Shared & World & Story & Road & WayIn & Cartridge & Words & {
  $(name: string): HTMLElement
  all(sel: string, in_?: Element): HTMLElement[]
  focus(el: Element | null): void
}

/** What the window can hold. */
export interface Said { title: string; lines?: readonly string[]; more?: string; acts?: string }
export const act = (id: string, label: string, kind = 'gold'): string => `<button type="button" class="b ${kind}" data-act="${id}"><span>${label}</span></button>`
/** Longer rows sit closer together. */
export const say = ({ title, lines = [], more = '', acts = '' }: Said): string =>
  `<h2${/^[YI]/.test(title) ? ' class="thin"' : ''}>${title}</h2>${lines.map((l) => `<p>${l}</p>`).join('')}${more}${acts ? `<div class="acts${acts.split('<button').length > 3 ? ' three' : ''}">${acts}</div>` : ''}`

export const clamp = (v: number, a: number, b: number): number => Math.max(a, Math.min(b, v))
export const mix = (a: number, b: number, k: number): number => a + (b - a) * k
export const smooth = (k: number): number => k * k * (3 - 2 * k)
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export const stateOf = (x: Pick<Shared, 'agents'>, a: AgentId): AgentState => x.agents?.[a] ?? 'missing'
/** How many of the two can work now. */
export function found(x: Pick<Shared, 'agents'>): 'both' | 'one' | 'none' {
  const n = (['claude', 'codex'] as const).filter((a) => stateOf(x, a) === 'ready').length
  return n === 2 ? 'both' : n === 1 ? 'one' : 'none'
}

/** The party, in the order it walks. */
export const CAST = ['mage', 'summoner', 'wizard', 'paladin', 'fighter', 'cleric', 'bard', 'ranger', 'monk', 'ninja', 'dancer', 'martialartist'] as const
