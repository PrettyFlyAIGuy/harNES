import { describe, it, expect } from 'vitest'
import {
  parseListeners,
  parseProcessTable,
  ownerOf,
  assignPorts,
  toolLabel,
  roleFromProbe,
  descendantsOf,
  panePids,
  EPHEMERAL_PORT_MIN,
  portStopPress,
} from '@core/ports'

/** A table from (pid, ppid, pgid, command) rows. */
const table = (...rows: Array<[number, number, number, string]>) =>
  parseProcessTable(rows.map(([pid, ppid, pgid, cmd]) => `${pid} ${ppid} ${pgid} ${cmd}`))

describe('parseListeners - lsof field mode', () => {
  it('reads pid, name and port from the p/c/n lines', () => {
    const out = parseListeners(['p100', 'cnode', 'f20', 'n127.0.0.1:3000', 'p200', 'cpython3', 'f5', 'n*:8000'])
    expect(out).toEqual([
      { pid: 100, command: 'node', port: 3000 },
      { pid: 200, command: 'python3', port: 8000 },
    ])
  })

  /**
   * THE DUPLICATE. A server binding `*:3000` holds an IPv4 socket and an IPv6
   * socket - two fds, two `n` lines, one port. Printing both is the bug this pins.
   */
  it('collapses the IPv4 and IPv6 sockets of one bind into one listener', () => {
    const out = parseListeners(['p100', 'cnode', 'f20', 'n*:3000', 'f21', 'n*:3000', 'f22', 'n[::1]:3000'])
    expect(out).toEqual([{ pid: 100, command: 'node', port: 3000 }])
  })

  it('ignores lines it cannot place', () => {
    expect(parseListeners(['n*:3000', 'junk', 'pabc', 'n*:99999'])).toEqual([])
  })
})

describe('ownerOf - which pane a process belongs to', () => {
  const shells = new Map<number, string>([[10, 'pane-a'], [20, 'pane-b']])

  it('walks up the parents to the shell', () => {
    const t = table([10, 1, 10, 'zsh'], [11, 10, 11, 'node vite'], [12, 11, 11, 'node worker'])
    expect(ownerOf(12, shells, t)).toBe('pane-a')
  })

  it('finds a disowned server by its process group', () => {
    // Reparented to launchd (ppid 1), but still in the shell's group.
    const t = table([10, 1, 10, 'zsh'], [30, 1, 10, 'node server.js'])
    expect(ownerOf(30, shells, t)).toBe('pane-a')
  })

  it('answers null for a process no pane owns', () => {
    const t = table([10, 1, 10, 'zsh'], [500, 1, 500, 'ControlCenter'])
    expect(ownerOf(500, shells, t)).toBeNull()
  })
})

describe('panePids - what the port scan asks lsof about', () => {
  const shells = new Map<number, string>([[10, 'pane-a'], [20, 'pane-b']])

  it('takes every pane process, disowned ones included, and nothing else', () => {
    const t = table(
      [10, 1, 10, 'zsh'], [11, 10, 11, 'node vite'], [12, 11, 11, 'node worker'],
      [20, 1, 20, 'zsh'], [30, 1, 10, 'node server.js'],
      [500, 1, 500, 'ControlCenter'], [501, 500, 500, 'helper'],
    )
    expect(panePids(shells, t)).toEqual([10, 11, 12, 20, 30])
  })

  it('agrees with assignPorts: a listener outside the set is one no pane owns', () => {
    const t = table([10, 1, 10, 'zsh'], [11, 10, 11, 'node vite'], [500, 1, 500, 'ControlCenter'])
    const pids = new Set(panePids(shells, t))
    const all = [{ pid: 11, command: 'node', port: 5173 }, { pid: 500, command: 'ControlCe', port: 7000 }]
    expect(assignPorts(all.filter((l) => pids.has(l.pid)), shells, t)).toEqual(assignPorts(all, shells, t))
  })
})

