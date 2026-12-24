/**
 * A test's temp folder, away. A watcher the test let go of may still be writing its last file, and `rmSync` does not help
 * there even with retries: it holds up the process, so the writing never ends. This one waits in between.
 */
import fs from 'node:fs'

export async function clearDir(dir: string): Promise<void> {
  for (let tries = 0; ; tries++) {
    try {
      return fs.rmSync(dir, { recursive: true, force: true })
    } catch (err) {
      if (tries >= 50) throw err
      await new Promise((r) => setTimeout(r, 20))
    }
  }
}
