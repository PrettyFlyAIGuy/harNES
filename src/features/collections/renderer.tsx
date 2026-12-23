/**
 * GROUPS ON THE BOARD: a header over each section of the rail, a control on each card
 * to file it, and the offer to start from your folders. A board with no
 * groups and few panes sees none of this.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { FeatureUi, RendererFeature, SectionHeaderCtx } from '../../renderer/feature'
import { groupSummary } from '@core/partyList'
import { arrangeBySections } from '@core/groups'
import { railOrder } from '@core/stage'
import {
  MIN_PANES_TO_OFFER, COLLECTIONS_KEY, NO_SELECTION, clickSelection, inOrder, keepLive,
  type Collection, type CollectionsView, type Selection,
} from './core'
import type { CollectionsApi } from './ipc'
import { GroupHeader } from './ui/GroupHeader'
import { GroupPicker } from './ui/GroupPicker'
import { FolderOffer } from './ui/FolderOffer'
import { GroupsMenu } from './ui/GroupsMenu'
import { SelectionBar } from './ui/SelectionBar'
import './styles.css'

/** Below this the board has nothing to manage: no GROUPS button, no drop strip. */
const MIN_PANES_TO_MANAGE = 2

const api = () => window.harnes as unknown as CollectionsApi

export function viewOf(features: Record<string, unknown>): CollectionsView {
  return (features[COLLECTIONS_KEY] ?? {
    collections: [], suggestionDeclined: false, suggestionAccepted: false, suggestion: [], byFolder: { groups: [], stayLoose: 0 },
  }) as CollectionsView
}

