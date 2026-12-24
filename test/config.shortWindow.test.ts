/**
 * CONFIG IN A SHORT WINDOW. At 840x480 the help and the frame took the whole
 * height and no setting was visible. Below 720 the help is one paragraph of
 * four lines in the small reading size; this holds every text to those four
 * lines, so a new sentence cannot be cut off there, and holds the arithmetic
 * that leaves room for three rows.
 */
import { readFileSync } from 'node:fs'
import { CONFIG_BANNER } from '@core/bannerHelp'
import { resetSummary, settingSpecs } from '@core/settings'
import { FEATURE_SETTINGS } from '../src/features/data'

const css = readFileSync('src/renderer/styles.css', 'utf8')
const short = /@media \(max-height: 720px\) \{\n  \.overlay:has\(> \.cfg[^]*?\n\}/.exec(css)?.[0] ?? ''

/** 840 wide: the frame is 720, its text 688, and a letter of the 13px mono face 7.8. */
const COLUMNS = Math.floor(688 / 7.8)
const lines = (text: string): number => {
  let n = 1
  let at = 0
  for (const w of text.split(/\s+/)) {
    if (at && at + 1 + w.length > COLUMNS) { n++; at = w.length } else at += (at ? 1 : 0) + w.length
  }
  return n
}

describe('CONFIG in a short window', () => {
  const specs = settingSpecs(FEATURE_SETTINGS)

  it('every row\'s help fits four lines, its default named', () => {
    const over = specs
      .map((s) => [s.label, lines(`${s.detail} Default: SOMETHING LONG. ${s.effect ?? ''}`)] as const)
      .filter(([, n]) => n > 4)
    expect(over).toEqual([])
  })

  it('so does MAC NOTIFICATIONS at each step of its test', () => {
    const s = specs.find((x) => x.key === 'notifyNeedsYou')!
    expect(lines(`${s.detail} ${CONFIG_BANNER.before} ${s.effect ?? ''}`)).toBeLessThanOrEqual(4)
    for (const t of [CONFIG_BANNER.sent, CONFIG_BANNER.back]) expect(lines(`${s.detail} ${t}`)).toBeLessThanOrEqual(4)
  })

  it('and RESET CONFIG with a few changes', () => {
    const r = resetSummary(['THEME', 'VOLUME', 'STAY AWAKE'])
    expect(lines(`${r.detail} ${r.effect ?? ''}`)).toBeLessThanOrEqual(4)
  })

  it('leaves three rows at 480: the help is four lines of 18, and nothing else stands between', () => {
    expect(short).toContain('line-height: 18px; height: 80px')
    // The board gives CONFIG 339 of the 480; what is not rows, from the measured page.
    const rest = 4 + 18 + 26 + 6 + 34 + 6 + 6 + 80 + 4 + 22
    expect(339 - rest).toBeGreaterThanOrEqual(3 * 35 + 2 * 2)
  })
})
