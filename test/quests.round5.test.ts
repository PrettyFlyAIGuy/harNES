/**
 * LEGACY IMPORT PER PROFILE (round 5, finding 5): a default-login import mark
 * made a second profile with the same session id skip its own v1 file.
 */
import { questKey } from '../src/core/quests'
import { QuestStore, historicalMark, importMark, migrateMark } from '../src/main/quests'

const S = '3c1e08e3-0000-4000-8000-000000000005'
const key = (profile: string | null, id: string) => questKey({ kind: 'helper', profile, sessionId: S, nativeId: id })

describe('legacy import marks by profile', () => {
  it('today\'s default-login mark does not stop a profile importing its own file, and the default\'s rows stay its own', () => {
    const q = new QuestStore()
    expect(q.importLegacy(S, { read: ['d1'] }, null)).toBe(true)
    expect(q.importLegacy(S, { read: ['p1'], cleared: { p2: 'x' } }, '/acct/b')).toBe(true)
    expect(q.get(key('/acct/b', 'p1'))?.seenAttempt).toBe('legacy')
    expect(q.get(key('/acct/b', 'p2'))?.clearedAttempt).toBe('stamp:x')
    // The default login's own legacy row is not moved to the profile.
    expect(q.get(key(null, 'd1'))?.seenAttempt).toBe('legacy')
    expect(q.get(key('/acct/b', 'd1'))).toBeUndefined()
    expect(q.data().imported).toEqual([importMark(null, S), importMark('/acct/b', S)])
  })

  it('an early build\'s unscoped mark reads as historical, never as today\'s default mark', () => {
    expect(migrateMark(`mercs:${S}`)).toBe(historicalMark(S))
    expect(historicalMark(S)).not.toBe(importMark(null, S))
  })
})

describe('a checkpoint needs the read-time print (round 5, finding 7)', () => {
  it('device and inode alone, or a print for another offset: nothing is saved', async () => {
    const fs = await import('node:fs')
    const os = await import('node:os')
    const path = await import('node:path')
    const { saveCheckpoint, loadCheckpoint } = await import('../src/main/checkpoint')
    const { printBefore } = await import('../src/main/recordFile')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnes-ck-r5-'))
    try {
      const src = path.join(dir, 't.jsonl')
      fs.writeFileSync(src, 'a\nb\n')
      const st = fs.statSync(src)
      const cache = path.join(dir, 'cache')
      const isN = (x: unknown): x is { n: number } => !!x
      await saveCheckpoint(cache, src, 'k', 4, { n: 1 }, { dev: st.dev, ino: st.ino })
      await saveCheckpoint(cache, src, 'k', 4, { n: 1 })
      await saveCheckpoint(cache, src, 'k', 4, { n: 1 }, { dev: st.dev, ino: st.ino, print: await printBefore(src, 2), printAt: 2 })
      expect(await loadCheckpoint(cache, src, 'k', isN)).toBeNull()
      // Rewritten on the same inode since the read: the read-time print no longer matches.
      const read = { dev: st.dev, ino: st.ino, print: await printBefore(src, 4), printAt: 4 }
      fs.writeFileSync(src, 'z\nz\n', { flag: 'r+' })
      await saveCheckpoint(cache, src, 'k', 4, { n: 1 }, read)
      expect(await loadCheckpoint(cache, src, 'k', isN)).toBeNull()
      // With it, and the file still those bytes: saved.
      await saveCheckpoint(cache, src, 'k', 4, { n: 2 }, { dev: st.dev, ino: st.ino, print: await printBefore(src, 4), printAt: 4 })
      expect((await loadCheckpoint(cache, src, 'k', isN))?.facts).toEqual({ n: 2 })
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
