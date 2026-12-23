/**
 * A COPY THAT IS REFUSED DOES NOTHING MORE. In Electron, once it is ready,
 * neither app.exit nor process.exit stops the code that called it, and a
 * refused copy went on to write its note over the running one's and load the
 * app beside it (found in the sandbox, 2026-12-21). Here both exits return.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const loaded = vi.fn()
const exits: string[] = []
vi.mock('electron', () => ({
  app: { requestSingleInstanceLock: () => false, exit: () => { exits.push('app') }, on: () => {}, off: () => {}, whenReady: async () => {} },
  BrowserWindow: class {},
}))
vi.mock('../src/main/index', () => { loaded(); return {} })

it('writes no note and loads nothing, though the exits come back', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-boot-'))
  vi.stubEnv('HOME', home)
  for (const k of Object.keys(process.env)) if (k.startsWith('HARNES_')) vi.stubEnv(k, '')
  const exit = vi.spyOn(process, 'exit').mockImplementation((() => { exits.push('process') }) as never)
  void import('../src/main/boot')
  await vi.waitFor(() => expect(exits).toEqual(['app', 'process']), 20_000)
  await new Promise((r) => setTimeout(r, 200))
  expect(loaded).not.toHaveBeenCalled()
  expect(fs.existsSync(path.join(home, '.harnes/instance.json'))).toBe(false)
  exit.mockRestore()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
}, 30_000)
