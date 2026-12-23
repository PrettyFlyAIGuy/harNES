/**
 * UNLINK and DISMISS, the two ways out of a duo (live test, 2026-12-03).
 *
 * DISMISS only unlinked, and the owner then ejected the Codex pane by hand
 * every time. Now UNLINK keeps both panes and DISMISS closes the summoned one;
 * both keep their width when armed, and the narrowest ledger form folds them
 * into one menu so the header stays one row.
 */

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SummonActions, SummonQuestCard, dismissTarget } from '../ui/Summon'
import type { Session } from '@shared/types'
import { createSummon, toView } from '../core'

const party = toView(createSummon('x', 'A', 'dev', 'qa'))

const session = (id: string, agentId: string, over: Partial<Session> = {}): Session =>
  ({ id, slot: id === 'dev' ? 11 : 12, title: 'fern-lampkeepers', agentId, status: 'idle', agentStatus: 'idle', ...over }) as Session

const actions = (target: { agent: string; busy: string | null } | null) =>
  renderToStaticMarkup(createElement(SummonActions, {
    party, paneId: 'dev', target,
    onSend: () => {}, onStop: () => {}, onUnlink: () => {}, onDismiss: () => {},
  }))

describe('UNLINK and DISMISS on the ledger', () => {
  it('are two buttons, each drawing its word and its armed form in one cell', () => {
    const html = actions({ agent: 'CODEX', busy: null })
    expect(html).toContain('<span class="sm-armword"><span aria-hidden="false" class="">UNLINK</span><span aria-hidden="true" class="off">UNLINK?</span></span>')
    expect(html).toContain('<span class="sm-armword"><span aria-hidden="false" class="">DISMISS</span><span aria-hidden="true" class="off">DISMISS?</span></span>')
  })

  it('carry the live-control mark, so the one-row ledger never hides them', () => {
    expect(actions({ agent: 'CODEX', busy: null })).toContain('data-ledger-keep')
  })

  it('sit in the words form, and fold into one menu button in the glyph form', () => {
    const html = actions({ agent: 'CODEX', busy: null })
    expect(html).toContain('class="ledger-short sm-exits"')
    // The menu button is the only exit drawn in the tiny form; its list is not
    // drawn until it is opened, so it never adds width or a line.
    expect(html).toMatch(/class="ledger-tiny"><span class="sm-more"><button[^>]*aria-haspopup="menu"[^>]*>A ▾<\/button><\/span><\/span>/)
    expect(html).not.toContain('sm-more-list')
  })

  it('say what DISMISS will close, and why it asks twice when busy', () => {
    expect(actions({ agent: 'CODEX', busy: null })).toContain('Unlink and close the CODEX pane, the way EJECT does.')
    expect(actions({ agent: 'CODEX', busy: 'CODEX is still working' })).toContain('CODEX is still working, so it asks twice.')
  })

  it('disable DISMISS when there is no summoned pane to close', () => {
    expect(actions(null)).toMatch(/aria-label="Dismiss the partner: unlink and close its pane" disabled=""/)
  })
})

describe('the quest card', () => {
  it('has UNLINK and DISMISS beside START', () => {
    const html = renderToStaticMarkup(createElement(SummonQuestCard, {
      party, sessions: [session('dev', 'claude'), session('qa', 'codex')],
      onSetQuest: () => {}, onStart: () => {}, onStop: () => {}, onUnlink: () => {}, onDismiss: () => {},
    }))
    expect(html).toContain('>UNLINK<')
    expect(html).toContain('>DISMISS<')
    expect(html).toContain('>START<')
  })
})

describe('dismissTarget', () => {
  it('is the summoned pane (QA), never the one that asked', () => {
    expect(dismissTarget(party, [session('dev', 'claude'), session('qa', 'codex')])).toEqual({ paneId: 'qa', agent: 'CODEX', busy: null })
  })

  it('is busy while its agent works, or while work it started still runs', () => {
    expect(dismissTarget(party, [session('qa', 'codex', { agentStatus: 'working', status: 'working' })])?.busy).toBe('CODEX is still working')
    expect(dismissTarget(party, [session('qa', 'codex', { agentStatus: 'idle', status: 'working' })])?.busy).toBe('CODEX still has work running')
    expect(dismissTarget(party, [session('qa', 'codex', { agentStatus: 'idle', status: 'idle' })])?.busy).toBeNull()
  })

  it('is null once the summoned pane is gone', () => {
    expect(dismissTarget(party, [session('dev', 'claude')])).toBeNull()
  })
})
