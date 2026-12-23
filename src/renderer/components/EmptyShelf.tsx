/**
 * LOAD WITH NO PROJECTS AT ALL: the two ways to start, as two cartridges, and not
 * one LOAD FOLDER on an empty tray. The same two the intro offers.
 */

import { NBSP } from '@core/gap'

const PROMPT = [[12, 6], [13.4, 7.4], [14.8, 8.8], [13.4, 10.2], [12, 11.6]] as const

function BigCart({ term, on }: { term: boolean; on: boolean }) {
  const [face, lit, dim] = term ? (on ? ['#5c5c68', '#8c8c98', '#3a3a44'] : ['#3c3c46', '#5c5c68', '#26262c'])
    : on ? ['#d8d8d8', '#f8f8f8', '#a8a8a8'] : ['#8a8a8a', '#a8a8a8', '#6c6c6c']
  return (
    <svg viewBox="0 0 26 32" aria-hidden="true" style={{ shapeRendering: 'crispEdges', display: 'block' }}>
      <path fill={face} d="M0 24h26v8H0zM2 2h22v22H2zM3 1h20v1H3z" />
      <path fill={lit} d="M0 24h26v1H0zM3 1h20v1H3zM2 2h1v22H2z" />
      <path fill={dim} d="M0 31h26v1H0zM23 2h1v22h-1zM4 4h5v2H4zM4 7h5v2H4zM4 10h5v2H4zM4 13h5v2H4zM4 16h5v2H4zM4 19h5v2H4z" />
      <path fill="#3c3c3c" d="M7 27h12v3H7z" />
      {/* A blank label for the project to come; a prompt for the terminal. */}
      <path fill={term ? '#101010' : '#f8ecc0'} d={term ? 'M11 3h11v15H11z' : 'M11 3h11v20H11z'} />
      {term && (
        <g fill="#58d854">
          <rect x="11" y="3" width="11" height="1" />
          {PROMPT.map(([x, y]) => <rect key={y} x={x} y={y} width="1.4" height="1.4" />)}
          <rect x="17" y="11.6" width="4" height="1.4" />
        </g>
      )}
    </svg>
  )
}

/** `at`: 0 the project, 1 the terminal. One press is enough on either. */
export function EmptyShelf({ at, onBrowse, onTerminal }: { at: 0 | 1; onBrowse(): void; onTerminal(): void }) {
  return (
    <div className="shelf-none">
      <button type="button" className={at === 0 ? 'on' : ''} onClick={onBrowse}>
        <BigCart term={false} on={at === 0} />
        <b>A PROJECT</b>
        <span>Pick a folder.<br />Your agent works in{NBSP}it.</span>
      </button>
      <button type="button" className={at === 1 ? 'on' : ''} onClick={onTerminal}>
        <BigCart term on={at === 1} />
        <b>JUST A TERMINAL</b>
        <span>A plain terminal in your home folder. No{NBSP}agent.</span>
      </button>
    </div>
  )
}
