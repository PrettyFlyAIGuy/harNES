import React from 'react'
import { createRoot } from 'react-dom/client'
// IN THIS ORDER, so the cascade is: the faces, the terminal's, the host's, then each
// feature's, which App pulls in. Vite emits CSS in import order.
import './fonts/fonts.css'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { App } from './App'
import { getTerminal } from './components/Stage'
import { WindowGuard } from './components/WindowGuard'
import { RENDERER_FEATURES } from '../features/renderer'
import { installRendererLogging } from './log'
import { takeOverTitles } from './titles'

// Armed before React mounts: a crash during the first render is the one there
// would otherwise be no record of.
installRendererLogging()
// Before anything is drawn: harNES's own tooltip has every title, the Mac's has none.
takeOverTitles(Element.prototype, HTMLElement)

// For the test build only (renderer/breaker): a pane's whole history, to count its lines.
if (import.meta.env.MODE === 'breaktest') {
  Object.assign(window, { historyOf: (id: string) => {
    const b = getTerminal(id)?.buffer.normal
    return b ? Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? '') : null
  } })
}

const host = document.getElementById('root')
if (host) createRoot(host).render(<React.StrictMode><WindowGuard features={RENDERER_FEATURES.map((f) => f.key)}>{(n) => <App key={n} />}</WindowGuard></React.StrictMode>)
