/**
 * WHERE AN AGENT FILES A FOLDER'S SESSIONS. Both agents record the folder by
 * its real path, so one opened through a symlink is written under where the
 * link leads; and Claude Code spells it in composed Unicode (NFC), while macOS
 * hands back decomposed names ("café" as six letters). Checked against Claude
 * Code 2.1.354.
 *
 * Only looking a session up resolves the path. The pane keeps the folder as it
 * was opened, so saved boards and per-project choices keep their keys.
 */

import fs from 'node:fs'
import path from 'node:path'
import { projectSlug } from '@core/transcript'

/** The folder's real path in composed Unicode; the path as given when it is not there to ask. */
export function realFolder(cwd: string): string {
  try {
    return fs.realpathSync.native(cwd).normalize('NFC')
  } catch {
    return cwd
  }
}

/** The names Claude Code may have filed this folder under, the likeliest first. */
export function folderSlugs(cwd: string): string[] {
  return [...new Set([projectSlug(realFolder(cwd)), projectSlug(cwd)])]
}

/** The name this session is under in `root`: the one holding its transcript, or where a new one will be. */
export function sessionSlug(root: string, cwd: string, sessionId: string, exists: (file: string) => boolean = fs.existsSync): string {
  const slugs = folderSlugs(cwd)
  return (slugs.length > 1 && slugs.find((s) => exists(path.join(root, s, `${sessionId}.jsonl`)))) || slugs[0]!
}
