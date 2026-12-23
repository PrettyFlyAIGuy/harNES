/**
 * The part of ipcMain the handlers use. A handler file takes this rather than
 * importing Electron, so a test can register the handlers and call them.
 */

// The renderer is untrusted, so what arrives is whatever it sent; each handler
// says what it expects and checks anything that matters.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (event: unknown, ...args: any[]) => unknown

export interface IpcRouter {
  handle(channel: string, fn: Handler): void
  on(channel: string, fn: Handler): void
}
