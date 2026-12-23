/** What a launch book keeps of a task's end. */
import { expect, it } from 'vitest'
import { absorbLaunch, newLaunchBook } from '../core'

const T = Date.UTC(2026, 11, 21, 18)

it('a launch book keeps when a task was first said to be over, told or only queued', () => {
  const b = newLaunchBook()
  const text = '<task-notification>\n<task-id>bfern0002</task-id>\n<status>failed</status>\n<summary>x</summary>\n</task-notification>'
  const at = (s: number) => new Date(T + s * 1_000).toISOString()
  absorbLaunch(b, JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: at(1), content: text }))
  expect([b.over, b.delivered]).toEqual([{ bfern0002: T + 1_000 }, {}])
  absorbLaunch(b, JSON.stringify({ type: 'user', timestamp: at(9), origin: { kind: 'task-notification' }, message: { role: 'user', content: text } }))
  expect([b.over, b.delivered]).toEqual([{ bfern0002: T + 1_000 }, { bfern0002: T + 9_000 }])
})
