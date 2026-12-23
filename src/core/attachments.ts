/**
 * Dropping or pasting a file into a pane.
 *
 * Terminal.app's behaviour, replicated: a dropped file becomes its path at the
 * cursor, shell-escaped, followed by a space. Claude Code and Codex read paths
 * out of the prompt, and both attach an image when the path is one, so the
 * agent gets the file the same way it would in any other terminal.
 */

/**
 * Shell-escape one path with backslashes, as Terminal.app does. Letters of any
 * script are left as they are: a backslash went into the middle of an emoji and
 * the name that arrived was no file's.
 */
export function escapePath(p: string): string {
  return p.replace(/([^A-Za-z0-9_\-./~+:@%=\u0080-\u{10ffff}])/gu, '\\$1')
}

/** What is typed into the pane for a set of dropped paths. */
export function pathsToInput(paths: readonly string[]): string {
  const clean = paths.filter((p) => typeof p === 'string' && p.length > 0)
  if (clean.length === 0) return ''
  return clean.map(escapePath).join(' ') + ' '
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp',
  'image/tiff': 'tiff',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
}

/** File name for pasted data that has no path of its own. */
export function attachmentName(mime: string, at: Date, seq: number): string {
  const ext = EXT_BY_MIME[mime] ?? 'bin'
  const p = (n: number) => String(n).padStart(2, '0')
  const stamp = `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}`
  return `paste-${stamp}${seq > 0 ? `-${seq}` : ''}.${ext}`
}

/** Extensions an image can arrive under when the drop carries no mime type. */
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif', 'avif'])

/**
 * Whether this attachment is a picture, by mime type or by name.
 *
 * SVG is deliberately out: it is a document, and an agent that can read the
 * markup should be given that, not a bitmap of it.
 */
export function isImageAttachment(mime: string | null | undefined, name: string): boolean {
  const type = (mime ?? '').toLowerCase()
  if (type === 'image/svg+xml') return false
  if (type.startsWith('image/')) return true
  const dot = name.lastIndexOf('.')
  return dot >= 0 && IMAGE_EXTS.has(name.slice(dot + 1).toLowerCase())
}
