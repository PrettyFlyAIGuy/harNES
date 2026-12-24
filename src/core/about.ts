/**
 * What the About window may do: open the five addresses below in the browser,
 * show the licenses in Finder, close. Its page (renderer/about.html) runs no
 * code; its buttons are links, and main asks here what each one means.
 */
export const ABOUT_WEBSITE = 'https://harnes.app/'
export const ABOUT_SOURCE = 'https://github.com/PrettyFlyAIGuy/harNES'
/** Whoever made it. */
export const ABOUT_X = 'https://x.com/PrettyFlyAIGuy'
export const ABOUT_GITHUB = 'https://github.com/PrettyFlyAIGuy'
export const ABOUT_MAKER = 'https://flyaiguy.com/'
const ADDRESSES: readonly string[] = [ABOUT_WEBSITE, ABOUT_SOURCE, ABOUT_X, ABOUT_GITHUB, ABOUT_MAKER]
/** Not an address: what LICENSES asks for. Nothing ever loads it. */
export const ABOUT_LICENSES = 'harnes-about:licenses'

export type AboutLink = { kind: 'browser'; url: string } | { kind: 'licenses' }

/** What a link in the window does, or null: refused. The whole address must match, never its beginning. */
export function aboutLink(raw: string): AboutLink | null {
  if (raw === ABOUT_LICENSES) return { kind: 'licenses' }
  return ADDRESSES.includes(raw) ? { kind: 'browser', url: raw } : null
}

/** A key as Electron reports it to main, as much of it as the rule needs. */
export interface AboutKey { type: string; key: string; meta: boolean; control: boolean; alt: boolean; isAutoRepeat: boolean }

/** ESC and ⌘W close it. A held key does not: its first press was for something else. */
export function closesAbout(k: AboutKey): boolean {
  if (k.type !== 'keyDown' || k.isAutoRepeat || k.control || k.alt) return false
  return k.meta ? k.key.toLowerCase() === 'w' : k.key === 'Escape'
}