export const collectionsRenderer: RendererFeature = {
  key: COLLECTIONS_KEY,
  label: 'GROUPS',
  useFeature({ snap }): FeatureUi {
    const { collections, suggestion, byFolder } = viewOf(snap.features)
    const statusOf = new Map<string, string>([...snap.sessions, ...snap.terminals].map((p) => [p.id, p.status]))
    const pinned = new Set([...snap.sessions, ...snap.terminals].filter((p) => p.railPinned).map((p) => p.id))
    const paneCount = snap.sessions.length + snap.terminals.length
    const groupOf = (paneId: string): Collection | undefined => collections.find((c) => c.paneIds.includes(paneId))
    // DISBAND REVEALS WHAT IT RELEASED: the first released card, in seat order, is
    // scrolled into view once the group has gone, so the cards do not just vanish
    // into the loose list somewhere below.
    const seatOrder = railOrder([...snap.sessions, ...snap.terminals]).map((p) => p.id)
    const reveal = useRef<{ group: string; pane: string } | null>(null)
    useEffect(() => {
      const r = reveal.current
      if (!r || collections.some((c) => c.id === r.group)) return
      reveal.current = null
      requestAnimationFrame(() => {
        document.querySelector(`[data-pane="${CSS.escape(r.pane)}"]`)?.scrollIntoView({ block: 'nearest' })
      })
    }, [collections])

    /**
     * THE CARDS PICKED OUT, for moving several at once. Here in the window only:
     * never saved, and gone with the cards it named.
     */
    const [picked, setPicked] = useState<Selection>(NO_SELECTION)
    const live = new Set(seatOrder)
    const sel = keepLive(picked, live)
    // The rail's own order (favorites, then each group, then the rest), so a group
    // filled from a selection lists its cards as the rail showed them.
    const railIds = arrangeBySections(railOrder([...snap.sessions, ...snap.terminals]), collections.map((c) => ({ memberIds: c.paneIds }))).map((p) => p.id)
    const chosen = () => inOrder(sel.ids, railIds)
    const clear = () => setPicked(NO_SELECTION)
    // A group just made from the drop strip opens its bar in rename.
    const [renameId, setRenameId] = useState<string | null>(null)
    const renameStarted = useCallback(() => setRenameId(null), [])
    const manage = paneCount >= MIN_PANES_TO_MANAGE

    return {
      railSections: collections
        // A group whose cards are all favorites has nothing to draw down here. One
        // made empty on purpose has its bar and a row to drop on.
        .filter((c) => c.paneIds.length === 0 || c.paneIds.some((id) => !pinned.has(id)))
        .map((c) => {
          const drawn = c.paneIds.filter((id) => !pinned.has(id))
          return {
            id: c.id,
            memberIds: c.paneIds,
            collapsed: c.collapsed,
            placeholder: <div className="cg-empty silk">DRAG CARDS HERE</div>,
            // The rail says what each card is showing, helpers included, so the
            // roll-up counts what you would see with the group open.
            header: (ctx: SectionHeaderCtx) => (
              <GroupHeader
                collection={c}
                summary={groupSummary(drawn, {
                  pulled: (id) => ctx.pulled?.(id) ?? false,
                  working: (id) => (ctx.statusOf(id) ?? statusOf.get(id)) === 'working',
                  atWork: (id) => ctx.atWork?.(id) ?? 0,
                })}
                mercMark={ctx.mercMark}
                onToggle={() => void api().collectionsToggle(c.id)}
                onRename={(name) => void api().collectionsRename(c.id, name)}
                onRemove={() => {
                  const first = seatOrder.find((id) => drawn.includes(id))
                  if (first) reveal.current = { group: c.id, pane: first }
                  void api().collectionsRemove(c.id)
                }}
                onMoveHere={(id) => void api().collectionsMove(id, c.id)}
                editNow={renameId === c.id}
                onEditStarted={renameStarted}
              />
            ),
          }
        }),
      railBanner: suggestion.length > 0 ? (
        <FolderOffer
          suggestion={suggestion}
          onAccept={() => void api().collectionsAnswerSuggestion(true)}
          onDecline={() => void api().collectionsAnswerSuggestion(false)}
        />
      ) : null,
      cardAction: (paneId) => (paneCount >= MIN_PANES_TO_OFFER || groupOf(paneId) ? (
        <GroupPicker
          collections={collections}
          current={groupOf(paneId)?.id ?? null}
          onAssign={(id) => void api().collectionsAssign(paneId, id)}
          onCreate={(name) => void api().collectionsCreate(name, paneId)}
        />
      ) : null),
      searchTerm: (paneId) => groupOf(paneId)?.name ?? null,
      onDropInto: (paneIds, sectionId) => {
        // The rail reports every section's drops; only ours, or leaving one of ours, is ours.
        if (sectionId === null ? paneIds.some((id) => groupOf(id)) : collections.some((c) => c.id === sectionId)) {
          void api().collectionsAssignMany([...paneIds], sectionId)
          clear()
        }
      },
      railHead: manage ? (
        <GroupsMenu
          groupCount={collections.length}
          selected={sel.ids.length}
          plan={byFolder}
          onCreate={(name) => { void api().collectionsCreateMany(name.trim() ? name : null, chosen()); clear() }}
          onGroupByFolder={() => void api().collectionsGroupByFolder()}
          onSetAllCollapsed={(collapsed) => void api().collectionsSetAllCollapsed(collapsed)}
          onDisbandAll={() => void api().collectionsRemoveAll()}
        />
      ) : null,
      railFoot: sel.ids.length > 0 ? (
        <SelectionBar
          count={sel.ids.length}
          collections={collections}
          anyGrouped={sel.ids.some((id) => groupOf(id))}
          onMove={(id) => { void api().collectionsAssignMany(chosen(), id); clear() }}
          onCreate={(name) => { void api().collectionsCreateMany(name.trim() ? name : null, chosen()); clear() }}
          onUngroup={() => { void api().collectionsAssignMany(chosen(), null); clear() }}
          onClear={clear}
        />
      ) : null,
      railSelection: {
        has: (paneId) => sel.ids.includes(paneId),
        click: (paneId, mods, order) => {
          setPicked((prev) => clickSelection(keepLive(prev, live), paneId, mods, order).next)
          return mods.toggle || mods.range
        },
        carried: (paneId) => (sel.ids.length > 1 && sel.ids.includes(paneId) ? inOrder(sel.ids, railIds) : [paneId]),
      },
      railDropStrip: manage ? {
        label: '+ DROP HERE FOR A NEW GROUP',
        onDrop: (paneIds) => {
          clear()
          void api().collectionsCreateMany(null, [...paneIds]).then((id) => { if (id) setRenameId(id) })
        },
      } : undefined,
      // ESCAPE CLEARS THE SELECTION, and only when nothing nearer has a use for it:
      // a box being typed in, the terminal, an open menu or window keeps its Escape.
      onKey: (e) => {
        if (e.key !== 'Escape' || sel.ids.length === 0 || e.defaultPrevented) return
        const t = e.target instanceof HTMLElement ? e.target : null
        if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return
        if (document.querySelector('.cg-scrim, .cg-actions, .cg-hmenu, .cg-selpop, .cg-selbar-naming, .overlay')) return
        clear()
      },
    }
  },
}
