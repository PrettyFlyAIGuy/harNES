import { useEffect, useRef, useState } from 'react'
import type { RendererFeature } from '../../renderer/feature'
import type { ChatsApi, Hit, Line, Provider, Query, Request } from './ipc'
import { phrase } from './core'
import './styles.css'

/** CHATS' key, for CONFIG's KEYBOARD SHORTCUTS. */
const KEY_HINTS = [['⇧⌘F', 'CHATS']] as const

const api = () => window.harnes as unknown as ChatsApi
const stamp = (time: number | null) =>
  time === null
    ? ''
    : new Date(time).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
const who = (role: Line['role'], provider: Provider) =>
  role === 'user' ? 'You' : provider === 'codex' ? 'Codex' : 'Claude'

function Match({ text, term }: { text: string; term: string }) {
  const found = phrase(term).exec(text)
  if (!found) return <>{text}</>
  return (
    <>
      {text.slice(0, found.index)}
      <mark>{found[0]}</mark>
      {text.slice(found.index + found[0].length)}
    </>
  )
}

function Preview({ hit, term }: { hit: Hit; term: string }) {
  const [copied, setCopied] = useState('')
  const center = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const mark = center.current?.querySelector('mark')
    mark?.scrollIntoView({ block: 'center' })
  }, [hit])
  const turn = (line: Line, main = false) => (
    <div className={main ? 'chat-turn current' : 'chat-turn'} ref={main ? center : null}>
      <div className="chat-by silk">
        <b>{who(line.role, hit.provider)}</b> {stamp(line.at)}
      </div>
      <p>{main ? <Match text={line.text} term={term} /> : line.text}</p>
    </div>
  )
  return (
    <section className="chat-preview" aria-label="Conversation excerpt">
      <div className="chat-source silk">
        <span title={hit.project}>{hit.project}</span>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(hit.text)
              setCopied('Copied')
            } catch {
              setCopied('Copy failed')
            }
          }}
        >
          {copied || 'Copy excerpt'}
        </button>
      </div>
      <div className="chat-turns" tabIndex={0}>
        {hit.before && turn(hit.before)}
        {turn(hit, true)}
        {hit.after && turn(hit.after)}
      </div>
    </section>
  )
}

/**
 * WITH NO PANE OPEN ONLY THE STANDARD LOGIN IS SEARCHED (main searchContext). Whoever
 * has another is told, or a chat closed there would read as gone.
 */
export function LoginLine({ pane, logins }: { pane: string; logins: readonly string[] }) {
  if (pane || logins.length === 0) return null
  return (
    <p className="chat-login" role="note">
      Searching your standard login only. To search {logins.length === 1 ? `"${logins[0]}"` : 'another'}, open a pane with that login first.
    </p>
  )
}

