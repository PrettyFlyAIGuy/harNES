/**
 * THE MAC TILE, always on the bar in a fixed slot, and its panel. The tile says
 * how your Mac is in words. The panel answers three questions, top to bottom:
 * how is the Mac (three gauges), who is using it (one list, largest first), and
 * what can I do (at most three suggestions, none when nothing would help).
 *
 * Main samples processes only while the panel says it is open. Esc and a click
 * anywhere else close it. Everything in it can be reached with Tab.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { AppSnapshot } from '@shared/ipc'
import type { FeatureUi, RendererFeature } from '../../renderer/feature'
import { LOAD_KEY } from './core'
import { UNFITTED, nextFit, panelParts } from './fit'
import { FILES_KEY, displayPct, formatCount, formatFull, type FilesView } from './files'
import { paneName } from './files-renderer'
import type { LoadApi, StopResult } from './ipc'
import {
  STATE_SENTENCES, TILE_WORDS, WORD_TONE, cpuWord, filesTone, filesWord, formatMem, formatShare, memWord, quickLabel,
  type GaugeWord, type LoadView, type PaneInfo, type ProgRow, type ShortBy, type SortBy, type Suggestion, type Tone, type UsageRow,
} from './mac'
import './styles.css'

const api = () => window.harnes as unknown as LoadApi

/** How long a pressed STOP waits for its CONFIRM, as EJECT and DISBAND do. */
const CONFIRM_MS = 3_000
/** How often the open panel tells main it is still open. See main WATCH_MS. */
const WATCH_EVERY_MS = 2_000
/** Blocks in a gauge: 5% each. */
const BLOCKS = 20

/** One program in an opened row. STOP takes two presses, and the line says what the second will stop. */
function Prog({ p, name, onStopped }: { p: ProgRow; name: string; onStopped: (r: StopResult) => void }) {
  const [arming, setArming] = useState(false)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!arming) return
    const t = setTimeout(() => setArming(false), CONFIRM_MS)
    return () => clearTimeout(t)
  }, [arming])
  const press = (): void => {
    if (!arming) return setArming(true)
    setArming(false)
    setBusy(true)
    void api()
      .loadStop(p.pid, p.name, p.birth ?? 0)
      .then(onStopped, () => onStopped({ ok: false, why: 'Could not stop it.' }))
      .finally(() => setBusy(false))
  }
  return (
    <div className="mac-prog">
      {arming ? (
        <span className="mac-prog-name mac-ask" role="alert">Stop {p.name}?</span>
      ) : (
        <span className="mac-prog-name" title={p.pid ? `${p.command || p.name} (process ${p.pid})` : undefined}>{name}</span>
      )}
      {p.stoppable ? (
        <button
          type="button"
          className={`mac-stop silk ${arming ? 'confirm' : ''}`}
          disabled={busy}
          aria-label={arming ? `Confirm: stop ${p.name} and what it started` : `Stop ${p.name}`}
          title={arming ? `Press again to stop ${p.name} and what it started` : `Stop ${p.name} and what it started. Press twice.`}
          onClick={press}
        >
          {/* Both words share one cell, so the button keeps its width. */}
          <span className="mac-armword">
            <span className={arming ? 'off' : ''}>STOP</span>
            <span className={arming ? '' : 'off'}>CONFIRM</span>
          </span>
        </button>
      ) : null}
      <span className="mac-n">{p.cpu > 0 && p.cpu < 0.5 ? '<1%' : `${Math.round(p.cpu)}%`}</span>
      <span className="mac-n">{p.mem === null ? '…' : formatMem(p.mem)}</span>
    </div>
  )
}

/** One reading: its name, twenty blocks, the word, then the number. */
function Gauge({ label, share, word, tone, number, title }: { label: string; share: number | null; word: GaugeWord | null; tone?: Tone; number: string; title: string }) {
  // Something in use always lights a block; only all of it lights the last.
  const lit = share === null ? 0 : share >= 0.995 ? BLOCKS : Math.min(BLOCKS - 1, Math.max(share > 0 ? 1 : 0, Math.round(share * BLOCKS)))
  return (
    <div className={`mac-gauge tone-${tone ?? (word ? WORD_TONE[word] : 'ok')}`} title={title}>
      <span className="mac-gauge-k silk">{label}</span>
      <span className="mac-blocks" aria-hidden="true">
        {Array.from({ length: BLOCKS }, (_, i) => <i key={i} className={i < lit ? 'lit' : ''} />)}
      </span>
      <span className="mac-gauge-w silk">{word ?? '…'}</span>
      <span className="mac-gauge-n">{number}</span>
    </div>
  )
}

