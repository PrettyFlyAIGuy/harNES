/**
 * YOUR NAME FOR A PANE. The card cuts it to its row and the character sheet
 * shows all of it, four lines at most (LABEL_MAX). A longer one ends at a whole
 * word with an ellipsis: it used to stop dead at 60 letters, in mid-word.
 */
export const LABEL_MAX = 120

export function cleanPaneLabel(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim() : ''
  if (s.length <= LABEL_MAX) return s || null
  const cut = s.slice(0, LABEL_MAX)
  const at = cut.lastIndexOf(' ')
  // One endless word has nowhere better to stop.
  return `${(at > 0 ? cut.slice(0, at) : cut.slice(0, -1)).replace(/[\s,;:.-]+$/, '')}…`
}
