/**
 * ONE PART OF THE WINDOW, that can fail without taking the rest with it. React
 * takes everything down to the nearest of these when something under it throws;
 * with none, one loop in one panel left the whole window blank.
 *
 * IT NEVER TRIES AGAIN BY ITSELF. Whatever failed is likely to fail again, so
 * going on is the person's press. What failed is in the log once a time, with
 * nothing a pane said in it. The panes run in main, and their terminals are kept
 * outside React (Stage), so neither notices.
 */
import { Component, Fragment, useSyncExternalStore, type ErrorInfo, type ReactNode } from 'react'
import { Breaker } from '../breaker'
import { rlog } from '../log'
import { dropStopped, errorForLog, noteStopped, onStopped, stoppedNotes } from '../stopped'

const RUNNING = 'Your panes keep running.'
/** Stopping this soon after RELOAD is the same trouble, and is said to be. */
export const AGAIN_MS = 10_000
export const stoppedWord = (sinceReloadMs: number | null): string => (sinceReloadMs !== null && sinceReloadMs < AGAIN_MS ? 'STOPPED AGAIN' : 'STOPPED')

export interface PartProps {
  /** For the log, and unique among the parts that can leave a note. */
  name: string
  /** What the person calls it: THE QUEST LOG. */
  what: string
  /**
   * What is left where it was:
   *  - `block`: a box that says so, with RELOAD THIS PART.
   *  - `bit`: only the button, for something the size of a word.
   *  - `gone`: nothing there; a note over the stage has the button.
   *  - `screen`: nothing; it closes itself (`onStopped`) and a note says so.
   */
  as?: 'block' | 'bit' | 'gone' | 'screen'
  /** The box's own class, so it takes the room the part had. */
  className?: string
  runs?: string
  onStopped?: () => void
  children?: ReactNode
}

/** Somebody pressed RELOAD: the button is gone, so the keyboard goes back to the pane. App says how. */
let reloaded = (): void => {}
export const onPartReloaded = (f: () => void): void => { reloaded = f }

export class Part extends Component<PartProps, { failed: boolean }> {
  override state = { failed: false }
  private reloadedAt: number | null = null
  private word = 'STOPPED'
  static getDerivedStateFromError(): { failed: boolean } { return { failed: true } }

  override componentDidCatch(e: unknown, info: ErrorInfo): void {
    const { name, what, as, runs = RUNNING, onStopped: close } = this.props
    const word = stoppedWord(this.reloadedAt === null ? null : performance.now() - this.reloadedAt)
    if (word !== this.word) {
      this.word = word
      this.forceUpdate()
    }
    rlog.error('part-stopped', { part: name, ...errorForLog(e), in: (info.componentStack ?? '').trim().split('\n').slice(0, 6).map((l) => l.trim().split(' (')[0]).join(' < ') })
    if (as === 'gone') noteStopped({ key: name, say: `${what} ${word}. ${runs}`, reload: this.reload })
    if (as === 'screen') {
      noteStopped({ key: name, say: `${what} STOPPED, so it was closed. ${runs}` })
      close?.()
    }
  }

  override componentWillUnmount(): void {
    if (this.state.failed && this.props.as === 'gone') dropStopped(this.props.name)
  }

  reload = (): void => {
    dropStopped(this.props.name)
    this.reloadedAt = performance.now()
    this.setState({ failed: false }, reloaded)
  }

  override render(): ReactNode {
    const { name, what, as = 'block', className = '', runs = RUNNING, children } = this.props
    if (!this.state.failed) return import.meta.env.MODE === 'breaktest' ? <><Breaker part={name} />{children}</> : children
    if (as === 'gone' || as === 'screen') return null
    if (as === 'bit') {
      return <button type="button" className="part-bit silk" title={`${what} ${this.word}. ${runs} Click to reload this part.`}
        onClick={(e) => { e.stopPropagation(); this.reload() }}>RELOAD</button>
    }
    return (
      <div className={`part-stopped ${className}`} role="status">
        <span className="part-say">{what} {this.word}. <span className="part-runs">{runs}</span></span>
        <button type="button" className="railbtn" onClick={this.reload}>RELOAD THIS PART</button>
      </div>
    )
  }
}

/** Something worked out while it is drawn, so that failing at it is the Part's around it and not its owner's. */
export const Draw = ({ it }: { it: () => ReactNode }) => <Fragment>{it()}</Fragment>

/** What stopped and left nothing in its place, over the stage. */
export function StoppedNotes() {
  const notes = useSyncExternalStore(onStopped, stoppedNotes)
  return notes.length === 0 ? null : (
    <div className="drop-notes part-notes">
      {notes.map((n) => (
        <div key={n.key} className="cast-note drop-note" role="status">
          <span className="cast-note-say">{n.say}</span>
          <span className="drop-note-acts">
            <button type="button" className="railbtn" onClick={() => { n.reload ? n.reload() : dropStopped(n.key); reloaded() }}>{n.reload ? 'RELOAD THIS PART' : 'OK'}</button>
          </span>
        </div>
      ))}
    </div>
  )
}
