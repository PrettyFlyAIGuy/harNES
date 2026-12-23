/** Opening harNES while the last one is still closing, stuck, or already open (main/instance). */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DONE_MS, QUIT_STUCK_MS, SILENT_MS, endForCertain, holdInstance, readNote, stillThere, turn, turnNow, waitingWords, type InstanceNote } from '../src/main/instance'
import { QUIT_BUDGET_MS } from '../src/main/ports'

const T = 1_000_000
const note = (state: InstanceNote['state'], at = T): InstanceNote => ({ pid: 1, born: null, state, at })
let home = ''
beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-inst-')) })
afterEach(() => { fs.rmSync(home, { recursive: true, force: true }) })

describe('whose turn it is', () => {
  it('starts when nobody is there, or the one there has gone', () => {
    expect(turnNow(null, 0, false, T)).toBe('start')
    for (const s of ['up', 'quitting', 'done'] as const) expect(turnNow(note(s), T, false, T)).toBe('start')
  })
  it('an open one that answers comes forward; one gone quiet is said to be', () => {
    expect(turnNow(note('up'), T, true, T + SILENT_MS - 1)).toBe('open')
    expect(turnNow(note('up'), T, true, T + SILENT_MS)).toBe('stuck-open')
  })
  it('waits for one that is closing, for longer than a quit can take, then says it is stuck and still waits', () => {
    expect(QUIT_STUCK_MS).toBeGreaterThan(QUIT_BUDGET_MS + 4_000)
    expect(turnNow(note('quitting'), T, true, T + QUIT_STUCK_MS - 1)).toBe('closing')
    expect(turnNow(note('quitting'), T, true, T + 3600_000)).toBe('stuck-closing')
  })
  it('one that has saved everything gets a moment to go, and is not waited for after that', () => {
    expect(turnNow(note('done'), T, true, T + 100)).toBe('closing')
    expect(turnNow(note('done'), T, true, T + DONE_MS)).toBe('start')
  })
})

it('the note is written, says what it is told, and is readable by the next copy', () => {
  const t = holdInstance(home)
  expect(readNote(home).note).toMatchObject({ pid: process.pid, state: 'up' })
  expect(Date.now() - readNote(home).beat).toBeLessThan(5_000)
  t.say('quitting')
  expect(readNote(home).note!.state).toBe('quitting')
  // Its own note never holds a copy up.
  expect(turn(home)).toBe('start')
  fs.writeFileSync(path.join(home, 'instance.json'), '{"pid":')
  expect(turn(home)).toBe('start')
})

it('a pid used again by something else is not harNES', () => {
  const mine = { pid: process.pid, state: 'quitting' as const, at: 0 }
  expect(stillThere({ ...mine, born: 1_000 })).toBe(false)
  expect(stillThere({ ...mine, born: Date.now() - process.uptime() * 1_000 })).toBe(true)
  expect(stillThere({ ...mine, pid: 99_998, born: null })).toBe(false)
})

it('a process that will not go is ended from outside, one that goes is left alone', async () => {
  const deaf = spawn('/bin/sh', ['-c', 'trap "" TERM HUP INT; echo up; while :; do sleep 0.2; done'], { stdio: ['ignore', 'pipe', 'ignore'] })
  await new Promise((r) => deaf.stdout.once('data', r))
  const how = new Promise<string | null>((r) => deaf.on('exit', (_c, sig) => r(sig)))
  endForCertain(deaf.pid!, 300)
  expect(await how).toBe('SIGKILL')
}, 30_000)

it('the words are plain, and never end on one word alone', () => {
  for (const t of ['closing', 'stuck-closing', 'stuck-open'] as const) {
    const w = waitingWords(t)
    for (const line of w.body) expect(line).toMatch(/\u00a0\S+$/)
    expect(JSON.stringify(w)).not.toContain('\u00b7')
  }
})
