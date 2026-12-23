/** Where the agents draw their prompt box. Apart from core/composer, because the HELP rule (core/status) asks it too. */

const ANSI = /\u001b\[[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g
const RULE = /^[─━]{8,}$/

/**
 * THE BOX AS BOTH AGENTS DRAW IT NOW: a rule across the pane, the caret at its
 * very edge, the text, and a rule again. Claude Code writes a session's name
 * (/rename) into the upper one, `──── fern work ─`, and a long name leaves
 * nothing of the rule but its end. The text is set in by two
 * columns, so a rule of its own (harNES's messages have one) or a caret in it is
 * never taken for the box's. Null when the live one is not in sight whole.
 */
export function framedBox(screen: string): { lines: string[]; at: number; end: number; held: string[] } | null {
  const lines = screen.replace(ANSI, '').split('\n').map((l) => l.replace(/\s+$/, ''))
  for (let at = lines.length - 1; at >= 1; at--) {
    if (!/^[❯›](?:\s|$)/.test(lines[at]!) || !isBoxTop(lines[at - 1]!)) continue
    const end = lines.findIndex((l, i) => i > at && RULE.test(l))
    // Under the live box is a line or two of hints, and nothing of the conversation.
    if (end < 0 || lines.slice(end + 1).filter((l) => l.trim()).length > UNDER_BOX) return null
    return { lines, at, end, held: [lines[at]!.slice(1), ...lines.slice(at + 1, end)] }
  }
  return null
}
const UNDER_BOX = 8
/** The rule over the box, with a session's name in it or without. */
export const isBoxTop = (line: string): boolean => RULE.test(line) || /^[─━]* \S.* [─━]+$/.test(line)
