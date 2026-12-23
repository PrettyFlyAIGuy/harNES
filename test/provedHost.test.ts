/** WHILE THE PROCESS LIST CANNOT BE READ: a session record written by the process proved to be the pane's own is the pane's. Any other is not. */
import { describe, expect, it } from 'vitest'
import { readClaudePidStates, type PidFileDeps } from '../src/main/claudePidFiles'

const START = 'Mon Dec 21 10:00:00 2026'
const file = (pid: number, sessionId: string, start = START) => ({ [`${pid}.json`]: JSON.stringify({ pid, sessionId, kind: 'interactive', status: 'busy', procStart: start, cwd: '/w' }) })
const run = async (files: Record<string, string>, host: { pid: number; start: string } | null, parents: Map<number, number> | null = null) => {
  const deps: PidFileDeps = { processParents: async () => parents, ptyPid: () => 50, listDir: async () => Object.keys(files), readFile: async (f) => files[f.split('/').pop()!]!, home: () => '/h', alive: () => true } as PidFileDeps
  return (await readClaudePidStates([{ id: 'p1', configDir: null, adoptedId: null, watcherSessionId: 's1', host }], deps)).get('p1')
}

describe('after a /clear while ps fails', () => {
  it('the pane\'s own process, by pid and start: its new session', async () => {
    expect(await run(file(60, 's2'), { pid: 60, start: START })).toMatchObject({ sessionId: 's2', inPane: true })
  })
  it.each([
    ['nothing proved before', file(60, 's2'), null],
    ['the pid is another process now', file(60, 's2', 'Mon Dec 21 11:00:00 2026'), { pid: 60, start: START }],
    ['another process\'s record', file(61, 's9'), { pid: 60, start: START }],
    ['its record states no start', { '60.json': JSON.stringify({ pid: 60, sessionId: 's2', kind: 'interactive', status: 'busy' }) }, { pid: 60, start: START }],
  ] as Array<[string, Record<string, string>, { pid: number; start: string } | null]>)('%s: not known', async (_n, files, host) => {
    expect(await run(files, host)).toBeNull()
  })
  it('the list can be read: it decides, not what was proved before', async () => {
    expect(await run(file(60, 's2'), { pid: 60, start: START }, new Map([[60, 1]]))).toBeNull()
  })
})
