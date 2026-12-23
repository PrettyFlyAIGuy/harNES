/**
 * WHEN A MAC BANNER DOES NOT SHOW: the words for it in the intro and in CONFIG,
 * and what comes after each answer in the intro. The intro says it as somebody in the
 * picture would, CONFIG says it plainly; both name the same switch and the same order.
 *
 * harNES CANNOT KNOW whether macOS lets it show banners, so the person is asked.
 * Electron 33 has nothing that says it: isSupported() is about the system, `failed`
 * is only for Windows, and `show` means that macOS took the banner, not that it was
 * seen. So every sentence here is true whether banners are allowed, refused or not
 * asked for yet, and whether macOS opens harNES's own page or the list of all apps.
 */

const n = '\u00a0'

export const OPEN_SETTINGS = 'OPEN MAC SETTINGS'
/** What to do on the page the button opens. */
export const SWITCH_ON = `Switch on Allow notifications. If you see a list of apps, choose harNES${n}first.`
/** No link leads to the switch itself: the Focus page in the Mac's settings has none. */
export const FOCUS_OFF = `A Focus, like Do Not Disturb, hides banners. Click Control Center in the menu bar, then Focus, and turn it${n}off.`

/** The bell's screens, one thing at a time. */
export type BellStep = 'first' | 'asking' | 'seen' | 'works' | 'fix' | 'opened' | 'now' | 'focus' | 'without'
export type BellAct = 'ring' | 'saw' | 'missed' | 'settings' | 'returned'
/** What harNES does as well: one banner, or the Mac's settings. */
export interface BellMove { step: BellStep; ring?: boolean; open?: boolean }

/** `asks`: this may be the first banner ever, which the Mac answers with its own question. */
export function bellNext(step: BellStep, act: BellAct, asks: boolean): BellMove {
  switch (act) {
    case 'ring':
      if (step === 'first') return { step: asks ? 'asking' : 'seen', ring: true }
      // Looked for once already: asked about in the words of a second time.
      return { step: step === 'opened' || step === 'focus' || step === 'without' ? 'now' : 'seen', ring: true }
    case 'returned':
      // Once, and only for somebody who is back from the settings.
      return step === 'opened' ? { step: 'now', ring: true } : { step }
    case 'saw': return { step: 'works' }
    case 'settings': return { step: 'opened', open: true }
    case 'missed': return { step: step === 'now' ? 'focus' : 'fix' }
  }
}
/** After a second reason was given and it still does not show, there is nothing more to try here. */
export const bellMissed = (step: BellStep, triedFocus: boolean): BellMove =>
  (step === 'now' && triedFocus ? { step: 'without' } : bellNext(step, 'missed', false))

/** One screen of the intro's bell: whoever stands there says it, a line at a time. */
export interface BellScreen { title: string; lines: readonly string[]; acts: ReadonlyArray<readonly [act: BellAct | 'on', label: string]> }
const CONTINUE = ['on', 'CONTINUE'] as const
const RING_AGAIN = ['ring', 'RING AGAIN'] as const
const YES_NO = [['saw', 'YES'], ['missed', 'NO']] as const
export const BELL: Readonly<Record<BellStep, BellScreen>> = {
  first: { title: 'MAC NOTIFICATIONS', lines: ['When an agent needs you, this bell rings.', 'Ring it, and your Mac asks for permission.'], acts: [['ring', 'RING THE BELL'], ['on', 'NOT NOW']] },
  asking: { title: 'YOUR MAC IS ASKING', lines: ['Look to the top right and press Allow.', 'No Allow button? Open Options to find it.'], acts: [['ring', 'I PRESSED ALLOW'], ['ring', 'IT DID NOT ASK']] },
  seen: { title: 'DID YOU SEE IT?', lines: ['A message should fly in at the top right.'], acts: YES_NO },
  works: { title: 'THE BELL WORKS', lines: ['Wander as you like. It will call you back.'], acts: [CONTINUE, RING_AGAIN] },
  fix: { title: 'THE BELL IS SILENT', lines: ['In Mac Settings, turn on Allow notifications.', 'See a list of apps? Choose harNES first.'], acts: [['settings', OPEN_SETTINGS], CONTINUE] },
  opened: { title: 'IN MAC SETTINGS', lines: ['Turn on Allow notifications.', 'See a list of apps? Choose harNES first.', 'Come back, and the bell rings again.'], acts: [RING_AGAIN, ['settings', OPEN_SETTINGS], CONTINUE] },
  now: { title: 'AND NOW?', lines: ['I rang again. Did a message fly in?'], acts: YES_NO },
  focus: { title: 'STILL NOTHING?', lines: ['A Focus, like Do Not Disturb, hides it.', 'Click Control Center in the menu bar,', 'then Focus, and turn it off.'], acts: [RING_AGAIN, CONTINUE] },
  without: { title: 'NO BELL, NO MATTER', lines: ['harNES still shows you who is waiting.', 'You can turn it on in CONFIG any time.'], acts: [CONTINUE, RING_AGAIN] },
}

/** CONFIG's row, before its TEST, after it, and once back from the settings. */
export const CONFIG_BANNER = {
  before: `The first time, your Mac asks. Press Allow. No banners? Press ${OPEN_SETTINGS}. ${SWITCH_ON}`,
  sent: `Did you see it? If your Mac asks, press Allow. If nothing came, press ${OPEN_SETTINGS}. ${SWITCH_ON}`,
  back: `harNES rang again. Still nothing? ${FOCUS_OFF}`,
} as const
