/** One entry of a person's JSON file, and not a character more (core/jsonEdit). */
import { readJsonObject, setJsonEntry } from '@core/jsonEdit'

const mine = { type: 'command', command: '/a/b c/"x".sh' }
/** What is left when the entry is taken out again must be what was there. */
const set = (t: string) => setJsonEntry(t, 'statusLine', mine)!

it('a new entry goes last, in the file\'s own indent, and every other character stays', () => {
  const was = '{\n    "model":   "opus",\n    "zeta": [1,2,\n      3],\n    "alpha": { "x": 1e400, "y": 12345678901234567890 }\n}\n'
  const now = set(was)
  expect(now.startsWith(was.slice(0, was.lastIndexOf('}') - 1))).toBe(true)
  expect(now).toBe(was.replace(/\n\}\n$/, `,\n    "statusLine": {\n        "type": "command",\n        "command": ${JSON.stringify(mine.command)}\n    }\n}\n`))
})
it('an old entry is replaced where it stands', () => {
  const now = set('{\n  "a": 1,\n  "statusLine": {\n    "type": "command",\n    "command": "old"\n  },\n  "b": "}, \\" {"\n}')
  expect(Object.keys(readJsonObject(now)!)).toEqual(['a', 'statusLine', 'b'])
  expect(now).toMatch(/^\{\n {2}"a": 1,\n {2}"statusLine": \{\n {4}"type"/)
  expect(now.endsWith(',\n  "b": "}, \\" {"\n}')).toBe(true)
})
it('comments, tabs, Windows line ends and a byte order mark all stay', () => {
  const was = '\uFEFF{\r\n\t// keep "me": {\r\n\t"a": 1, /* and, me } */\r\n\t"url": "http://x" // last\r\n}\r\n'
  const now = set(was)
  for (const s of ['\uFEFF{\r\n\t// keep "me": {\r\n', '/* and, me } */', '// last\r\n}\r\n']) expect(now).toContain(s)
  expect(now.replace(/\r\n/g, '')).not.toMatch(/\n/)
  expect(readJsonObject(now)).toEqual({ a: 1, url: 'http://x', statusLine: mine })
})
it('one line stays one line, and an empty object works', () => {
  expect(set('{"a":[{"b":"]"}],"c":null}')).toBe(`{"a":[{"b":"]"}],"c":null, "statusLine": ${JSON.stringify(mine)}}`)
  for (const t of ['{}', '{ }', '{\n}', ' {\n  // nothing yet\n}\n']) expect(readJsonObject(set(t)), t).toEqual({ statusLine: mine })
  expect(set(' {\n  // nothing yet\n}\n')).toContain('// nothing yet')
})
it('an entry written twice: the one that counts is changed', () => {
  expect(readJsonObject(set('{"statusLine": 1, "a": 2, "statusLine": 3}'))).toEqual({ statusLine: mine, a: 2 })
})
it('anything that is not an object is refused', () => {
  for (const t of ['', ' ', '[]', 'null', '1', '{"a":1', '{"a":1,}', '{ "a": 1 /* open }', '{"a":1}}', 'nonsense']) {
    expect(readJsonObject(t), t).toBeNull()
    expect(setJsonEntry(t, 'statusLine', mine), t).toBeNull()
  }
})
it('many shapes: read back, it is the same with the entry added', () => {
  let seed = 7
  const r = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
  const value = (d: number): unknown => { const k = r(d > 2 ? 4 : 6); return k === 0 ? r(1000) - 500 : k === 1 ? ['a"b', '\\', '{[,]}', '// no', '/* no */', '\u65e5'][r(6)] : k === 2 ? r(2) === 1 : k === 3 ? null : k === 4 ? Array.from({ length: r(4) }, () => value(d + 1)) : object(d + 1) }
  const object = (d: number): Record<string, unknown> => Object.fromEntries(Array.from({ length: r(5) }, () => [['a', 'b"', 'statusLine', 'x y', '{', '//'][r(6)]!, value(d)]))
  for (let i = 0; i < 2000; i++) {
    const o = object(0)
    const was = JSON.stringify(o, null, [undefined, 2, 4, '\t'][r(4)])
    expect(readJsonObject(set(was)), was).toEqual({ ...o, statusLine: mine })
  }
})
