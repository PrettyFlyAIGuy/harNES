/**
 * Which links harNES hands to the browser.
 *
 * ONE RULE FOR EVERY ROUTE. A link reaches main three ways: a plain URL the
 * terminal's link finder underlines, an embedded hyperlink a program printed
 * (OSC 8, which Claude Code uses for the links it writes), and anything that
 * asks the window itself to open or navigate. The text came out of whatever
 * program was running in a pane, so only `http:` and `https:` go out, and a
 * `file:` or custom-scheme URL - a way to run things - never does.
 *
 * A web page is never opened INSIDE harNES. An app window has none of the
 * browser's sign-ins, so a Google Doc came up asking to sign in, in a window
 * that was neither the browser nor the board.
 */
export function externalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  return parsed.href
}
