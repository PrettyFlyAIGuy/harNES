import { execFile } from 'node:child_process'
import type { CheckResult } from '@core/check'

/**
 * The acceptance check, run the way the user would run it: in their shell, in
 * the party's folder, with a ceiling so a hung test cannot hang the relay.
 */
export function runCheckCommand(cwd: string, command: string, now: () => number = Date.now): Promise<CheckResult> {
  return new Promise((resolve) => {
    const shell = process.env['SHELL'] || '/bin/zsh'
    try {
      execFile(shell, ['-lc', command], { cwd, timeout: 180_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
        const code = err && typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : err ? null : 0
        const output = `${stdout ?? ''}${stderr ? `\n${stderr}` : ''}`.trim().slice(-2_000)
        resolve({ ok: !err, code, at: now(), output })
      })
    } catch (e) {
      resolve({ ok: false, code: null, at: now(), output: String(e) })
    }
  })
}
