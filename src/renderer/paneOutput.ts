/**
 * WHAT THE PANES PRINT, heard once for as long as the page lives and not only
 * while the board is drawn. The board can stop and be opened again in the same
 * page (components/WindowGuard): main goes on sending meanwhile, waits to be told
 * each piece was parsed, and says none of it twice. So the last handler stays on
 * until the next board brings its own.
 */
type Output = (id: string, chunk: string, print?: number) => void
type Exit = (id: string) => void

let output: Output | null = null
let exit: Exit | null = null

export function hearPanes(onOutput: Output, onExit: Exit): void {
  const first = output === null
  output = onOutput
  exit = onExit
  if (!first) return
  window.harnes.onOutput((id, chunk, print) => output!(id, chunk, print))
  window.harnes.onExit((id) => exit!(id))
  // From here on everything is heard. What went out while the page loaded is gone, and a pane must not wait to hear that it arrived.
  window.harnes.outputReady()
}
