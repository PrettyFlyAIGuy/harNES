/**
 * ONE ENTRY OF A PERSON'S JSON FILE, changed without touching the rest of it:
 * not the order, the spacing, a comment, or a key nobody here knows. The text is
 * edited, never written out again from what was read.
 */

export type JsonObject = Record<string, unknown>

/** The text with every comment turned into spaces, so each place in it stays where it was. */
function blankComments(text: string): string {
  let out = ''
  for (let i = 0; i < text.length; ) {
    const c = text[i]!
    if (c === '"') {
      const end = stringEnd(text, i)
      out += text.slice(i, end)
      i = end
    } else if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const line = text[i + 1] === '/'
      const at = text.indexOf(line ? '\n' : '*/', i + 2)
      // An unclosed block comment stays, and is refused as the mistake it is.
      if (!line && at < 0) return out + text.slice(i)
      const end = at < 0 ? text.length : line ? at : at + 2
      out += text.slice(i, end).replace(/[^\r\n]/g, ' ')
      i = end
    } else {
      out += c === '\uFEFF' && i === 0 ? ' ' : c
      i++
    }
  }
  return out
}

/** Just past the string that starts here. */
function stringEnd(text: string, at: number): number {
  let i = at + 1
  while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1
  return Math.min(i + 1, text.length)
}

/** The object in this text, comments allowed; null for anything else. */
export function readJsonObject(text: string): JsonObject | null {
  try {
    const v: unknown = JSON.parse(blankComments(text))
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as JsonObject) : null
  } catch {
    return null
  }
}

interface Member { key: string; at: number; from: number; to: number }

/** The entries of the outermost object, in a text already known to be one. */
function members(body: string): { open: number; list: Member[] } {
  const skip = (i: number): number => { while (/\s/.test(body[i] ?? '')) i++; return i }
  const open = skip(0)
  const list: Member[] = []
  for (let i = skip(open + 1); body[i] === '"'; ) {
    const at = i
    const keyEnd = stringEnd(body, i)
    const from = skip(skip(keyEnd) + 1)
    let to = from
    for (let depth = 0; to < body.length; ) {
      const c = body[to]!
      if (c === '"') to = stringEnd(body, to)
      else if (depth === 0 && /[,}\]\s]/.test(c)) break
      else {
        if (c === '{' || c === '[') depth++
        if (c === '}' || c === ']') depth--
        to++
      }
      if (depth === 0 && /["}\]]/.test(c)) break
    }
    list.push({ key: JSON.parse(body.slice(at, keyEnd)) as string, at, from, to })
    i = skip(to)
    if (body[i] === ',') i = skip(i + 1)
  }
  return { open, list }
}

/**
 * This text with `key` set to `value`, and nothing else changed. Null when that
 * cannot be done for certain: the result is read back and compared.
 */
export function setJsonEntry(text: string, key: string, value: unknown): string | null {
  const was = readJsonObject(text)
  if (!was) return null
  const body = blankComments(text)
  const { open, list } = members(body)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  /** What stands before this entry on its line, if that is only space: it is on a line of its own. */
  const indentAt = (at: number): string | null => /(?:^|\n)([ \t]*)$/.exec(body.slice(0, at))?.[1] ?? null
  const written = (indent: string | null): string =>
    indent === null ? JSON.stringify(value) : JSON.stringify(value, null, indent || 2).split('\n').join(eol + indent)

  // Written twice, the last one is what counts, for JSON.parse and so for us.
  const mine = list.filter((m) => m.key === key).at(-1)
  const last = list.at(-1)
  let out: string
  if (mine) out = text.slice(0, mine.from) + written(indentAt(mine.at)) + text.slice(mine.to)
  else if (last) {
    const indent = indentAt(last.at)
    out = `${text.slice(0, last.to)},${indent === null ? ' ' : eol + indent}${JSON.stringify(key)}: ${written(indent)}${text.slice(last.to)}`
  } else out = `${text.slice(0, open + 1)}${eol}  ${JSON.stringify(key)}: ${written('  ')}${eol}${text.slice(open + 1).replace(/^\s+(?=\})/, '')}`

  const now = readJsonObject(out)
  return now && JSON.stringify(now) === JSON.stringify({ ...was, [key]: value }) ? out : null
}
