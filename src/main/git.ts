/** Read a folder's branch from the files, with no process: this runs on a timer. */

import fsp from 'node:fs/promises'
import path from 'node:path'
import { branchFromHead, gitDirFromFile } from '@core/branch'

export async function readBranch(cwd: string): Promise<string | null> {
  let dir = cwd
  for (let i = 0; i < 32; i++) {
    const dotGit = path.join(dir, '.git')
    const st = await fsp.stat(dotGit).catch(() => null)
    if (st) {
      try {
        const gitDir = st.isDirectory()
          ? dotGit
          : gitDirFromFile(await fsp.readFile(dotGit, 'utf8'))
        if (!gitDir) return null
        return branchFromHead(await fsp.readFile(path.resolve(dir, gitDir, 'HEAD'), 'utf8'))
      } catch {
        return null
      }
    }
    const up = path.dirname(dir)
    if (up === dir) return null
    dir = up
  }
  return null
}