describe('assignPorts - one port, one pane, once', () => {
  const shells = new Map<number, string>([[10, 'pane-a'], [20, 'pane-b']])

  it('groups a pane\'s ports in ascending order', () => {
    const t = table([10, 1, 10, 'zsh'], [11, 10, 11, 'node /app/node_modules/.bin/vite'], [12, 10, 12, 'uvicorn main:app'])
    const out = assignPorts(
      [{ pid: 12, command: 'python3', port: 8000 }, { pid: 11, command: 'node', port: 5173 }],
      shells, t,
    )
    expect(out.get('pane-a')?.map((p) => [p.port, p.label])).toEqual([[5173, 'vite'], [8000, 'uvicorn']])
  })

  /**
   * THE OTHER DUPLICATE. Next.js forks a worker that inherits the listening
   * socket, so lsof reports 3000 under two pids. One port, so one entry, with
   * both pids behind it - which is also what a kill has to reach.
   */
  it('merges a port held by two processes into one entry', () => {
    const t = table([10, 1, 10, 'zsh'], [11, 10, 11, 'next-server'], [12, 11, 11, 'next-server worker'])
    const out = assignPorts(
      [{ pid: 11, command: 'node', port: 3000 }, { pid: 12, command: 'node', port: 3000 }],
      shells, t,
    )
    expect(out.get('pane-a')).toEqual([{ port: 3000, pids: [11, 12], label: 'next', role: null }])
  })

  it('drops ephemeral ports and ports nobody on the board owns', () => {
    const t = table([10, 1, 10, 'zsh'], [11, 10, 11, 'node vite'], [900, 1, 900, 'Discord'])
    const out = assignPorts(
      [
        { pid: 11, command: 'node', port: 5173 },
        { pid: 11, command: 'node', port: EPHEMERAL_PORT_MIN + 3 },
        { pid: 900, command: 'Discord', port: 6463 },
      ],
      shells, t,
    )
    expect(out.get('pane-a')?.map((p) => p.port)).toEqual([5173])
    expect(out.size).toBe(1)
  })
})

describe('toolLabel - the tool, not the runtime', () => {
  it('names the tool inside a node_modules path', () => {
    expect(toolLabel('node /Users/me/app/node_modules/.bin/vite --port 5173')).toBe('vite')
    expect(toolLabel('node /Users/me/app/node_modules/next/dist/bin/next dev')).toBe('next')
  })

  it('names python servers', () => {
    expect(toolLabel('/usr/bin/python3 -m uvicorn main:app --reload')).toBe('uvicorn')
    expect(toolLabel('python manage.py runserver')).toBe('django')
  })

  it('falls back to the script a bare runtime is running', () => {
    expect(toolLabel('node server.js')).toBe('server')
    expect(toolLabel('python3 api.py')).toBe('api')
  })

  it('names the package when the script is boilerplate', () => {
    expect(toolLabel('node /opt/homebrew/lib/node_modules/@anthropic-ai/claude-code/cli.js')).toBe('claude-code')
    expect(toolLabel('node /app/node_modules/some-server/dist/index.js')).toBe('some-server')
  })

  it('does not fire on a directory that merely contains a tool name', () => {
    expect(toolLabel('node /srv/nextcloud/app.js')).toBe('app')
  })
})

describe('roleFromProbe', () => {
  it('calls HTML the front and anything else HTTP the back', () => {
    expect(roleFromProbe({ http: true, contentType: 'text/html; charset=utf-8' })).toBe('front')
    expect(roleFromProbe({ http: true, contentType: 'application/json' })).toBe('back')
    expect(roleFromProbe({ http: true, contentType: null })).toBe('back')
  })

  it('calls a port that does not speak HTTP a service', () => {
    expect(roleFromProbe({ http: false, contentType: null })).toBe('service')
  })
})

describe('descendantsOf', () => {
  it('lists the whole tree under a shell, root excluded', () => {
    const t = table([10, 1, 10, 'zsh'], [11, 10, 11, 'claude'], [12, 11, 11, 'node vite'], [13, 12, 11, 'esbuild'], [99, 1, 99, 'other'])
    expect(descendantsOf(10, t)).toEqual([11, 12, 13])
  })
})

describe('portStopPress: stopping a server takes two presses', () => {
  it('arms on the first press and does not stop', () => {
    expect(portStopPress(null, 5173)).toEqual({ armed: 5173, stop: false })
  })
  it('stops on the second press of the same port', () => {
    expect(portStopPress(5173, 5173)).toEqual({ armed: null, stop: true })
  })
  it('a press on another port re-arms on that one instead', () => {
    expect(portStopPress(5173, 3000)).toEqual({ armed: 3000, stop: false })
  })
})
