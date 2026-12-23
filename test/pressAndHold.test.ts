/** A held letter repeats (main/pressAndHold): registered as a fallback, never set, and before the app loads. */
import fs from 'node:fs'
import path from 'node:path'
import { heldLettersRepeat } from '../src/main/pressAndHold'

vi.mock('electron', () => ({ systemPreferences: {} }))
const src = (f: string): string => fs.readFileSync(path.join(__dirname, '../src/main', f), 'utf8')

it.runIf(process.platform === 'darwin')('registers the accent menu off', () => {
  const registerDefaults = vi.fn()
  heldLettersRepeat({ registerDefaults })
  expect(registerDefaults.mock.calls).toEqual([[{ ApplePressAndHoldEnabled: false }]])
})
it('writes nobody\'s settings, and is done before the app is loaded', () => {
  expect(src('pressAndHold.ts')).not.toMatch(/setUserDefault/)
  expect(src('boot.ts')).toMatch(/heldLettersRepeat\(\)\n\s*return import\('\.\/index'\)/)
})
