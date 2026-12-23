/**
 * Every Summons class the components use has a rule in the stylesheet.
 *
 * The Party Link -> Summons rename moved the stylesheet from `pl-*` to `sm-*`
 * and left six `pl-*` names behind in Summon.tsx. Nothing failed: an unstyled
 * span still renders. The IMPL/REV role tag simply fell back to the browser's
 * serif, full size and borderless, and crowded the rail card's class and
 * account down to "BA… @T…"; SEND, STOP and START lost their colours. A class
 * with no rule is invisible to the type checker and to every other test, so
 * this one reads both files.
 */

import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(__dirname, '../../../..')
const read = (p: string) => fs.readFileSync(path.join(root, p), 'utf8')

/** The feature's own class prefixes. Anything else belongs to the rest of the app. */
const OWN = /\b(?:sm|pl|pq|rite|summon)[a-z0-9]*(?:-[a-z0-9]+)*\b/g

/** Every class name written into a className string, including those picked inside ${...}. */
function classNames(tsx: string): string[] {
  const out = new Set<string>()
  for (const m of tsx.matchAll(/className=(?:"([^"]*)"|\{`([^`]*)`\})/g)) {
    const raw = m[1] ?? m[2] ?? ''
    // The static text, plus every quoted literal inside a ${...}: a class
    // chosen by a ternary is still a class ('pl-same' hid there).
    const literals = [...raw.matchAll(/\$\{[^}]*\}/g)].flatMap((e) => [...e[0].matchAll(/'([^']*)'/g)].map((q) => q[1]!))
    const text = [raw.replace(/\$\{[^}]*\}/g, ' '), ...literals].join(' ')
    for (const c of text.split(/\s+/)) if (c && c.match(OWN)?.[0] === c) out.add(c)
  }
  return [...out]
}

describe('Summons styles', () => {
  const css = read('src/features/summons/styles.css')
  for (const file of ['src/features/summons/ui/Summon.tsx', 'src/features/summons/ui/SummonRite.tsx', 'src/features/summons/ui/SummonComplete.tsx']) {
    it(`${path.basename(file)} uses no class the stylesheet has no rule for`, () => {
      const missing = classNames(read(file)).filter((c) => !new RegExp(`\\.${c.replace(/-/g, '\\-')}(?![a-z0-9-])`).test(css))
      expect(missing).toEqual([])
    })
  }

  it('the sigil class a duo wears is one the stylesheet colours', () => {
    // Built by a function, not written as a className, so the scan above cannot
    // see it - and it drifted the same way: the stylesheet became `.sg-A` while
    // sigilClass still returned `lk-A`, and every duo lost its colour. The IMPL
    // tag, filled with that colour and lettered in the ground's, vanished.
    const m = /function sigilClass[^{]*\{\s*return `([a-z-]*)\$\{label\}`/.exec(read('src/features/summons/ui/Summon.tsx'))
    expect(m).not.toBeNull()
    for (const label of 'ABCDEFGH') expect(css).toMatch(new RegExp(`\\.${m![1]}${label}\\s*\\{[^}]*--lc`))
  })
})
