/** THE KILL RULE, by the answer the kill call came back with (K1, 2026-12-21): only a call that ran can have stopped anything. */
import { describe, expect, it } from 'vitest'
import { absorb, bookFacts, bookFromFacts, judge, killNames, learn, newBook, type ShellBook } from '../core'

const T0 = Date.parse('2026-12-21T16:00:00Z')
const L = (o: object, at: number) => JSON.stringify({ ...o, timestamp: new Date(T0 + at).toISOString() })
const use = (id: string, command: string, at: number, background = false) => L({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash', input: { command, ...(background ? { run_in_background: true } : {}) } }] } }, at)
const answer = (content: string, error: boolean, toolUseResult?: unknown) => L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_k1', content, ...(error ? { is_error: true } : {}) }] }, ...(toolUseResult !== undefined ? { toolUseResult } : {}) }, 62_000)
const launch = [
  use('toolu_t1', './train.sh', 0, true),
  L({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_t1', content: 'ok' }] }, toolUseResult: { backgroundTaskId: 'bfern0001' } }, 500),
  use('toolu_k1', 'pkill -f train; pgrep -f train', 59_000),
  L({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification>\n<task-id>bfern0001</task-id>\n<status>failed</status>\n<summary>Background command "x" failed with exit code 143</summary>\n</task-notification>' }, 60_000),
]
const read = (lines: string[], book: ShellBook = newBook()) => { for (const l of lines) absorb(book, l); return book }
const state = (b: ShellBook) => judge(b.shells.get('bfern0001')!, { now: T0 + 120_000, paneStartedAt: null })!.state

describe('the answer to a kill call', () => {
  it.each([
    ['an exit code', answer('Exit code 1', true, 'Error: Exit code 1'), 'stopped'],
    ['an exit code, worded with Error', answer('Error: Exit code 1', true), 'stopped'],
    ['a time limit', answer('Command timed out after 2m 0s', true), 'stopped'],
    ['nothing, in a row with no result object', answer('', false), 'stopped'],
    ['a refusal by the owner', answer("The user doesn't want to proceed with this tool use.", true, 'User rejected tool use'), 'failed'],
    ['a refusal by a rule', answer('Permission to use Bash with command pkill has been denied.', true), 'failed'],
    ['a call that was cancelled', answer('<tool_use_error>Cancelled: parallel tool call errored</tool_use_error>', true), 'failed'],
  ])('%s', (_n, line, want) => {
    expect(state(read([...launch, line]))).toBe(want)
  })
  it('is still read after a restart between the call and its answer', () => {
    const { book } = bookFromFacts(JSON.parse(JSON.stringify(bookFacts(read(launch), {}))))
    expect(state(read([answer('Exit code 1', true)], book))).toBe('stopped')
  })
})

it.each([
  ['kill 4242', true], ['kill -9 4242', true], ['kill -s TERM 7 4242; sleep 1', true], ['kill 4243', false], ['echo 4242; kill 7', false],
  ['pkill -f train', true], ["pkill -TERM -f 'train\\.sh'", true], ['killall node', false], ['pkill -f "$NAME"', false], ['kill $(cat a.pid)', false], ['lsof -ti:80 | xargs kill', false],
] as Array<[string, boolean]>)('%s names the command: %s', (command, want) => {
  expect(killNames(command, { command: './train.sh', procs: [{ pid: 4242, birth: 1 }] })).toBe(want)
})

it('a session read again from a shorter file keeps what it had said', () => {
  const old = read([...launch, answer('Exit code 1', true)]).shells.get('bfern0001')!
  const now = read(launch.slice(0, 2)).shells.get('bfern0001')!
  learn(now, old, true)
  expect(now).toMatchObject({ agentKill: true, notice: { exitCode: 143 } })
})