function Search({
  pane,
  folder,
  account,
  seed,
  close,
}: {
  /** '' when no pane is open: every project then, with the standard login. */
  pane: string
  folder: string
  account?: string | null
  seed: string
  close(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [text, setText] = useState(seed)
  const [scope, setScope] = useState<Query['scope']>(pane ? 'project' : 'all')
  const [speaker, setSpeaker] = useState<Query['speaker']>('both')
  const [hits, setHits] = useState<Hit[]>([])
  const [chosen, choose] = useState(0)
  const [status, setStatus] = useState('')
  const [retry, setRetry] = useState(false)
  const [attempt, restart] = useState(0)
  const [more, setMore] = useState<(() => void) | null>(null)
  const [logins, setLogins] = useState<string[]>([])
  useEffect(() => {
    if (!pane) void window.harnes.listAccounts().then((l) => setLogins(l ?? []), () => {})
  }, [pane])
  const term = text.trim()
  useEffect(() => {
    const d = dialog.current!
    d.showModal()
    input.current?.select()
    return () => d.close()
  }, [])
  useEffect(() => {
    list.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest' })
  }, [chosen])
  useEffect(() => {
    let live = true
    let ticket = ''
    let count = 0
    const stop = (t: string) => {
      if (t)
        void api()
          .searchChats({ op: 'stop', ticket: t })
          .catch(() => {})
    }
    setHits([])
    choose(0)
    setMore(null)
    setRetry(false)
    setStatus('')
    if (!term) return
    const fail = (msg: string) => {
      if (live) {
        setStatus(msg)
        setRetry(true)
      }
    }
    async function run(first: Request) {
      let req = first
      let busy = false
      setMore(null)
      const limit = count + 24
      setStatus('Searching local chats…')
      try {
        while (live) {
          const reply = await api().searchChats(req)
          if (!live) {
            if (reply.ok) stop(reply.ticket)
            return
          }
          if (!reply.ok) {
            fail(
              reply.error === 'stale'
                ? 'Search expired or login changed. Search again.'
                : 'Couldn’t read chats. Try again.',
            )
            return
          }
          ticket = reply.done ? '' : reply.ticket
          count += reply.hits.length
          if (reply.hits.length) setHits((prev) => prev.concat(reply.hits))
          const suffix =
            (reply.unread
              ? '. ' + reply.unread + (reply.unread === 1 ? ' log' : ' logs') + ' couldn’t be read'
              : '') + (reply.skipped ? '. Some records skipped' : '')
          const found = count + (count === 1 ? ' match' : ' matches')
          if (reply.done) {
            setStatus(
              (count ? found : reply.scanned ? 'No matches' : 'No readable chats') +
                ' in ' +
                reply.scanned +
                (reply.scanned === 1 ? ' log' : ' logs') +
                suffix,
            )
            return
          }
          req = { op: 'more', ticket }
          if (count >= limit) {
            setMore(() => () => {
              if (!busy && live) {
                busy = true
                void run(req)
              }
            })
            setStatus(found + '. More to search' + suffix)
            return
          }
          setStatus(found + '. Searching… ' + reply.scanned + ' logs' + suffix)
        }
      } catch {
        fail('Chat search unavailable. Try again.')
      }
    }
    const timer = setTimeout(() => void run({ op: 'search', query: { text: term, scope, speaker, pane } }), 320)
    return () => {
      live = false
      clearTimeout(timer)
      stop(ticket)
    }
  }, [term, scope, speaker, pane, attempt])
  const hit = hits[chosen]
  const pending = !!term && (!status || status.startsWith('Searching') || status.includes('Searching…'))
  const provider = account ? 'Claude (' + account + ')' : 'Claude + Codex'
  return (
    <dialog
      ref={dialog}
      className="chat-search"
      aria-labelledby="chat-title"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        }
        if (e.key === 'f' && e.metaKey && !e.ctrlKey) {
          e.preventDefault()
          input.current?.select()
        }
      }}
      onClick={(e) => {
        if (e.target === dialog.current) close()
      }}
    >
      <div className="chat-box">
        <header className="chat-header silk">
          <h2 id="chat-title">Search chats</h2>
          <span>{provider}</span>
          <button type="button" aria-label="Close chat search" onClick={close}>
            Esc ×
          </button>
        </header>
        <div className="chat-tools">
          <input
            ref={input}
            type="search"
            value={text}
            spellCheck={false}
            maxLength={160}
            autoComplete="off"
            placeholder="Find a phrase in messages and replies…"
            aria-label="Search chat messages"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && retry) {
                restart((x) => x + 1)
                return
              }
              if (!hits.length || !['ArrowUp', 'ArrowDown', 'Enter'].includes(e.key)) return
              e.preventDefault()
              if (e.key === 'Enter') list.current?.querySelector<HTMLButtonElement>('[aria-current=true]')?.focus()
              else choose((i) => Math.min(hits.length - 1, Math.max(0, i + (e.key === 'ArrowUp' ? -1 : 1))))
            }}
          />
          <div className="chat-options silk">
            <div role="group" aria-label="Search scope">
              <button title={pane ? folder : 'No pane is open'} disabled={!pane} aria-pressed={scope === 'project'} onClick={() => setScope('project')}>
                This project
              </button>
              <button aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
                All projects
              </button>
            </div>
            <div role="group" aria-label="Who wrote it">
              {(['both', 'user', 'assistant'] as const).map((s, i) => (
                <button key={s} aria-pressed={speaker === s} onClick={() => setSpeaker(s)}>
                  {['Both', 'You', 'Agent'][i]}
                </button>
              ))}
            </div>
          </div>
          <LoginLine pane={pane} logins={logins} />
        </div>
        {hit && term ? (
          <div className="chat-content">
            <div
              className="chat-results"
              ref={list}
              aria-label="Matching messages"
              role="group"
              onKeyDown={(e) => {
                if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
                e.preventDefault()
                const n = Math.min(hits.length - 1, Math.max(0, chosen + (e.key === 'ArrowDown' ? 1 : -1)))
                choose(n)
                list.current?.querySelectorAll<HTMLButtonElement>('.chat-result')[n]?.focus()
              }}
            >
              {hits.map((h, i) => (
                <button
                  type="button"
                  key={i}
                  className="chat-result"
                  aria-current={i === chosen}
                  tabIndex={i === chosen ? 0 : -1}
                  onClick={() => choose(i)}
                >
                  <span className="chat-label silk">
                    <b>{h.project}</b> {h.provider}
                  </span>
                  <span className="chat-snippet">
                    <Match text={h.snippet} term={term} />
                  </span>
                  <span className="chat-time">
                    {who(h.role, h.provider)}, {stamp(h.at)}
                  </span>
                </button>
              ))}
              {more && (
                <button type="button" className="chat-more" onClick={more}>
                  Search older messages ↓
                </button>
              )}
            </div>
            <Preview key={chosen} hit={hit} term={term} />
          </div>
        ) : (
          <div className="chat-empty">
            <strong>{!term ? 'What do you remember?' : status || 'Searching…'}</strong>
            <p>
              {!term
                ? 'Try a few words from a question or an answer. Even closed chats are included if their logs are still here.'
                : pending
                  ? 'Looking through saved conversations on this Mac.'
                  : scope === 'project'
                    ? 'Try a shorter phrase or search all projects with this login.'
                    : 'Search looks for the words in order. Try a shorter phrase.'}
            </p>
          </div>
        )}
        <footer className="chat-footer silk">
          <span role="status">{status || 'Local only. No search history saved'}</span>
          {retry ? <button onClick={() => restart((x) => x + 1)}>Retry</button> : hit && <span>↑ ↓ Browse</span>}
        </footer>
      </div>
    </dialog>
  )
}

