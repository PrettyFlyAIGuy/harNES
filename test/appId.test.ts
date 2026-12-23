/**
 * THE APP'S ID IS SAID TWICE: where it is packaged, and in the link that opens
 * its row in the Mac's notification settings. After 1.0 it never changes:
 * macOS keeps every permission a person gave under it.
 */
import fs from 'node:fs'
import path from 'node:path'

const read = (f: string) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8')

it('is the same in the package and in the link to its notification settings', () => {
  const id = /^appId: (\S+)$/m.exec(read('electron-builder.yml'))?.[1]
  expect(id).toBe('app.harnes.console')
  const links = [...read('src/main/index.ts').matchAll(/Notifications-Settings\.extension\?id=([\w.]+)/g)].map((m) => m[1])
  expect(links).toEqual([id])
})
