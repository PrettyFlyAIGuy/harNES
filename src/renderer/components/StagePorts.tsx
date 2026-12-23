/**
 * THE PORTS ON A PANE'S LEDGER, in the three forms the one-row ledger draws
 * them in (see core/ledgerFit): full chips, short chips (no tool name), and one
 * PORTS n ▾ menu button that lists them. Each port opens on its number and
 * stops on its ✕, which takes two presses in every form.
 */

import { useEffect, useRef, useState } from 'react'
import { roleLabel, type PortInfo } from '@core/ports'

/** `FRONT 8889 LADLE`: everything the full chip says, for a tooltip or a menu row. */
export function portText(p: PortInfo): string {
  return [p.role ? roleLabel(p.role) : '', String(p.port), p.label ?? ''].filter(Boolean).join(' ')
}

/** What the open half of a chip prints. Short leaves the tool name out. */
function PortFace({ port: p, short }: { port: PortInfo; short: boolean }) {
  return (
    <>
      {p.role ? <span className="port-role">{roleLabel(p.role)}</span> : null}
      <span className="port-num">{p.port}</span>
      {p.label && !short ? <span className="port-tool">{p.label}</span> : null}
    </>
  )
}

function killTitle(port: number, armed: boolean): string {
  return armed ? `Press again to stop the server on ${port}` : `Stop the server on ${port} (press twice)`
}

/**
 * ONE PORT CHIP: open on the number, stop on the ✕ - which takes two presses.
 *
 * The ✕ looked like it dismissed the chip and it killed the server on the first
 * click. Armed, it says which port it is about to stop, in the danger colour,
 * and the number stays on the chip so there is no doubt which one. Leaving the
 * button (blur) or waiting PORT_ARM_MS disarms it.
 */
export function PortChip({
  port: p,
  armed,
  short = false,
  onStop,
  onDisarm,
}: {
  port: PortInfo
  armed: boolean
  /** Without the tool name; the tooltip still carries all of it. */
  short?: boolean
  onStop: () => void
  onDisarm: () => void
}) {
  return (
    <span className={`port ${p.role ?? 'unknown'}${armed ? ' armed' : ''}`}>
      <button
        type="button"
        className="port-open"
        title={`${portText(p)}\nOpen http://localhost:${p.port}`}
        onClick={() => void window.harnes.openPort(p.port)}
      >
        <PortFace port={p} short={short} />
      </button>
      <button
        type="button"
        className={`port-kill${armed ? ' armed' : ''}`}
        title={killTitle(p.port, armed)}
        aria-label={armed ? `Confirm: stop the server on ${p.port}` : `Stop the server on ${p.port}`}
        onClick={onStop}
        onBlur={armed ? onDisarm : undefined}
      >
        {armed ? `STOP ${p.port}?` : '✕'}
      </button>
    </span>
  )
}

/** `PORTS 2 ▾`, the label the folded form prints. */
export function portsMenuLabel(n: number): string {
  return `PORTS ${n} ▾`
}

/**
 * PORTS n ▾: the folded form, a framed menu button like the rail's GROUPS ▾
 * (.rail-menu, docs/DESIGN-SYSTEM.md §8.2). Its list has one row per port,
 * each a full chip - open on the left, ✕ on the right, two presses to stop.
 */
export function PortsMenu({
  ports,
  armedPort,
  onStop,
  onDisarm,
}: {
  ports: PortInfo[]
  armedPort: number | null
  onStop: (port: number) => void
  onDisarm: (port: number) => void
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])
  // THE KEYBOARD LANDS IN THE LIST, on the first port.
  useEffect(() => {
    if (open) list.current?.querySelector<HTMLElement>('button')?.focus()
  }, [open])
  // The last port stopped: nothing left to list.
  useEffect(() => {
    if (ports.length === 0) setOpen(false)
  }, [ports.length])

  return (
    <span className="ports-menu" ref={box}>
      <button
        ref={button}
        type="button"
        className="rail-menu silk ports-menu-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        title={ports.map(portText).join('\n')}
        onClick={() => setOpen((o) => !o)}
      >
        {portsMenuLabel(ports.length)}
      </button>
      {open ? (
        <div
          ref={list}
          className="ports-menu-list"
          role="menu"
          aria-label="Ports"
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return
            e.preventDefault()
            e.stopPropagation()
            setOpen(false)
            button.current?.focus()
          }}
        >
          {ports.map((p) => (
            <PortChip
              key={p.port}
              port={p}
              armed={armedPort === p.port}
              onStop={() => onStop(p.port)}
              onDisarm={() => onDisarm(p.port)}
            />
          ))}
        </div>
      ) : null}
    </span>
  )
}

/** 'none': the ledger's last resort (core/ledgerFit NO_PORTS), so EJECT is never pushed off. */
export type PortsMode = 'full' | 'short' | 'menu' | 'none'

/** The ports group as the ledger's level asks for it. Nothing with no ports. */
export function StagePorts({
  ports,
  mode,
  armedPort,
  onStop,
  onDisarm,
}: {
  ports: PortInfo[]
  mode: PortsMode
  armedPort: number | null
  onStop: (port: number) => void
  onDisarm: (port: number) => void
}) {
  if (ports.length === 0 || mode === 'none') return null
  if (mode === 'menu') {
    return (
      <span className="stage-ports" data-ledger="ports">
        <PortsMenu ports={ports} armedPort={armedPort} onStop={onStop} onDisarm={onDisarm} />
      </span>
    )
  }
  return (
    <span className="stage-ports" data-ledger="ports">
      <span className="ledger-label">PORTS</span>
      {ports.map((p) => (
        <PortChip
          key={p.port}
          port={p}
          armed={armedPort === p.port}
          short={mode === 'short'}
          onStop={() => onStop(p.port)}
          onDisarm={() => onDisarm(p.port)}
        />
      ))}
    </span>
  )
}

/**
 * THE THREE FORMS, DRAWN UNSEEN, so the ledger knows what each would cost
 * before it chooses one. Plain spans in the chips' own classes - nothing here
 * can take focus or a click - out of the row's flow and invisible.
 */
export function PortsMeasure({ ports, armedPort }: { ports: PortInfo[]; armedPort: number | null }) {
  if (ports.length === 0) return null
  const chips = (short: boolean) =>
    ports.map((p) => (
      <span key={p.port} className={`port ${p.role ?? 'unknown'}${armedPort === p.port ? ' armed' : ''}`}>
        <span className="port-open">
          <PortFace port={p} short={short} />
        </span>
        <span className={`port-kill${armedPort === p.port ? ' armed' : ''}`}>{armedPort === p.port ? `STOP ${p.port}?` : '✕'}</span>
      </span>
    ))
  return (
    <>
      <span className="stage-ports" data-measure="ports-full">
        <span className="ledger-label">PORTS</span>
        {chips(false)}
      </span>
      <span className="stage-ports" data-measure="ports-short">
        <span className="ledger-label">PORTS</span>
        {chips(true)}
      </span>
      <span className="stage-ports" data-measure="ports-menu">
        <span className="ports-menu">
          <span className="rail-menu silk ports-menu-btn">{portsMenuLabel(ports.length)}</span>
        </span>
      </span>
    </>
  )
}
