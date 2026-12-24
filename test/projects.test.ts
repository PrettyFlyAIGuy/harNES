import { describe, it, expect } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Cartridge, LevelSelect } from '../src/renderer/components/LevelSelect'
import { readFileSync } from 'node:fs'
import {
  LoadChoices,
  projectName,
  parentDir,
  pinnedFirst,
  togglePinned,
  parentCounts,
  onShelf,
  sortProjects,
  filterProjects,
  groupByParent,
  labelColor,
  nextSort,
  PROJECT_SORTS,
  SORT_LABELS,
  type ProjectLike,
  captionLines,
  MIN_LIT,
  labelArt,
  placeOf,
  placeTags,
  hideProjects,
  unhideProject,
  visibleProjects,
  pruneMarks,
  cursorIndex,
  clickAction,
  keepFolder,
  shelfKey,
  markRange,
  toggleMark,
  restoreProjects,
  setFavorites,
  shelfProjects,
  BROWSE_KEY,
} from '@core/projects'

const p = (path: string, sessionCount = 1, lastUsedMs = 0): ProjectLike => ({
  path,
  sessionCount,
  lastUsedMs,
})

describe('projectName', () => {
  it('takes the directory leaf', () => {
    expect(projectName('/Users/me/projects-fern/fern-design')).toBe('fern-design')
    expect(projectName('/Users/me/projects-fern/fern-design/')).toBe('fern-design')
  })

  it('degrades safely', () => {
    expect(projectName('')).toBe('unknown')
    expect(projectName(null as unknown as string)).toBe('unknown')
  })
})

describe('parentDir - which drawer a cartridge belongs in', () => {
  it('groups by the parent directory, ~-shortened', () => {
    expect(parentDir('/Users/me/projects-fern/fern-design')).toBe('~/projects-fern')
    expect(parentDir('/Users/me/projects-a/harNES')).toBe('~/projects-a')
  })

  it('keeps nested roots distinct', () => {
    expect(parentDir('/Users/me/projects-a/kitebox/services/api')).toBe('~/projects-a/kitebox/services')
  })

  it('handles a project sitting directly in home', () => {
    expect(parentDir('/Users/me/thing')).toBe('~')
  })

  it('leaves non-home paths alone', () => {
    expect(parentDir('/opt/work/thing')).toBe('/opt/work')
  })

  it('degrades safely', () => {
    expect(parentDir('')).toBe('elsewhere')
    expect(parentDir('/top')).toBe('/')
  })
})

describe('sortProjects', () => {
  const list = [p('/a/charlie', 5, 100), p('/a/alpha', 1, 300), p('/a/bravo', 9, 200)]

  it('sorts by recency by default', () => {
    expect(sortProjects(list, 'recent').map((x) => projectName(x.path))).toEqual(['alpha', 'bravo', 'charlie'])
  })

  it('sorts alphabetically', () => {
    expect(sortProjects(list, 'name').map((x) => projectName(x.path))).toEqual(['alpha', 'bravo', 'charlie'])
  })

  it('sorts by how much a project is used', () => {
    expect(sortProjects(list, 'sessions').map((x) => projectName(x.path))).toEqual(['bravo', 'charlie', 'alpha'])
  })

  it('breaks a session-count tie by recency', () => {
    const tied = [p('/a/old', 3, 1), p('/a/new', 3, 999)]
    expect(sortProjects(tied, 'sessions').map((x) => projectName(x.path))).toEqual(['new', 'old'])
  })

  it('does not mutate its input', () => {
    const input = [p('/a/z', 1, 1), p('/a/a', 1, 2)]
    sortProjects(input, 'name')
    expect(projectName(input[0]!.path)).toBe('z')
  })

  it('handles an empty list', () => {
    expect(sortProjects([], 'recent')).toEqual([])
    expect(sortProjects(null as never, 'recent')).toEqual([])
  })
})

describe('filterProjects', () => {
  const list = [p('/Users/me/projects-fern/fern-design'), p('/Users/me/projects-a/harNES')]

  it('matches on the project name', () => {
    expect(filterProjects(list, 'harnes')).toHaveLength(1)
  })

  it('matches on the path, so you can filter by which root it lives in', () => {
    expect(filterProjects(list, 'projects-fern')).toHaveLength(1)
  })

  it('is case-insensitive', () => {
    expect(filterProjects(list, 'HARNES')).toHaveLength(1)
  })

  it('returns everything for an empty query', () => {
    expect(filterProjects(list, '')).toHaveLength(2)
    expect(filterProjects(list, '   ')).toHaveLength(2)
  })

  it('returns nothing when nothing matches', () => {
    expect(filterProjects(list, 'zzzz')).toHaveLength(0)
  })
})