/** What a row is called: a pane by its number and name, the rest by their own. */
function RowName({ row, snap }: { row: UsageRow; snap: AppSnapshot }) {
  return row.kind === 'pane' ? <PaneName id={row.paneId} snap={snap} /> : <>{rowWords(row)}</>
}

function PaneName({ id, snap }: { id: string | null; snap: AppSnapshot }) {
  const name = paneName(snap, id)
  if (!name) return <>A closed pane</>
  const cut = name.indexOf(' ')
  return cut < 0 ? <>{name}</> : <><b className="mac-slot">{name.slice(0, cut)}</b> {name.slice(cut + 1)}</>
}

function rowWords(row: UsageRow): string {
  switch (row.kind) {
    case 'self': return 'harNES itself'
    case 'backup': return 'Time Machine and Spotlight'
    case 'macos': return 'The rest of macOS'
    case 'more': return `${row.name} more`
    case 'untraced': return 'Programs too quick to name'
    default: return row.name
  }
}

const UNTRACED = 'Programs that start and finish within seconds, often commands your agents run, and the core of macOS. The Mac counts their time, but no list says whose it was.'

/** "P8", "Terminal", "macOS": who starts most of the short programs, briefly. */
function starterName(short: ShortBy, snap: AppSnapshot, brief: boolean): string {
  if (short.kind === 'pane') {
    const name = paneName(snap, short.paneId)
    return name ? (brief ? name.split(' ')[0]! : name) : 'a closed pane'
  }
  return short.kind === 'macos' ? 'macOS' : short.name
}

function RowDetail({ row, short, snap, onStopped }: { row: UsageRow; short: ShortBy | null; snap: AppSnapshot; onStopped: (name: string, r: StopResult) => void }) {
  if (row.kind === 'untraced') {
    return (
      <p className="mac-why">
        {UNTRACED}
        {short ? ` harNES caught ${short.seen} of them running in the last half minute, and ${starterName(short, snap, false)} had started ${short.count}.` : ''}
      </p>
    )
  }
  const others = row.kind === 'more' ? Number(row.name) - row.top.length : row.procs - row.top.length
  return (
    <div className="mac-detail">
      {row.top.map((p, i) => {
        // A folded row lists rows, not programs: a pane's is named by its id.
        const name = row.kind === 'more' ? paneName(snap, p.command || null) ?? (p.name || 'macOS') : p.name
        return <Prog key={p.pid || i} p={p} name={row.kind !== 'more' && p.command ? p.command : name} onStopped={(r) => onStopped(p.name, r)} />
      })}
      {others > 0 ? <p className="mac-why">and {formatFull(others)} smaller {others === 1 ? 'one' : 'ones'}</p> : null}
    </div>
  )
}

/** The panes by open files, while files are the trouble. */
function FilesRows({ v, snap }: { v: FilesView; snap: AppSnapshot }) {
  const panes = Object.entries(v.panes)
    .filter(([, p]) => p.fds !== null)
    .map(([id, p]) => ({ key: id, name: <PaneName id={id} snap={snap} /> as ReactNode, n: p.fds ?? 0, hot: p.climbing !== null, about: false }))
  const rows = [
    ...panes,
    ...(v.self?.fds != null ? [{ key: 'self', name: 'harNES itself', n: v.self.fds, hot: false, about: false }] : []),
    ...(v.rest !== null ? [{ key: 'rest', name: 'Everything else on the Mac', n: v.rest, hot: false, about: true }] : []),
  ].sort((a, b) => b.n - a.n)
  if (v.scannedAt === null) return <p className="mac-note">Counting each pane’s files…</p>
  return (
    <>
      {rows.slice(0, 10).map((r) => (
        <div key={r.key} className="mac-row files" title={r.about ? 'About: a file two programs share is counted once here.' : undefined}>
          <span className="mac-name">{r.name}</span>
          <span className={`mac-n ${r.hot ? 'hot' : ''}`}>{r.about ? '~' : ''}{formatFull(r.n)}</span>
        </div>
      ))}
    </>
  )
}

/** The panes as the suggestions need them: named, and since when each has been idle. */
export function paneInfos(snap: AppSnapshot): PaneInfo[] {
  return [
    ...snap.sessions.map((s) => {
      // The last time anything happened in it: its agent's record, or a line you typed. Never harNES's own restart.
      const last = Math.max(s.lastActivityAt ?? 0, s.lastPromptAt ?? 0)
      const since = s.agentStatus !== undefined && s.lastActivityAt == null ? s.statusSince ?? null : last || null
      return { id: s.id, label: paneName(snap, s.id) ?? s.id, idleSince: s.status === 'idle' ? since : null }
    }),
    ...snap.terminals.map((t) => ({ id: t.id, label: paneName(snap, t.id) ?? t.id, idleSince: null })),
  ]
}