export const chatsRenderer: RendererFeature = {
  key: 'chats',
  useFeature({ snap, activeSession }) {
    const [open, setOpen] = useState<{ id: string; seed: string } | null>(null)
    const active = activeSession ?? snap.terminals.find((t) => t.id === snap.stage.active)
    // WITH NO PANE OPEN TOO: a chat just closed is looked for exactly then.
    const id = active?.id ?? ''
    useEffect(() => {
      setOpen(null)
    }, [id])
    if ((!active && snap.stage.active) || typeof window === 'undefined' || typeof api()?.searchChats !== 'function') return { keyHints: KEY_HINTS }
    const show = () =>
      setOpen({
        id,
        seed: document.querySelector<HTMLInputElement>('.rail-find-input')?.value.slice(0, 160) ?? '',
      })
    return {
      keyHints: KEY_HINTS,
      railHead: (
        <button
          className="rail-menu chat-launch"
          type="button"
          title="Search chats (⇧⌘F)"
          aria-label="Search chats"
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+Shift+F"
          onClick={show}
        >
          Chats
        </button>
      ),
      onKey(e) {
        if (e.metaKey && !e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'f') {
          e.preventDefault()
          show()
        }
      },
      overlay:
        open?.id === id ? (
          <Search
            pane={id}
            folder={active?.cwd ?? ''}
            account={activeSession?.account}
            seed={open.seed}
            close={() => setOpen(null)}
          />
        ) : null,
    }
  },
}
