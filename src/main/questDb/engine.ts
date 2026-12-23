/**
 * REACHING SQLITE. better-sqlite3, loaded on first use and never at import, so
 * a copy that cannot load it (a bad signature, the wrong build) still starts:
 * the quest database is then unavailable and says so.
 *
 * TWO BUILDS. Electron and the Node that runs the tests cannot load the same
 * binary. The app's is in the package (build/Release, the one that ships);
 * the tests' is kept beside it by scripts/native-sqlite.mjs.
 *
 * Pinned at 12.x: 13 needs Node-API 10 and crashes Electron 33.
 */

import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

export interface Stmt {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint }
  get(...params: unknown[]): unknown
  all(...params: unknown[]): unknown[]
  iterate(...params: unknown[]): IterableIterator<unknown>
}

export interface Db {
  readonly open: boolean
  readonly inTransaction: boolean
  prepare(sql: string): Stmt
  exec(sql: string): unknown
  pragma(sql: string, opts?: { simple?: boolean }): unknown
  backup(file: string): Promise<unknown>
  close(): unknown
}

export interface EngineOptions {
  readonly?: boolean
  fileMustExist?: boolean
  /** How long a statement waits on another writer, in ms. It blocks this thread. */
  timeout?: number
}

export type Engine = (file: string, opts?: EngineOptions) => Db

/** Where the tests' own build of this version is kept, outside anything that ships. */
export function nodeBuildFile(packageDir: string, version: string, abi: string): string {
  return path.join(path.dirname(packageDir), '.cache', 'harnes-native', `better_sqlite3-${version}-node-v${abi}.node`)
}

/** Load SQLite. Throws when it cannot be loaded; the caller goes on without it. */
export function loadEngine(at: { packageDir?: string; nativeBinding?: string } = {}): Engine {
  const load = createRequire(import.meta.url)
  const packageDir = at.packageDir ?? path.dirname(load.resolve('better-sqlite3/package.json'))
  const Database = load(packageDir) as new (file: string, opts: EngineOptions & { nativeBinding: string }) => Db
  const nativeBinding = at.nativeBinding ?? (process.versions.electron
    ? path.join(packageDir, 'build', 'Release', 'better_sqlite3.node')
    : nodeBuildFile(packageDir, (load(path.join(packageDir, 'package.json')) as { version: string }).version, process.versions.modules))
  if (!fs.existsSync(nativeBinding)) throw new Error(`no SQLite build at ${nativeBinding}: run npm run rebuild`)
  return (file, opts = {}) => {
    try {
      return new Database(file, { ...opts, nativeBinding })
    } catch (err) {
      // The binary is loaded on first use: refused, it is not a matter of this file.
      throw String((err as { code?: unknown }).code ?? '') === 'ERR_DLOPEN_FAILED' || /dlopen|NODE_MODULE_VERSION|native module/i.test(String(err)) ? Object.assign(new Error(String(err)), { code: 'HARNES_ENGINE' }) : err
    }
  }
}
