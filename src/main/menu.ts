/**
 * THE MENU BAR. harNES sets its own because Electron's default one ships three
 * ways to wipe the board: File > Close (⌘W), View > Reload (⌘R) and View >
 * Toggle Developer Tools. Terminals live in the window's page, so a reload
 * empties every one of them.
 *
 * Edit stays whole: without its roles ⌘C, ⌘V and ⌘Z do nothing on a Mac. ⌘W is
 * in no menu, so it reaches the window, which closes the open screen or ejects
 * the active pane.
 */

import type { MenuItemConstructorOptions } from 'electron'

/** Under the version in About harNES: where the licenses are, for whoever has only the app. */
export const ABOUT_CREDITS = `harNES's code is free software under the GNU GPL, version 3. Its art, name and logo are not covered by it.

The licenses, with those of Electron, Chromium and everything else harNES is built with, are inside the app. In Finder, right-click harNES and choose Show Package Contents, then open Contents and Resources.`

/** `dev`: the page comes from the dev server, where reloading it is the point. */
export function menuTemplate(dev: boolean, help: ReadonlyArray<{ label: string; click(): void }> = []): MenuItemConstructorOptions[] {
  return [
    { role: 'appMenu' },
    { role: 'editMenu' },
    ...(dev ? [{ label: 'Develop', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }] } satisfies MenuItemConstructorOptions] : []),
    // Written out, not `windowMenu`: some platforms' version holds a Close item.
    { label: 'Window', role: 'window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'front' }] },
    // Only what the features put there (host helpItems): no Help menu for nothing.
    ...(help.length ? [{ role: 'help', submenu: help.map(({ label, click }) => ({ label, click: () => click() })) } satisfies MenuItemConstructorOptions] : []),
  ]
}