function MacPanel({ v, files, snap, onClose }: { v: LoadView; files: FilesView | null; snap: AppSnapshot; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [note, setNote] = useState<string | null>(null)
  const [openKey, setOpenKey] = useState<string | null>(null)
  const { word, tone } = v.state
  const [height, setHeight] = useState(window.innerHeight)
  useEffect(() => {
    const on = () => setHeight(window.innerHeight)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  // Largest first by whatever is short, until a column is pressed.
  const [picked, setPicked] = useState<SortBy | null>(null)
  const showFiles = word === 'files' && files !== null
  const natural: SortBy = word === 'files' ? 'files' : word === 'memory' ? 'mem' : 'cpu'
  const sort: SortBy = picked === 'files' && !showFiles ? 'cpu' : picked ?? natural

  useEffect(() => {
    void api().loadWatch(true, openKey, sort)
    const t = setInterval(() => void api().loadWatch(true, openKey, sort), WATCH_EVERY_MS)
    return () => clearInterval(t)
  }, [openKey, sort])
  useEffect(() => () => void api().loadWatch(false, null, 'cpu'), [])

  // Esc and a press anywhere else (the tile itself toggles on its own).
  useEffect(() => {
    const away = (e: MouseEvent) => {
      const slot = box.current?.closest('.stat-slot')
      if (!slot?.contains(e.target as Node)) onClose()
    }
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    document.addEventListener('mousedown', away)
    window.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('mousedown', away)
      window.removeEventListener('keydown', key, true)
    }
  }, [onClose])

  const [fit, setFit] = useState(UNFITTED)
  const short = v.panel?.short ?? null
  const share = v.panel?.share ?? null
  const memShare = v.mem ? v.mem.used / v.mem.total : null
  const gb = (n: number) => String(Math.round(n / 1024 ** 3))
  // Fitted to the window's height: see fit.ts.
  const { rows, tips } = panelParts(v.panel?.rows ?? null, fit.limit, openKey, {
    state: v.state, panes: paneInfos(snap), backingUp: v.panel?.backingUp ?? false, short, leftovers: files?.leftovers ?? [],
    memTotal: v.mem?.total ?? null, files: files?.panes ?? {}, now: Date.now(),
  })
  // How many rows there are in all, too: with fewer of them, some that were folded may fit again.
  const shape = [height, word, sort, openKey, tips.map((t) => t.id).join(), note ?? '', v.panel?.rows.length ?? 'none'].join('/')
  // After every draw: a row can grow without `shape` moving (its programs arrive). The same fit back draws nothing.
  useLayoutEffect(() => {
    const list = box.current?.querySelector('.mac-list')
    const next = list ? nextFit(fit, shape, list.scrollHeight > list.clientHeight + 1) : fit
    if (next !== fit) setFit(next)
  })

  const act = (a: NonNullable<Suggestion['action']>): void => {
    if (a.kind === 'row') return setOpenKey(a.key)
    if (a.kind === 'backup') return void api().loadBackupSettings()
    void window.harnes.setActive(a.paneId)
    onClose()
  }
  const column = (by: SortBy, label: string, title: string): ReactNode => (
    <button type="button" className={`mac-col silk ${sort === by ? 'on' : ''}`} aria-pressed={sort === by} title={title} onClick={() => setPicked(by)}>
      {label}{sort === by ? ' ▾' : ''}
    </button>
  )

  return (
    <div ref={box} className={`mac-panel tone-${tone}`} role="dialog" aria-label="How your Mac is">
      <div className="mac-head">
        <span className="mac-head-word silk">{TILE_WORDS[word]}</span>
        <p className="mac-say">
          {STATE_SENTENCES[word]}
          {word === 'over' && v.overSince !== null ? ` Overloaded since ${clock(v.overSince)}.` : ''}
          {word === 'files' && files && (files.rise1h ?? 0) >= 1_000 ? ` Up ${formatCount(files.rise1h!)} in the last hour.` : ''}
        </p>
      </div>

      <div className="mac-gauges">
        <Gauge
          label="PROCESSOR"
          share={share}
          word={share === null ? null : cpuWord(share, v.cpuLevel)}
          number={share === null ? '' : `${Math.round(share * 100)}%`}
          title={`The share of all ${v.cores} cores in use over the last few seconds.`}
        />
        <Gauge
          label="MEMORY"
          share={memShare}
          word={v.mem ? memWord(v.memLevel) : null}
          number={v.mem ? `${gb(v.mem.used)} of ${gb(v.mem.total)} GB` : ''}
          title={'A healthy Mac fills most of its memory on purpose. The word is macOS’s own verdict on whether it is running short.'}
        />
        <Gauge
          label="OPEN FILES"
          share={files ? files.pct / 100 : null}
          word={files ? filesWord(files.level, files.pct) : null}
          tone={files ? filesTone(files.level) : 'ok'}
          number={files ? `${files.pct > 0 && files.pct < 0.5 ? '<1' : displayPct(files.pct)}%` : ''}
          title={files ? `${formatFull(files.open)} of the ${formatFull(files.max)} files the Mac can have open at once. If they run out, apps freeze.` : ''}
        />
      </div>

      <div className="mac-list">
        <div className="mac-list-head">
          <span className="mac-sec silk">WHO IS USING IT</span>
          {sort === 'files' ? null : column('cpu', 'PROCESSOR', `Share of the whole Mac. Activity Monitor counts each of the ${v.cores} cores as 100%, so its figures are ${v.cores} times these.`)}
          {sort === 'files' ? column('cpu', 'PROCESSOR', 'Show who uses the processor and the memory') : column('mem', 'MEMORY', 'Counted as Activity Monitor counts it. Compressed memory counts at its full size, so the column can add up to more than is in use.')}
          {showFiles ? column('files', 'FILES', 'Open files, pane by pane') : null}
        </div>
        {sort === 'files' && files ? (
          <FilesRows v={files} snap={snap} />
        ) : rows === null ? (
          <p className="mac-note">Looking. On a busy Mac this can take a few seconds.</p>
        ) : (
          rows.map((r) => {
            const open = openKey === r.key
            return (
              <div key={r.key} className={`mac-item ${r.kind} ${open ? 'open' : ''}`}>
                <button type="button" className="mac-row" aria-expanded={open} title={r.kind === 'untraced' ? UNTRACED : undefined} onClick={() => setOpenKey(open ? null : r.key)}>
                  <span className="mac-arrow" aria-hidden="true">{open ? '▾' : '▸'}</span>
                  <span className="mac-name">
                    {r.kind === 'untraced' && short ? quickLabel(starterName(short, snap, true)) : <RowName row={r} snap={snap} />}
                  </span>
                  <span className="mac-n">{formatShare(r)}</span>
                  <span className="mac-n">{r.kind === 'untraced' ? '' : r.mem === null ? '…' : formatMem(r.mem)}</span>
                </button>
                {open ? (
                  <RowDetail
                    row={r}
                    short={short}
                    snap={snap}
                    onStopped={(name, res) => setNote(res.ok ? res.why ?? `Stopped ${name}.` : res.why ?? 'Could not stop it.')}
                  />
                ) : null}
              </div>
            )
          })
        )}
        {note ? <p className="mac-note" role="status">{note}</p> : null}
      </div>

      {tips.length > 0 ? (
        <div className="mac-tips">
          <span className="mac-sec silk">WHAT YOU CAN DO</span>
          {tips.map((t) => {
            // SHOW and the words that ask for it have done their work once the row is open.
            const shown = t.action?.kind === 'row' && t.action.key === openKey
            return (
              <div key={t.id} className="mac-tip">
                <p>{shown ? t.openText ?? t.text : t.text}</p>
                {t.action && !shown ? <button type="button" className="mac-act silk" onClick={() => act(t.action!)}>{t.action.label}</button> : null}
              </div>
            )
          })}
        </div>
      ) : null}

      <div className="mac-foot">
        <button type="button" className="mac-am silk" onClick={() => void api().loadActivityMonitor()}>OPEN ACTIVITY MONITOR</button>
      </div>
    </div>
  )
}

function clock(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** The tile's tooltip. */
export function tileTitle(v: LoadView): string {
  return `${STATE_SENTENCES[v.state.word]}${v.state.word === 'over' && v.overSince !== null ? ` Since ${clock(v.overSince)}.` : ''} Click to see who is using it.`
}

export const loadRenderer: RendererFeature = {
  key: LOAD_KEY,
  label: 'THE MAC PANEL',
  useFeature({ snap }): FeatureUi {
    const v = (snap.features[LOAD_KEY] ?? null) as LoadView | null
    const files = (snap.features[FILES_KEY] ?? null) as FilesView | null
    const [open, setOpen] = useState(false)
    const close = useCallback(() => setOpen(false), [])
    if (!v) return {}
    const known = files && files.max > 0 ? files : null
    return {
      hudStats: [
        {
          key: LOAD_KEY,
          label: 'MAC',
          value: TILE_WORDS[v.state.word],
          className: `mac-tile tone-${v.state.tone} word-${v.state.word}`,
          title: tileTitle(v),
          order: 10,
          onClick: () => setOpen((o) => !o),
          pressed: open,
          panel: open ? <MacPanel v={v} files={known} snap={snap} onClose={close} /> : null,
        },
      ],
    }
  },
}
