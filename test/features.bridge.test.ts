import { readFileSync } from 'node:fs'
import { CH } from '@shared/ipc'
import { featureBridges } from '../src/features/preload'

describe('the features\' part of the bridge', () => {
  it('stays an allowlist: every call goes to its own channel', async () => {
    const seen: unknown[][] = []
    const bridge = featureBridges({ invoke: (async (...a: unknown[]) => { seen.push(a) }) as never }) as Record<string, (...a: unknown[]) => Promise<unknown>>
    for (const [name, call] of Object.entries(bridge)) {
      seen.length = 0
      await call('x', 'y', 'z')
      expect(seen[0]![0]).toBe(`harnes:${name}`)
    }
  })
  it('no feature can take a name the host already uses', () => {
    const bridge = featureBridges({ invoke: async () => {} })
    for (const name of Object.keys(bridge)) expect(Object.keys(CH)).not.toContain(name)
  })
  it('the preload exposes no generic invoke', () => {
    for (const file of ['src/main/preload.ts', 'src/features/preload.ts']) {
      expect(readFileSync(file, 'utf8')).not.toMatch(/invoke:|ipcRenderer\b.*\.\.\.args|\binvoke\(channel/)
    }
  })
})
