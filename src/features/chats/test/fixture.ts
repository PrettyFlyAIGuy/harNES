import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

/** The rows inside codex-long.jsonl.zst: invented, 2.7 MB as text, compressed
 * the way Codex does it (`zstd -3 --no-check`), so it crosses many blocks. */
export const longRows: unknown[] = [
  { type: 'session_meta', payload: { cwd: '/work/a-b', source: 'cli' } },
  ...Array.from({ length: 9000 }, (_, i) =>
    i % 300 === 0
      ? {
          type: 'event_msg',
          payload: {
            type: i % 600 ? 'agent_message' : 'user_message',
            message: `Turn ${i}: the lantern café 🐦 is number ${(i * 7919) % 1009}`,
          },
        }
      : {
          type: 'response_item',
          payload: {
            type: 'function_call_output',
            output: `row ${i} ${'lorem ipsum dolor '.repeat(12)}${(i * 7919) % 10007}`,
          },
        },
  ),
]
export const longZst = () => fs.readFileSync(fileURLToPath(new URL('./codex-long.jsonl.zst', import.meta.url)))

const MAGIC = [0x28, 0xb5, 0x2f, 0xfd]
const header = (size: number, window = 0x58) => {
  const b = Buffer.alloc(10)
  b.set([...MAGIC, 0x80, window])
  b.writeUInt32LE(size, 6)
  return b
}
const block = (type: number, size: number, last: boolean) => {
  const b = Buffer.alloc(3)
  b.writeUIntLE((size << 3) | (type << 1) | Number(last), 0, 3)
  return b
}

/** A valid zstd frame of stored blocks. Node 20 and early 22 have no encoder. */
export function zst(data: Buffer | string, declared?: number): Buffer {
  const body = Buffer.from(data)
  const out = [header(declared ?? body.length)]
  for (let i = 0; i === 0 || i < body.length; i += 131072) {
    const part = body.subarray(i, i + 131072)
    out.push(block(0, part.length, i + 131072 >= body.length), part)
  }
  return Buffer.concat(out)
}

/** `count` blocks of 128 KB from four bytes each. */
export function bomb(count: number, declared = count * 131072): Buffer {
  const one = Buffer.concat([block(1, 131072, false), Buffer.from('x')])
  return Buffer.concat([header(declared), ...Array<Buffer>(count - 1).fill(one), block(1, 131072, true), Buffer.from('x')])
}
