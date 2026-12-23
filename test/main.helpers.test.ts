/** The host's helpers for reaching outside the app, against real sockets and processes. */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { sendExec, sendSocket } from '../src/main/inbox'
import { runCheckCommand } from '../src/main/check'
import { runPrelaunch } from '../src/main/launch'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hn-'))

describe('sendSocket', () => {
  it('delivers the lines to a listener, one per line, and reports success', async () => {
    const dir = tmp()
    const file = path.join(dir, 's.sock')
    const got = new Promise<string>((resolve) => {
      const server = net.createServer((c) => {
        let data = ''
        c.on('data', (d) => { data += d })
        c.on('end', () => { server.close(); resolve(data) })
      })
      server.listen(file)
    })
    await new Promise((r) => setTimeout(r, 30))
    await expect(sendSocket(file, ['{"a":1}', '{"b":2}'])).resolves.toBe(true)
    await expect(got).resolves.toBe('{"a":1}\n{"b":2}\n')
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('answers false when nobody is listening, and never throws', async () => {
    await expect(sendSocket('/tmp/harnes-no-such-socket.sock', ['x'])).resolves.toBe(false)
  })
})

describe('sendExec', () => {
  it('calls exit 0 delivered', async () => {
    await expect(sendExec('/usr/bin/true', [])).resolves.toBe(true)
  })
  it('calls a non-zero exit not delivered', async () => {
    await expect(sendExec('/usr/bin/false', [])).resolves.toBe(false)
  })
  it('calls a missing command not delivered', async () => {
    await expect(sendExec('/no/such/command', [])).resolves.toBe(false)
  })
})

describe('runCheckCommand', () => {
  const now = () => 42

  it('reports a pass with its output, in the given folder', async () => {
    const dir = fs.realpathSync(tmp())
    const r = await runCheckCommand(dir, 'pwd', now)
    expect(r).toMatchObject({ ok: true, at: 42, output: dir })
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('reports a failure with its exit code', async () => {
    const r = await runCheckCommand(os.tmpdir(), 'exit 3', now)
    expect(r).toMatchObject({ ok: false, code: 3 })
  })

  it('carries stderr, because that is where a failing test explains itself', async () => {
    const r = await runCheckCommand(os.tmpdir(), 'echo broken >&2; exit 1', now)
    expect(r.output).toContain('broken')
  })

  it('keeps only the tail of a long report', async () => {
    const r = await runCheckCommand(os.tmpdir(), "yes x | head -c 10000; echo END", now)
    expect(r.output.length).toBeLessThanOrEqual(2000)
    expect(r.output.endsWith('END')).toBe(true)
  })

  it('reports a folder that is gone instead of throwing', async () => {
    const r = await runCheckCommand('/no/such/folder', 'true', now)
    expect(r.ok).toBe(false)
  })
})

describe('runPrelaunch', () => {
  const log = () => ({ warn: vi.fn() })

  it('resolves quietly when the step works', async () => {
    const l = log()
    await runPrelaunch({ command: '/usr/bin/true', args: [] }, l)
    expect(l.warn).not.toHaveBeenCalled()
  })

  it('never fails the launch over a step that fails, and says so', async () => {
    const l = log()
    await expect(runPrelaunch({ command: '/usr/bin/false', args: [] }, l)).resolves.toBeUndefined()
    expect(l.warn).toHaveBeenCalledWith('prelaunch-failed', expect.objectContaining({ command: '/usr/bin/false' }))
  })

  it('survives a command that does not exist', async () => {
    const l = log()
    await expect(runPrelaunch({ command: '/no/such/command', args: [] }, l)).resolves.toBeUndefined()
    expect(l.warn).toHaveBeenCalled()
  })

  it('runs with the environment it was given', async () => {
    const dir = tmp()
    const file = path.join(dir, 'seen')
    await runPrelaunch({ command: '/bin/sh', args: ['-c', `printf %s "$MARK" > ${file}`] }, log(), { MARK: 'from-env' })
    expect(fs.readFileSync(file, 'utf8')).toBe('from-env')
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
