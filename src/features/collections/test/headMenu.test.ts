/**
 * GROUPS ▾ IN THE PARTY HEAD: the host's framed menu button (.rail-menu, see
 * docs/DESIGN-SYSTEM.md §8.2), owned by this feature, so it is there only
 * while collections is. Drawn to markup; no window.
 */
import { createElement } from 'react'
import { readFileSync } from 'node:fs'
import { GroupsMenu } from '../ui/GroupsMenu'
import { partyHead } from '../../../../test/helpers/partyHead'

const menu = () => createElement(GroupsMenu, {
  groupCount: 1, selected: 0, plan: { groups: [], stayLoose: 0 }, onCreate: () => {}, onGroupByFolder: () => {},
  onSetAllCollapsed: () => {}, onDisbandAll: () => {},
} as never)

describe('GROUPS ▾ in the party head', () => {
  beforeAll(() => vi.stubGlobal('document', { hidden: false }))
  afterAll(() => vi.unstubAllGlobals())
  it('a framed menu button before HIDE, with ▾ after its word, and no ▤ in the head', () => {
    const head = partyHead(menu())
    expect(head).toMatch(/<span class="rail-head-extra"><span class="cg-hwrap"><button type="button" class="rail-menu silk cg-hbtn" aria-haspopup="menu" aria-expanded="false"[^>]*>GROUPS ▾<\/button><\/span><\/span><button type="button" class="rail-mode silk rail-hide"/)
    expect(head).not.toContain('▤')
  })
  it('without this feature\'s control the head has no menu button', () => {
    expect(partyHead()).not.toContain('rail-menu')
  })
  it('keeps no copy of the head control styles of its own', () => {
    expect(readFileSync('src/features/collections/styles.css', 'utf8')).not.toMatch(/\.cg-hbtn\s*[.{:]/)
  })
})
