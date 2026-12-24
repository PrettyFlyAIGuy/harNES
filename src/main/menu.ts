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

/** `dev`: the page comes from the dev server, where reloading it is the point. `about` opens harNES's own window (main/about). */
export function menuTemplate(dev: boolean, about: () => void, help: ReadonlyArray<{ label: string; click(): void }> = []): MenuItemConstructorOptions[] {
  return [
    // Electron's own list for this menu, with the first item ours and the name as it is written.
    { role: 'appMenu', submenu: [
      { label: 'About harNES', click: () => about() },
      { type: 'separator' }, { role: 'services' },
      { type: 'separator' }, { role: 'hide', label: 'Hide harNES' }, { role: 'hideOthers' }, { role: 'unhide' },
      { type: 'separator' }, { role: 'quit', label: 'Quit harNES' },
    ] },
    { role: 'editMenu' },
    ...(dev ? [{ label: 'Develop', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }] } satisfies MenuItemConstructorOptions] : []),
    // Written out, not `windowMenu`: some platforms' version holds a Close item.
    { label: 'Window', role: 'window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { role: 'togglefullscreen' }, { type: 'separator' }, { role: 'front' }] },
    // Only what the features put there (host helpItems): no Help menu for nothing.
    ...(help.length ? [{ role: 'help', submenu: help.map(({ label, click }) => ({ label, click: () => click() })) } satisfies MenuItemConstructorOptions] : []),
  ]
}
