/**
 * Posting a message into a running agent: the two doors an adapter can name.
 * See agents/types Inbox. A failed delivery answers false; it never throws.
 */

import net from 'node:net'
import { execFile } from 'node:child_process'

/** Write the lines to a Unix socket and close. True when the peer took them. */
export function sendSocket(path: string, lines: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const finish = (ok: boolean) => {
      if (done) return
      done = true
      resolve(ok)
    }
    let sock: net.Socket
    try {
      sock = net.createConnection(path)
    } catch {
      return finish(false)
    }
    sock.setTimeout(3_000)
    sock.on('connect', () => {
      sock.end(`${lines.join('\n')}\n`, () => finish(true))
    })
    sock.on('error', () => finish(false))
    sock.on('timeout', () => {
      sock.destroy()
      finish(false)
    })
  })
}

/** Run a command and call exit 0 delivered. */
export function sendExec(command: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(command, args, { timeout: 20_000, maxBuffer: 1024 * 1024 }, (err) => resolve(!err))
    } catch {
      resolve(false)
    }
  })
}
