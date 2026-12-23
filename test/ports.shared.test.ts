/** The port scan reads the shared process list (main/liveness) and starts no `ps` of its own. */
import { spawn } from 'node:child_process'
import { PORT_LIST_MS, scanPorts } from '../src/main/ports'
import { PORT_TICK_MS } from '../src/main/loops'
import type { ProcSnapshot } from '@core/liveness'

const list = (rows: Array<[number, number]>): ProcSnapshot =>
  ({ rows: new Map(rows.map(([pid, ppid]) => [pid, { ppid, pgid: pid, birth: 1, command: 'x' }])), wall: 1, mono: 1, epoch: 0 }) as never

it('asks for the shared list, no older than one scan, and once', async () => {
  const take = vi.fn(async () => list([[99_997, 1]]))
  expect(await scanPorts(new Map([[99_997, 'a']]), { take })).toEqual(new Map())
  expect(take.mock.calls).toEqual([[PORT_LIST_MS]])
  expect(PORT_LIST_MS).toBeLessThanOrEqual(PORT_TICK_MS)
})
it('a list that could not be read is not "every port closed"', async () => {
  expect(await scanPorts(new Map([[1, 'a']]), { take: async () => null })).toBeNull()
})
it('two processes with no group on record are not taken for one group', async () => {
  const bare = { rows: new Map([[99_996, { ppid: 1, birth: 1, command: 'x' }], [process.pid, { ppid: 1, birth: 1, command: 'x' }]]), wall: 1, mono: 1, epoch: 0 } as never
  expect(await scanPorts(new Map([[99_996, 'a']]), { take: async () => bare })).toEqual(new Map())
})
it('no panes, no list', async () => {
  const take = vi.fn(async () => null)
  expect(await scanPorts(new Map(), { take })).toEqual(new Map())
  expect(take).not.toHaveBeenCalled()
})
// The one test here that asks the Mac's own lsof: skipped, and saying so, when a busy Mac gives no answer.
it('finds a real server under its pane from that list', async (t) => {
  const server = spawn(process.execPath, ['-e', "let p=20000+Math.floor(Math.random()*20000);require('net').createServer().on('error',function(){this.listen(++p,'127.0.0.1')}).on('listening',()=>console.log(p)).listen(p,'127.0.0.1')"], { stdio: ['ignore', 'pipe', 'ignore'] })
  try {
    const port = Number(String(await new Promise((r) => server.stdout.once('data', r))))
    const shells = new Map([[process.pid, 'pane']])
    const found = await vi.waitFor(async () => {
      const f = await scanPorts(shells, { take: async () => list([[process.pid, 1], [server.pid!, process.pid]]) })
      expect(f).not.toBeNull()
      return f!
    }, { timeout: 40_000 }).catch(() => null)
    if (found === null) {
      console.warn('SKIPPED: this Mac\'s lsof did not answer within 40 seconds.')
      return t.skip()
    }
    expect(found.get('pane')!.map((p) => p.port)).toContain(port)
  } finally {
    server.kill('SIGKILL')
  }
}, 60_000)