describe('groupByParent - one drawer per project root', () => {
  const list = [
    p('/Users/me/projects-fern/fern-design'),
    p('/Users/me/projects-a/harNES'),
    p('/Users/me/projects-fern/fern-website'),
  ]

  it('puts each root in its own drawer', () => {
    const groups = groupByParent(list)
    expect(groups.map((g) => g.parent).sort()).toEqual(['~/projects-a', '~/projects-fern'])
  })

  it('keeps every project', () => {
    expect(groupByParent(list).reduce((n, g) => n + g.projects.length, 0)).toBe(3)
  })

  it('preserves the order the sort produced', () => {
    const sorted = sortProjects(list, 'name')
    const fern = groupByParent(sorted).find((g) => g.parent === '~/projects-fern')!
    expect(fern.projects.map((x) => projectName(x.path))).toEqual(['fern-design', 'fern-website'])
  })

  it('handles an empty list', () => {
    expect(groupByParent([])).toEqual([])
  })
})

describe('labelColor', () => {
  it('is stable for a path, so a cartridge keeps its label between launches', () => {
    expect(labelColor('/a/b')).toBe(labelColor('/a/b'))
  })

  it('varies across projects, so a drawer reads as different games', () => {
    const colors = new Set(
      ['/a/one', '/a/two', '/a/three', '/a/four', '/a/five', '/a/six'].map(labelColor),
    )
    expect(colors.size).toBeGreaterThan(1)
  })

  it('always returns a hex colour, even for junk', () => {
    expect(labelColor('')).toMatch(/^#[0-9a-f]{6}$/i)
    expect(labelColor(null as unknown as string)).toMatch(/^#[0-9a-f]{6}$/i)
  })
})

describe('nextSort', () => {
  it('cycles through every sort and comes back around', () => {
    let s = PROJECT_SORTS[0]!
    const seen = [s]
    for (let i = 0; i < PROJECT_SORTS.length - 1; i++) {
      s = nextSort(s)
      seen.push(s)
    }
    expect(new Set(seen).size).toBe(PROJECT_SORTS.length)
    expect(nextSort(s)).toBe(PROJECT_SORTS[0])
  })

  it('labels every sort', () => {
    for (const s of PROJECT_SORTS) expect(SORT_LABELS[s]).toBeTruthy()
  })
})

/**
 * The tray stopped being a set of shelves and became one wrapping shelf, which
 * moved the work these do from headings into controls: a filter instead of a
 * band, and a pin instead of a shelf you happened to keep at the top.
 */
describe('pinning cartridges to the front', () => {
  it('puts pinned cartridges first and leaves both blocks in order', () => {
    // A SEPARATE PASS, not a fourth sort: RECENT still means recent, inside
    // each block. Folding pinning into the sort would fight the one chosen.
    const list = [p('/a'), p('/b'), p('/c')]
    expect(pinnedFirst(list, ['/c']).map((x) => x.path)).toEqual(['/c', '/a', '/b'])
    expect(pinnedFirst(list, ['/c', '/a']).map((x) => x.path)).toEqual(['/a', '/c', '/b'])
  })

  it('is a no-op when nothing is pinned', () => {
    const list = [p('/a'), p('/b')]
    expect(pinnedFirst(list, []).map((x) => x.path)).toEqual(['/a', '/b'])
  })

  it('ignores a pin for a project that is no longer there', () => {
    // A pinned folder can be deleted; the pin outlives it and must not throw.
    expect(pinnedFirst([p('/a')], ['/gone']).map((x) => x.path)).toEqual(['/a'])
  })

  it('toggles, and never duplicates a pin', () => {
    expect(togglePinned([], '/a')).toEqual(['/a'])
    expect(togglePinned(['/a'], '/a')).toEqual([])
    expect(togglePinned(['/a'], '/b')).toEqual(['/a', '/b'])
    expect(togglePinned(['/a', '/a'], '/b')).toEqual(['/a', '/a', '/b'])
  })
})

describe('filtering the tray by folder', () => {
  it('counts what each shelf holds, biggest first', () => {
    // The filter row is SCANNED for the one you want, and the big shelves are
    // the ones meant most often.
    const list = [p('/Users/me/work/a'), p('/Users/me/work/b'), p('/Users/me/side/c')]
    expect(parentCounts(list)).toEqual([
      { parent: '~/work', count: 2 },
      { parent: '~/side', count: 1 },
    ])
  })

  it('breaks ties by name, so the row does not reshuffle as sessions land', () => {
    const list = [p('/Users/me/b/x'), p('/Users/me/a/y')]
    expect(parentCounts(list).map((s) => s.parent)).toEqual(['~/a', '~/b'])
  })

  it('narrows to one shelf, and keeps everything with no shelf chosen', () => {
    const list = [p('/Users/me/work/a'), p('/Users/me/side/c')]
    expect(onShelf(list, '~/work').map((x) => x.path)).toEqual(['/Users/me/work/a'])
    expect(onShelf(list, null)).toHaveLength(2)
    expect(onShelf(list, '~/nowhere')).toHaveLength(0)
  })
})

/**
 * Taking cartridges off the shelf.
 *
 * The drawer is every folder an agent has ever run in, which is not a list
 * anyone chose. These rules are what makes it one you can curate - and the
 * reason removal is safe is that it records a preference and touches nothing
 * on disk, so getting a folder back costs one gesture you already know.
 */
describe('hiding cartridges', () => {
  const p = (path: string) => ({ path, slug: path, lastUsedMs: 0, sessionCount: 0 })
  const shelf = [p('/w/one'), p('/w/two'), p('/w/three')]

  it('takes several off in one go, and says so once', () => {
    expect(hideProjects([], ['/w/one', '/w/two'])).toEqual(['/w/one', '/w/two'])
    // Removing something already removed must not add it a second time - the
    // list is a set, and a duplicate would survive one unhide and not the next.
    expect(hideProjects(['/w/one'], ['/w/one', '/w/two'])).toEqual(['/w/one', '/w/two'])
  })

  it('ignores blanks rather than hiding a project with no path', () => {
    expect(hideProjects([], ['', '/w/one'])).toEqual(['/w/one'])
    expect(hideProjects(['', '/w/one'], [])).toEqual(['/w/one'])
  })

  it('puts one back without disturbing the others', () => {
    expect(unhideProject(['/w/one', '/w/two'], '/w/one')).toEqual(['/w/two'])
    // Unhiding something that was never hidden is a no-op, not an error: it is
    // what LOAD FOLDER does every single time you pick a folder you can see.
    expect(unhideProject(['/w/two'], '/w/one')).toEqual(['/w/two'])
  })

  it('leaves the shelf alone when nothing is hidden', () => {
    expect(visibleProjects(shelf, [])).toBe(shelf)
  })

  it('drops exactly what was hidden, and keeps the order', () => {
    expect(visibleProjects(shelf, ['/w/two']).map((x) => x.path)).toEqual(['/w/one', '/w/three'])
    expect(visibleProjects(shelf, ['/w/one', '/w/three']).map((x) => x.path)).toEqual(['/w/two'])
    expect(visibleProjects(shelf, ['/w/one', '/w/two', '/w/three'])).toEqual([])
  })

  it('a hidden path that is not on the shelf changes nothing', () => {
    expect(visibleProjects(shelf, ['/w/gone']).map((x) => x.path)).toEqual(['/w/one', '/w/two', '/w/three'])
  })

  it('round-trips: hide then unhide is the shelf you started with', () => {
    const hidden = hideProjects([], ['/w/two'])
    expect(visibleProjects(shelf, unhideProject(hidden, '/w/two'))).toEqual(shelf)
  })
})

/**
 * Breaking a cartridge label across the two lines it has.
 *
 * Every case below is a real folder from a real shelf. The rule they share is
 * that a name may only break where the name itself breaks - the browser's own
 * wrapping produced "WINDOWGARDE / NS" and "BLUEBELLWOO / D", which read as a
 * rendering fault rather than as names.
 */
describe('captionLines', () => {
  it('leaves a name that fits alone', () => {
    expect(captionLines('HARNES')).toEqual(['HARNES'])
    expect(captionLines('API')).toEqual(['API'])
    // Exactly the width is still one line - the ellipsis is for overflow only.
    expect(captionLines('BLUEBELLWOOD')).toEqual(['BLUEBELLWOOD'])
  })

  it('breaks at the separators the name already has, keeping them on the line', () => {
    // The dash stays put, so the line ends by explaining why it ended.
    expect(captionLines('FERN-SNOWGLOBE')).toEqual(['FERN-', 'SNOWGLOBE'])
    expect(captionLines('BLOG.FERN.EXAMPLE')).toEqual(['BLOG.FERN.', 'EXAMPLE'])
    expect(captionLines('FERNSONG-PAPER-KITES')).toEqual(['FERNSONG-', 'PAPER-KITES'])
    expect(captionLines('KETTLE-TEA-ROOM')).toEqual(['KETTLE-TEA-', 'ROOM'])
  })

  it('truncates a long word rather than splitting it', () => {
    // The orphaned "ER" and "D" this replaces are the whole reason it exists.
    expect(captionLines('WINDOWGARDENS')).toEqual(['WINDOWGARDE…'])
    expect(captionLines('CLOCKWORKMENAGERIES')).toEqual(['CLOCKWORKME…'])
    expect(captionLines('MOONLITGREENHOUSE')).toEqual(['MOONLITGREE…'])
  })

  it('never returns more lines than the label has', () => {
    for (const name of ['a-b-c-d-e-f-g-h', 'FERN-BOOKSHELF-BACKEND', 'one.two.three.four.five']) {
      expect(captionLines(name).length).toBeLessThanOrEqual(2)
    }
  })

  it('never returns a line wider than the label', () => {
    const names = ['WINDOWGARDENS', 'BLOG.FERN.EXAMPLE', 'FERNSONG-PAPER-KITES', 'a'.repeat(80)]
    for (const name of names) {
      for (const line of captionLines(name)) expect(line.length).toBeLessThanOrEqual(12)
    }
  })

  it('says so when it dropped something', () => {
    // A name that did not fit must LOOK cut off; silently showing a prefix as
    // if it were the whole name is the one outcome worse than an ellipsis.
    expect(captionLines('FERN-BOOKSHELF-BACKEND').join('')).toContain('…')
    expect(captionLines('one.two.three.four.five').join('')).toContain('…')
    // ...and does not cry wolf on a name that fitted exactly.
    expect(captionLines('KETTLE-TEA-ROOM').join('')).not.toContain('…')
  })

  it('answers nothing for nothing', () => {
    expect(captionLines('')).toEqual([])
  })

  it('takes its width from the caller, so the shelf can change', () => {
    expect(captionLines('FERN-SNOWGLOBE', 20)).toEqual(['FERN-SNOWGLOBE'])
    expect(captionLines('FERN-SNOWGLOBE', 6, 1)).toEqual(['FERN-…'])
  })
})

// ---------------------------------------------------------------------------
// The cartridge shelf: Package E. Each E0 block is a defect in the screen as it
// was; the rules now live here so the component cannot drift from them.
// ---------------------------------------------------------------------------

describe('E0.1 a mark does not come back after filtering', () => {
  it('a cartridge that leaves view loses its mark', () => {
    const marked = new Set(['/a', '/b'])
    // Filtered so /b is out of view...
    const pruned = pruneMarks(marked, ['/a', '/c'])
    expect([...pruned]).toEqual(['/a'])
    // ...and back: nothing brings the mark back.
    expect([...pruneMarks(pruned, ['/a', '/b', '/c'])]).toEqual(['/a'])
  })
  it('answers the same set when nothing left view, so a render does not loop', () => {
    const marked = new Set(['/a'])
    expect(pruneMarks(marked, ['/a', '/b'])).toBe(marked)
  })
})

describe('E0.2 the cursor is a cartridge, not a position', () => {
  it('follows its cartridge when favoriting reorders the shelf', () => {
    // /c was fourth; favoriting it moves it to the front.
    expect(cursorIndex(['/c', BROWSE_KEY, '/a', '/b'], '/c', 3)).toBe(0)
  })
  it('stays near where it was when its cartridge is hidden', () => {
    expect(cursorIndex([BROWSE_KEY, '/a', '/c'], '/b', 2)).toBe(2)
    // Hiding the last one clamps to what is left.
    expect(cursorIndex([BROWSE_KEY, '/a'], '/b', 2)).toBe(1)
  })
  it('starts on the first cart', () => {
    expect(cursorIndex([BROWSE_KEY, '/a'], null, 0)).toBe(0)
    expect(cursorIndex([], null, 4)).toBe(-1)
  })
})

describe('E0.3 one click does not load', () => {
  it('the first click on the cart the shelf opened on only arms it', () => {
    // The cursor sits on it from the start, but nobody put it there.
    expect(clickAction({ kind: 'project', selecting: false, armed: false })).toBe('move')
  })
  it('a second click on the same cart loads', () => {
    expect(clickAction({ kind: 'project', selecting: false, armed: true })).toBe('load')
  })
  it('LOAD FOLDER follows the same rule', () => {
    expect(clickAction({ kind: 'browse', selecting: false, armed: false })).toBe('move')
    expect(clickAction({ kind: 'browse', selecting: false, armed: true })).toBe('load')
  })
})

describe('E0.4 the folder filter cannot trap you', () => {
  const shelves = [{ parent: '~/x', count: 3 }, { parent: '~/y', count: 1 }]
  it('keeps a folder that still has cartridges', () => {
    expect(keepFolder('~/x', shelves)).toBe('~/x')
  })
  it('clears a folder that emptied', () => {
    expect(keepFolder('~/z', shelves)).toBeNull()
  })
  it('clears it when the folder control would no longer be drawn', () => {
    expect(keepFolder('~/x', [{ parent: '~/x', count: 3 }])).toBeNull()
  })
  it('no filter stays no filter', () => {
    expect(keepFolder(null, shelves)).toBeNull()
  })
})

describe('E0.5 keys', () => {
  const k = (key: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) => ({
    key, metaKey: false, ctrlKey: false, altKey: false, ...mods,
  })
  it('Enter on a focused toolbar button is that button\'s, not a load', () => {
    expect(shelfKey(k('Enter'), 'control')).toBeNull()
    expect(shelfKey(k(' '), 'control')).toBeNull()
  })
  it('Enter on the shelf or in the filter loads', () => {
    expect(shelfKey(k('Enter'), 'shelf')).toBe('activate')
    expect(shelfKey(k('Enter'), 'input')).toBe('activate')
  })
  it('a single-letter shortcut does not fire with a modifier held', () => {
    expect(shelfKey(k('p', { metaKey: true }), 'shelf')).toBeNull()
    expect(shelfKey(k('s', { ctrlKey: true }), 'shelf')).toBeNull()
    expect(shelfKey(k('p', { altKey: true }), 'shelf')).toBeNull()
    expect(shelfKey(k(' ', { metaKey: true }), 'shelf')).toBeNull()
    expect(shelfKey(k('Delete', { metaKey: true }), 'shelf')).toBeNull()
    expect(shelfKey(k('p'), 'shelf')).toBe('favorite')
    expect(shelfKey(k('S'), 'shelf')).toBe('sort')
  })
  it('letters typed into the filter are the filter\'s', () => {
    expect(shelfKey(k('p'), 'input')).toBeNull()
    expect(shelfKey(k(' '), 'input')).toBeNull()
    expect(shelfKey(k('Backspace'), 'input')).toBeNull()
  })
  it('⌘A marks everything only when the shelf has the keyboard', () => {
    expect(shelfKey(k('a', { metaKey: true }), 'shelf')).toBe('mark-all')
    expect(shelfKey(k('a', { metaKey: true }), 'input')).toBeNull()
    expect(shelfKey(k('a'), 'shelf')).toBeNull()
  })
  it('the terminal chord works from anywhere', () => {
    expect(shelfKey(k('t', { metaKey: true }), 'input')).toBe('terminal')
  })
  it('arrows flip, Escape backs out', () => {
    expect(shelfKey(k('ArrowRight'), 'shelf')).toBe('next')
    // In the search box they are the caret's; only ↓ leaves it, for the shelf.
    for (const a of ['ArrowLeft', 'ArrowRight', 'ArrowUp']) expect(shelfKey(k(a), 'input'), a).toBeNull()
    expect(shelfKey(k('ArrowDown'), 'input')).toBe('enter')
    // With nothing typed there is no caret to move: they move the cartridges, and the letters are still the box's.
    expect(['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].map((a) => shelfKey(k(a), 'empty'))).toEqual(['next', 'next', 'prev', 'prev'])
    for (const a of ['s', 'p', ' ', 'Backspace']) expect(shelfKey(k(a), 'empty'), a).toBeNull()
    expect(shelfKey(k('a', { metaKey: true }), 'empty')).toBeNull()
    expect(shelfKey(k('Enter'), 'empty')).toBe('activate')
    expect(shelfKey(k('ArrowUp'), 'shelf')).toBe('prev')
    expect(shelfKey(k('Escape'), 'control')).toBe('escape')
  })
})

describe('E3 selection mode', () => {
  it('a plain click toggles a mark, anywhere on the cart', () => {
    expect(clickAction({ kind: 'project', selecting: true, armed: true })).toBe('toggle')
    expect(clickAction({ kind: 'project', selecting: true, armed: false })).toBe('toggle')
  })
  it('nothing loads in selection mode, not even with zero marks', () => {
    for (const armed of [true, false]) {
      for (const shift of [true, false]) {
        expect(clickAction({ kind: 'project', selecting: true, armed, shift })).not.toBe('load')
        expect(clickAction({ kind: 'browse', selecting: true, armed, shift })).toBe('none')
      }
    }
  })
  it('⌘-click starts it with a mark', () => {
    expect(clickAction({ kind: 'project', selecting: false, armed: true, meta: true })).toBe('toggle')
  })
  it('shift-click marks a run', () => {
    expect(clickAction({ kind: 'project', selecting: true, armed: false, shift: true })).toBe('range')
  })

  it('a run goes from the last cart marked to the one clicked, either way', () => {
    const order = ['/f1', '/f2', '/a', '/b', '/c']
    expect([...markRange(order, '/f2', '/b', new Set(['/f2']))].sort()).toEqual(['/a', '/b', '/f2'])
    expect([...markRange(order, '/c', '/a', new Set())].sort()).toEqual(['/a', '/b', '/c'])
  })
  it('a run crosses the favorites band', () => {
    const order = ['/f1', '/f2', '/a', '/b']
    expect([...markRange(order, '/f1', '/a', new Set())].sort()).toEqual(['/a', '/f1', '/f2'])
  })
  it('with no anchor in view, a run is the one cart clicked', () => {
    expect([...markRange(['/a', '/b'], '/gone', '/b', new Set())]).toEqual(['/b'])
    expect([...markRange(['/a', '/b'], null, '/a', new Set(['/b']))].sort()).toEqual(['/a', '/b'])
  })
  it('LOAD FOLDER is never part of a run', () => {
    expect([...markRange(['/a', BROWSE_KEY, '/b'], '/a', '/b', new Set())].sort()).toEqual(['/a', '/b'])
  })
  it('toggling marks and unmarks one path', () => {
    expect([...toggleMark(new Set(['/a']), '/b')].sort()).toEqual(['/a', '/b'])
    expect([...toggleMark(new Set(['/a']), '/a')]).toEqual([])
  })
})

describe('E5 the corner controls are real buttons, beside the cartridge', () => {
  it('box and star are separately focusable buttons with their state, not spans inside the cart', () => {
    const html = renderToStaticMarkup(
      createElement(Cartridge, {
        name: 'X', path: '/a/x', cursor: false, onClick: () => {},
        pinned: true, onPin: () => {}, checked: false, onCheck: () => {},
      }),
    )
    expect(html).toMatch(/<button[^>]*role="checkbox"[^>]*aria-checked="false"[^>]*class="cart-check/)
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*class="cart-pin on/)
    expect(html).not.toMatch(/role="button"/)
    // Siblings of the cart's own button: the cart closes before the box opens.
    expect(html.indexOf('</button>')).toBeLessThan(html.indexOf('cart-check'))
  })
})

describe('E4 the screen says HIDE, and lists what is hidden', () => {
  const props = {
    projects: [{ slug: 's', path: '/w/a', sessionCount: 1, lastUsedMs: 1, agentId: 'claude', model: 'auto', worktree: false, git: false, remembered: false }],
    accounts: [], onPick: () => {}, onCreateAccount: async () => [], onTerminal: () => {}, onBrowse: () => {},
    pinned: [], onFavorite: () => {}, onHide: () => {}, onRestore: () => {}, onChoose: () => {}, onClose: () => {},
  }
  it('HIDE, not REMOVE, and the new line about where cartridges come from', () => {
    // Favorited, so the cursor starts on it rather than on LOAD FOLDER.
    const html = renderToStaticMarkup(createElement(LevelSelect, { ...props, hidden: [], pinned: ['/w/a'] }))
    expect(html).toContain('HIDE FROM SHELF')
    expect(html).not.toContain('REMOVE')
    expect(html).toContain('SELECT SEVERAL')
    // The head line says where that one is; on LOAD FOLDER, where all of them come from.
    expect(html).toMatch(/drawer-where"><span class="path-way">\/w<\/span><span class="path-name">\/a</)
    expect(renderToStaticMarkup(createElement(LevelSelect, { ...props, hidden: [] }))).toContain('every folder you have loaded here, or your agent has worked in')
  })
  it('one key in the title, and the rest on their controls', () => {
    const html = renderToStaticMarkup(createElement(LevelSelect, { ...props, hidden: [] }))
    expect(html).toContain('ESC</b> BACK')
    for (const gone of ['FLIP', 'ENTER</b> LOAD', 'DELETE</b> HIDE', 'S</b> SORT']) expect(html).not.toContain(gone)
    expect(html).toContain('ARROWS</b> MOVE')
    expect(html).toContain('placeholder="find a project…"')
    // ACCOUNT moved down into the bar as LOGIN.
    expect(html).not.toContain('ACCOUNT')
  })
  it('HIDDEN appears only when something is hidden', () => {
    expect(renderToStaticMarkup(createElement(LevelSelect, { ...props, hidden: [] }))).not.toContain('HIDDEN')
    expect(renderToStaticMarkup(createElement(LevelSelect, { ...props, hidden: ['/gone'] }))).toMatch(/HIDDEN<\/span> 1/)
  })
})

describe('E2 hide, restore and favorite as single operations', () => {
  it('restore takes back exactly the paths given', () => {
    expect(restoreProjects(['/a', '/b', '/c'], ['/a', '/c', '/z'])).toEqual(['/b'])
  })
  it('FAVORITE sets every one, it does not flip each', () => {
    expect(setFavorites(['/a'], ['/a', '/b'], true)).toEqual(['/a', '/b'])
    expect(setFavorites(['/a', '/b', '/c'], ['/a', '/c', '/z'], false)).toEqual(['/b'])
  })
  it('ignores what is not a path', () => {
    expect(setFavorites([], ['', 3 as never, '/a'], true)).toEqual(['/a'])
    expect(hideProjects([], ['/a', '/a'])).toEqual(['/a'])
  })
})

describe('E1 the shelf is the union of what was found and what was recorded', () => {
  const home = '/Users/me'
  const there = () => true
  it('a recorded folder with no session file left is on the shelf', () => {
    const shelf = shelfProjects([], { '/Users/me/p/old': { lastUsedMs: 5, loads: 2 } }, { exists: there, home })
    expect(shelf).toEqual([{ slug: '-Users-me-p-old', path: '/Users/me/p/old', sessionCount: 2, lastUsedMs: 5 }])
  })
  it('last used is the later of the two sources', () => {
    const found = [{ slug: 's', path: '/Users/me/p/a', sessionCount: 4, lastUsedMs: 10 }]
    expect(shelfProjects(found, { '/Users/me/p/a': { lastUsedMs: 20, loads: 1 } }, { exists: there, home })[0])
      .toMatchObject({ lastUsedMs: 20, sessionCount: 4 })
    expect(shelfProjects(found, { '/Users/me/p/a': { lastUsedMs: 3, loads: 1 } }, { exists: there, home })[0])
      .toMatchObject({ lastUsedMs: 10 })
  })
  it('the same folder found under two account trees is one cartridge', () => {
    const found = [
      { slug: 's', path: '/Users/me/p/a', sessionCount: 4, lastUsedMs: 10 },
      { slug: 's', path: '/Users/me/p/a', sessionCount: 2, lastUsedMs: 30 },
    ]
    expect(shelfProjects(found, {}, { exists: there, home })).toEqual([
      { slug: 's', path: '/Users/me/p/a', sessionCount: 6, lastUsedMs: 30 },
    ])
  })
  it('a missing folder is not drawn, and comes back when it does', () => {
    const shelf = { '/Volumes/ext/p': { lastUsedMs: 5, loads: 1 } }
    expect(shelfProjects([], shelf, { exists: () => false, home })).toEqual([])
    expect(shelfProjects([], shelf, { exists: there, home })).toHaveLength(1)
  })
  it('a folder chosen by hand shows even in a temp or hidden path; home never does', () => {
    const shelf = {
      '/tmp/scratch': { lastUsedMs: 1, loads: 1, chosen: true as const },
      '/Users/me/.config/x': { lastUsedMs: 1, loads: 1, chosen: true as const },
      '/tmp/agent-ran-here': { lastUsedMs: 1, loads: 1 },
      '/Users/me': { lastUsedMs: 1, loads: 1, chosen: true as const },
      '/Users': { lastUsedMs: 1, loads: 1, chosen: true as const },
    }
    expect(shelfProjects([], shelf, { exists: there, home }).map((p) => p.path).sort())
      .toEqual(['/Users/me/.config/x', '/tmp/scratch'])
  })
  it('recency order, newest first', () => {
    const shelf = { '/Users/me/p/a': { lastUsedMs: 1, loads: 1 }, '/Users/me/p/b': { lastUsedMs: 9, loads: 1 } }
    expect(shelfProjects([], shelf, { exists: there, home }).map((p) => p.path)).toEqual(['/Users/me/p/b', '/Users/me/p/a'])
  })
})

describe('a choice on LOAD (2026-12-22)', () => {
  it('counts when its cartridge is loaded, all of it; the others are gone with the window', () => {
    const c = new LoadChoices()
    c.choose('/a', 'codex', 'auto', false, true)
    c.choose('/a', 'codex', 'auto', true, false)
    c.choose('/b', 'codex', 'auto', true, true)
    expect(c.take('/a')).toEqual({ agentId: 'codex', model: 'auto', worktree: true, kept: true })
    expect(c.take('/b')).toBeNull()
    c.choose('/a', 'codex', 'auto', true, true)
    c.drop()
    expect(c.take('/a')).toBeNull()
  })
  it('nothing on that screen writes it anywhere else', () => {
    const app = readFileSync(new URL('../src/renderer/App.tsx', import.meta.url), 'utf8')
    expect(app.match(/setProjectChoice\(/g)).toHaveLength(1)
    expect(app).toMatch(/if \(chosen\) await window\.harnes\.setProjectChoice\(cwd/)
  })
  it('ENTER loads after a click on an option, as the button says; reached with TAB it is that button’s', () => {
    const key = (k: string) => ({ key: k, metaKey: false, ctrlKey: false, altKey: false })
    expect(shelfKey(key('Enter'), 'clicked')).toBe('activate')
    expect(shelfKey(key('Enter'), 'control')).toBeNull()
    expect(shelfKey(key(' '), 'clicked')).toBeNull()
  })
})

describe('where a cartridge lives', () => {
  const H = '/Users/robin'
  it('home is ~, another drive goes by its name, anything else is as it is', () => {
    expect(placeOf(`${H}/projects-fern/fern-docs`)).toEqual({ drive: null, way: '~/projects-fern/', name: 'fern-docs' })
    expect(placeOf(`${H}/notes/`)).toEqual({ drive: null, way: '~/', name: 'notes' })
    expect(placeOf('/Volumes/Harbor Disk/Winter Shelf/x/paper-lamps')).toEqual({ drive: 'Harbor Disk', way: 'Winter Shelf/x/', name: 'paper-lamps' })
    expect(placeOf('/Volumes/Old')).toEqual({ drive: 'Old', way: '', name: '' })
    expect(placeOf('/Users/Shared/a/b')).toEqual({ drive: null, way: '/Users/Shared/a/', name: 'b' })
    expect(placeOf('/opt/tools')).toEqual({ drive: null, way: '/opt/', name: 'tools' })
  })
  const tags = (...paths: string[]) => paths.map((p) => placeTags(paths).get(p)?.text ?? null)
  it('no tag where the name says enough', () => {
    expect(tags(`${H}/a/fern`, `${H}/b/moss`)).toEqual([null, null])
  })
  it('the drive on one from another drive, and nothing on its twin at home', () => {
    const paths = [`${H}/projects-copper/paper-lamps`, '/Volumes/Harbor Disk/Shelf/paper-lamps', '/Volumes/Harbor Disk/moss']
    expect(tags(...paths)).toEqual([null, 'Harbor Disk', 'Harbor Disk'])
    expect([...placeTags(paths).values()].map((t) => t.drive)).toEqual([true, true])
    // Two of the name at home as well: those two still need their folders.
    expect(tags(...paths, `${H}/projects-quill/paper-lamps`)).toEqual(['projects-copper', 'Harbor Disk', 'Harbor Disk', 'projects-quill'])
  })
  it('twins under folders of one name are told apart by the next folder up', () => {
    expect(tags(`${H}/kettle/apps/website`, `${H}/lantern/apps/website`, `${H}/pier/website`)).toEqual(['kettle', 'lantern', 'pier'])
    expect(tags('/Volumes/HD/a/website', '/Volumes/HD/b/website')).toEqual(['a', 'b'])
  })
  it('one in the home folder itself, and names that differ only in capitals', () => {
    expect(tags(`${H}/Website`, `${H}/pier/website`)).toEqual(['~', 'pier'])
  })
  it('a name with spaces breaks at one', () => {
    expect(captionLines('Harbor Disk Backup', 13)).toEqual(['Harbor Disk ', 'Backup'])
  })
})

describe('no empty pictures', () => {
  const lit = (p: string) => labelArt(p).filter(Boolean).length
  const W = 'fern moss kettle lantern orchard copper quill tide harbor kelp ember wick saucer pip beacon tallow'.split(' ')
  it('every one of 20,000 has enough lit cells, and the same path the same picture', () => {
    for (let i = 0; i < 20_000; i++) {
      const p = `/Users/robin/projects-${W[i % 16]}/${W[(i * 7) % 16]}-${W[(i * 3 + 5) % 16]}-${i}`
      if (lit(p) < MIN_LIT) throw new Error(`${p}: ${lit(p)}`)
    }
    expect(labelArt('/Users/robin/a')).toEqual(labelArt('/Users/robin/a'))
    expect(lit('')).toBeGreaterThanOrEqual(MIN_LIT)
  })
  // As drawn by 1.0.0's first build: two characters of its color for a lit cell, two dots for a dark one.
  const KEPT: Record<string, string> = {
    '/Users/robin/notebook': '........bc..bc..............bc..',
    '/Users/robin/projects-fern/leaf-notes': '....00..........f8..........bc..',
    '/Users/robin/projects-kettle/infuser': '....f8..f8..f8..................',
    '/Users/robin/projects-fern/fern-docs': '......f800........bc..f8....bc..',
    '/Users/robin/projects-fern/moss-garden': '..f8....f8....bc..bc......bc..58',
    '/Users/robin/projects-kettle/saucer': '..............f83c..bc..bc..f8..',
    '/Users/robin/projects-lantern/lantern': '......3c........3cf8f8f8......3c',
    '/Users/robin/projects-lantern/night-market': '....f8......bcf8......00......f8',
    '/Users/robin/projects-orchard/orchard': '..00....00..............580058..',
    '/Users/robin/projects-orchard/bramble': '....f8........f8....bc..bcf8..f8',
    '/Users/robin/projects-copper/scratch': '..f8..............5868..f8......',
    '/Users/robin/projects-copper/try-vite': '......f8..68........5868........',
    '/Users/robin/projects-kettle/kettle-cli': '........f800......0000........bc',
    '/Users/robin/projects-orchard/hedgerow': '..............f8..00....f868....',
    '/Users/robin/projects-lantern/tallow': '........bcf800bc00........bc..bc',
  }
  it('one that had enough is exactly the picture it was', () => {
    for (const [p, was] of Object.entries(KEPT)) expect(labelArt(p).map((c) => (c ? c.slice(1, 3) : '..')).join(''), p).toBe(was)
  })
})
