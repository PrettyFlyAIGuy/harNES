import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { FolderOffer } from '../ui/FolderOffer'

describe('the folder offer', () => {
  it('names each folder whole, with its pane count, and never shortens it', () => {
    const html = renderToStaticMarkup(createElement(FolderOffer, {
      suggestion: [
        { name: 'projects-a', label: 'projects-a', paneIds: ['a', 'b', 'c', 'd'] },
        { name: 'a-very-long-folder-name-that-would-not-fit', label: 'a-very-long-folder-name-that-would-not-fit', paneIds: ['e', 'f'] },
      ],
      onAccept: () => {}, onDecline: () => {},
    }))
    expect(html).toContain('projects-a</span><span class="cg-offer-n">, 4 panes</span>')
    expect(html).toContain('a-very-long-folder-name-that-would-not-fit</span>')
    expect(html).toContain('CREATE 2 GROUPS')
    expect(html).toContain('DISMISS')
  })
})
