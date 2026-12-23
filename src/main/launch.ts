import { execFile } from 'node:child_process'

/**
 * Run an adapter's pre-launch step, never failing the launch over it.
 *
 * `env` carries the login shell's PATH. An app opened from the Dock inherits
 * launchd's PATH, which has no Homebrew on it, so `codex` was ENOENT here on
 * every summon from the installed app - while the console itself, spawned
 * with the shell's PATH, started fine and hid that this step never ran.
 */
export function runPrelaunch(
  spec: { command: string; args: string[] },
  log: { warn(msg: string, ctx?: Record<string, unknown>): void },
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolve) => {
    try {
      execFile(spec.command, spec.args, { timeout: 15_000, env }, (err) => {
        if (err) log.warn('prelaunch-failed', { command: spec.command, err: String(err) })
        resolve()
      })
    } catch (err) {
      log.warn('prelaunch-failed', { command: spec.command, err: String(err) })
      resolve()
    }
  })
}
