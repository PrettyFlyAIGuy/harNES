/** KEYBOARD SHORTCUTS and the handlers agree (core/boardKeys): every printed key is pressed. */
import { SHORTCUTS, boardKey, type BoardAction, type BoardKeyEvent } from '@core/boardKeys'
import { NEXT_KEY } from '@core/partyList'

const NAMED: Record<string, string> = { '↑': 'ArrowUp', '↓': 'ArrowDown', TAB: 'Tab', '−': '-' }
/** The key events a printed chord stands for. */
function press(chord: string): BoardKeyEvent[] {
  const [, mods, rest] = /^([⇧⌥⌃⌘]*)(.+)$/.exec(chord)!
  const range = /^(\d)-(\d)$/.exec(rest!)
  const keys = range ? Array.from({ length: Number(range[2]) - Number(range[1]) + 1 }, (_, i) => String(Number(range[1]) + i)) : [NAMED[rest!] ?? rest!]
  return keys.map((key) => ({
    key: key.length === 1 ? (mods!.includes('⇧') ? key.toUpperCase() : key.toLowerCase()) : key,
    metaKey: mods!.includes('⌘'), ctrlKey: mods!.includes('⌃'), altKey: mods!.includes('⌥'), shiftKey: mods!.includes('⇧'),
  }))
}

describe('KEYBOARD SHORTCUTS', () => {
  it('every key it prints does what its line says', () => {
    for (const s of SHORTCUTS) {
      const got = new Set(s.keys.split(' ').flatMap(press).map((e) => boardKey(e)?.action))
      expect([...got].sort(), s.keys).toEqual([...s.does].sort())
    }
  })
  it('no chord is missing from it, and none is listed twice', () => {
    // Every key there is, with every modifier: whatever does something is on the list.
    const listed = SHORTCUTS.flatMap((s) => s.does)
    expect(new Set(listed).size).toBe(listed.length)
    const found = new Set<BoardAction>()
    const keys = [...'abcdefghijklmnopqrstuvwxyz0123456789[]\\,.-=+/;\''].concat('ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab', 'Enter')
    for (const key of keys) for (const metaKey of [false, true]) for (const ctrlKey of [false, true]) for (const altKey of [false, true]) for (const shiftKey of [false, true]) {
      const a = boardKey({ key, metaKey, ctrlKey, altKey, shiftKey })
      // A MAC APP: ⌘ only, and ⌃TAB. Every other ⌃ key is the terminal's.
      if (a) { found.add(a.action); expect(key === 'Tab' ? ctrlKey : metaKey && !ctrlKey, `${key} ⌘${metaKey} ⌃${ctrlKey}`).toBe(true) }
    }
    expect([...found].sort()).toEqual([...listed].sort())
  })
  it('has ⌘W and ⇧⌃TAB, one line for switching, real keys, and NEXT\'s own key', () => {
    const all = SHORTCUTS.map((s) => s.keys).join(' ')
    expect(all).toContain('⌘W')
    expect(all).toContain('⇧⌃TAB')
    expect(all).not.toContain('±')
    expect(SHORTCUTS.filter((s) => /SWITCH/.test(s.label))).toHaveLength(1)
    expect(SHORTCUTS.find((s) => s.label === 'NEXT')!.keys).toBe(`⌘${NEXT_KEY}`)
  })
  it('⌘1 to ⌘6 cast slots 1 to 6', () => {
    expect(press('⌘1-6').map((e) => boardKey(e)?.slot)).toEqual([0, 1, 2, 3, 4, 5])
  })
})
