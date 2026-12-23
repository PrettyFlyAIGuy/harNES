/**
 * The node-backed FileSystemPort.
 *
 * The ONLY file in src/agents that touches a real disk, which is what keeps the
 * adapters themselves importable by the renderer and testable without one. Main
 * hands this to `locate`; a test hands it a tree written in the test file.
 *
 * Every method swallows its errors and returns an empty answer, because an
 * adapter searching for a session it has not found yet is the normal case and
 * not an exception - a directory that does not exist is simply a directory with
 * nothing in it.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { FileSystemPort } from './types'

export const NODE_FS: FileSystemPort = {
  list(dir) {
    try {
      return fs
        .readdirSync(dir, { withFileTypes: true })
        .map((e) => ({ name: e.name, isDir: e.isDirectory() }))
    } catch {
      return []
    }
  },
  mtime(file) {
    try {
      return fs.statSync(file).mtimeMs
    } catch {
      return null
    }
  },
  head(file, bytes) {
    let fd: number | null = null
    try {
      fd = fs.openSync(file, 'r')
      const buf = Buffer.alloc(bytes)
      const n = fs.readSync(fd, buf, 0, bytes, 0)
      return buf.subarray(0, n).toString('utf8')
    } catch {
      return null
    } finally {
      if (fd !== null) {
        try {
          fs.closeSync(fd)
        } catch {
          // Closing a descriptor that is already gone is not a failure.
        }
      }
    }
  },
  join: (...parts) => path.join(...parts),
  home: () => os.homedir(),
  codexHome: () => process.env['CODEX_HOME'],
}
