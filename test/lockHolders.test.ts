import { expect, it, vi } from 'vitest'
import { lockHolders } from '../src/main/lockHolders'

const LSOF = ['p10', 'f3', 'n/Users/x/.codex/tmp/a/.lock', 'f9', 'n/private/h/.codex/thread-writer-locks/one.lock', 'p20', 'f4', 'n/private/h/.codex/thread-writer-locks/two.lock', 'p30', 'f1', 'n/dev/null']
it('names the holders of the files under the folder, with their commands', async () => {
  const list = vi.fn(async (cmd: string) => (cmd.endsWith('lsof') ? LSOF : ['   10 codex --yolo', '   20 /x/codex app-server --listen unix://']))
  expect(await lockHolders('codex', '/h/.codex/thread-writer-locks', list)).toEqual([
    { file: '/private/h/.codex/thread-writer-locks/one.lock', pid: 10, command: 'codex --yolo' },
    { file: '/private/h/.codex/thread-writer-locks/two.lock', pid: 20, command: '/x/codex app-server --listen unix://' },
    { file: '', pid: 30, command: '' },
  ])
})
it('a listing that failed says nothing, and is not the same as nobody', async () => {
  expect(await lockHolders('codex', '/h/locks', async () => null)).toBeNull()
  expect(await lockHolders('codex', '/h/thread-writer-locks', async (cmd) => (cmd.endsWith('ps') ? null : LSOF))).toBeNull()
  expect(await lockHolders('codex', '/h/locks', async () => [])).toEqual([])
})
