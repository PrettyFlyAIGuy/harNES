import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { questKey, type QuestRecord } from '@core/quests'
import type { Db, Engine, Stmt } from '../../src/main/questDb/engine'
import type { LegacySource } from '../../src/main/questDb/legacy'
import { all, cleanUp, engine, open, rec, T0, tempHome } from './helpers'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
let childDir = ''

beforeAll(async () => {
  // Inside node_modules so the bundle finds better-sqlite3 as the app would.
  childDir = fs.mkdtempSync(path.join(root, 'node_modules', '.cache-questdb-'))
  await build({
    entryPoints: [path.join(here, 'child.ts')], outfile: path.join(childDir, 'child.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node20',
    alias: { '@core': path.join(root, 'src/core'), '@shared': path.join(root, 'src/shared') }, external: ['electron'], logLevel: 'silent',
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  })
}, 60_000)
afterAll(() => fs.rmSync(childDir, { recursive: true, force: true }))
afterEach(cleanUp)

/** Start the child and SIGKILL it `after` ms from its first word. Returns all it said. */
function killAfter(what: string, home: string, after: number): Promise<{ said: string[]; err: string; killed: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(childDir, 'child.mjs'), what, home], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, HOME: home } })
    let out = ''
    let err = ''
    let timer: NodeJS.Timeout | null = null
    child.stdout.on('data', (b: Buffer) => {
      out += b.toString()
      timer ??= setTimeout(() => child.kill('SIGKILL'), after)
    })
    child.stderr.on('data', (b: Buffer) => void (err += b.toString()))
    child.on('close', (_c, sig) => {
      if (timer) clearTimeout(timer)
      resolve({ said: out.split('\n').filter(Boolean), err, killed: sig === 'SIGKILL' })
    })
  })
}

const sound = (home: string) => {
  expect(all(home, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }])
}

describe('killed mid-write', () => {
  it('keeps every tick it said was saved, and each tick whole or not at all', async () => {
    const home = tempHome()
    let last = -1
    for (const ms of [15, 40, 90]) {
      const sub = path.join(home, String(ms))
      const got = await killAfter('write', sub, ms)
      expect(got.err).toBe('')
      expect(got.killed).toBe(true)
      last = Number(got.said.at(-1))
      sound(sub)
      const have = (sql: string) => new Set(all<{ id: string }>(sub, sql).map((r) => Number(r.id)))
      const helpers = have("SELECT substr(native_id, 2) AS id FROM attempts WHERE kind = 'helper'")
      const shells = have("SELECT substr(native_id, 2) AS id FROM attempts WHERE kind = 'shell'")
      const prompts = have("SELECT substr(body, 15) AS id FROM texts WHERE role = 'prompt'")
      for (let i = 0; i <= last; i++) expect(helpers.has(i)).toBe(true)
      expect(shells).toEqual(helpers)
      expect(prompts).toEqual(helpers)
      expect(helpers.size - (last + 1)).toBeLessThanOrEqual(1)
      const db = open(sub)
      const before = all(sub, 'SELECT * FROM attempts ORDER BY quest_key')
      db.rebuild()
      db.close()
      expect(all(sub, 'SELECT * FROM attempts ORDER BY quest_key')).toEqual(before)
    }
    expect(last).toBeGreaterThan(0)
  }, 60_000)
})

const legacyRecords = (n: number): QuestRecord[] => Array.from({ length: n }, (_, i) =>
  i % 3 === 0 ? rec('shell', `b${i}`, { state: 'failed', endedAt: T0, exitCode: 1, extra: { command: `run ${i}` } }) : rec('helper', `h${i}`, { state: 'done', endedAt: T0, seenAttempt: i % 2 ? `uuid:h${i}-1` : null }))

function expectImportedOnce(home: string, records: QuestRecord[]): void {
  sound(home)
  const rows = all<{ quest_key: string }>(home, "SELECT quest_key FROM events WHERE type = 'quest.imported'").map((r) => r.quest_key)
  expect(rows.length).toBe(records.length)
  expect(new Set(rows)).toEqual(new Set(records.map((r) => questKey(r))))
  expect(all<{ n: number }>(home, 'SELECT count(*) AS n FROM attempts')[0]!.n).toBe(records.length)
  expect(all<{ n: number }>(home, "SELECT count(*) AS n FROM texts WHERE role = 'title'")[0]!.n).toBe(records.length)
  expect(all(home, "SELECT basis FROM (SELECT count(*) AS basis FROM events WHERE type = 'import.done')")).toEqual([{ basis: 2 }])
}

describe('an import stopped partway', () => {
  it('by SIGKILL, at many moments, then run again: everything once', async () => {
    const records = legacyRecords(3_000)
    let killed = 0
    for (const ms of [0, 5, 15, 30, 60, 100, 160]) {
      const home = tempHome()
      fs.writeFileSync(path.join(home, 'legacy.json'), JSON.stringify(records))
      const first = await killAfter('import', home, ms)
      if (first.killed) killed += 1
      const second = await killAfter('import', home, 60_000)
      expect(second.err).toBe('')
      expect(second.said.at(-1)).toBe('done')
      expectImportedOnce(home, records)
    }
    expect(killed).toBeGreaterThan(2)
  }, 120_000)

  it('at every single statement it runs, then run again: everything once', () => {
    const records = legacyRecords(6)
    const sources = (): LegacySource[] => [
      { name: 'quests.json', state: 'read', records: records.slice(0, 3), left: 0 }, { name: 'layout.json', state: 'read', records: records.slice(3), left: 0 },
    ]
    /** An engine whose every statement fails from the `at`th on, as a process that has stopped. */
    const dying = (at: number, ran: { n: number }) => (): Engine => {
      const real = engine()
      const step = <T,>(fn: () => T): T => {
        ran.n += 1
        if (ran.n >= at) throw Object.assign(new Error('stopped here'), { code: 'SQLITE_IOERR' })
        return fn()
      }
      return (file, o) => {
        const db = real(file, o)
        const wrap = (s: Stmt): Stmt => ({ run: (...a) => step(() => s.run(...a)), get: (...a) => step(() => s.get(...a)), all: (...a) => step(() => s.all(...a)), iterate: (...a) => s.iterate(...a) })
        return new Proxy(db, {
          get(t, k) {
            if (k === 'prepare') return (sql: string) => wrap(t.prepare(sql))
            if (k === 'exec') return (sql: string) => step(() => t.exec(sql))
            const v = Reflect.get(t, k, t) as unknown
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v
          },
        }) as Db
      }
    }
    const total = { n: 0 }
    open(tempHome(), { engine: dying(Infinity, total), legacy: sources }).close()
    expect(total.n).toBeGreaterThan(50)
    for (let at = 1; at <= total.n; at++) {
      const home = tempHome()
      open(home, { engine: dying(at, { n: 0 }), legacy: sources }).close()
      const db = open(home, { legacy: sources })
      expect(db.status()).toMatchObject({ state: 'saving', message: null })
      db.close()
      expectImportedOnce(home, records)
      cleanUp()
    }
  }, 120_000)
})
