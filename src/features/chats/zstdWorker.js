// Runs in its own thread, as text: see zstd.ts, which puts fzstd's `Decompress`
// and the limits in scope above this. Plain CommonJS, because nothing compiles it.
//
// fzstd decodes. This walks the frame around it, block by block, so that one
// step is never more than 128 KB of output, a stated size is held to, and a
// damaged file ends in an error rather than in half an answer.
const { parentPort, workerData } = require('node:worker_threads')
const fs = require('node:fs')
const beat = new Int32Array(workerData.beat)
const DONE = Symbol('enough')

/** Calls `onText` with each decoded piece. Throws on anything not whole. */
function decode(file, onText) {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  const fd = fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) throw new Error('not a file')
    let buf = Buffer.alloc(0)
    let at = 0
    const have = (n) => {
      if (buf.length - at >= n) return true
      const next = Buffer.allocUnsafe(Math.max(n, CHUNK))
      let len = buf.copy(next, 0, at)
      while (len < n) {
        const got = fs.readSync(fd, next, len, next.length - len, null)
        if (!got) break
        len += got
      }
      buf = next.subarray(0, len)
      at = 0
      return len >= n
    }
    // fzstd may hold on to what it is given, so it always gets a copy.
    const take = (n) => {
      if (!have(n)) throw new Error('cut short')
      return new Uint8Array(buf.subarray(at, (at += n)))
    }

    have(18)
    if (buf.length < 6 || buf.readUInt32LE(0) !== 0xfd2fb528) throw new Error('not zstd')
    const flags = buf[4]
    const single = (flags >> 5) & 1
    if (flags & 0b1011) throw new Error('unsupported frame')
    const sizeBytes = flags >> 6 ? 1 << (flags >> 6) : single
    const headBytes = 6 - single + sizeBytes
    if (buf.length < headBytes) throw new Error('cut short')
    let size = null
    if (sizeBytes) {
      size = sizeBytes === 8 ? Number(buf.readBigUInt64LE(headBytes - 8)) : buf.readUIntLE(headBytes - sizeBytes, sizeBytes)
      if (sizeBytes === 2) size += 256
    }
    const base = 2 ** (10 + (buf[5] >> 3))
    const window = single ? size : base + (base / 8) * (buf[5] & 7)
    const limit = Math.min(MAX_OUTPUT, 64 * 1024 * 1024 + stat.size * MAX_RATIO)
    if (window > MAX_WINDOW || size > limit) throw new Error('too large')

    let total = 0
    const stream = new Decompress((piece) => {
      total += piece.length
      if (total > (size ?? limit)) throw new Error('larger than stated')
      if (piece.length) onText(Buffer.from(piece.buffer, piece.byteOffset, piece.length))
    })
    stream.push(take(headBytes), false)
    for (let last = 0; !last; ) {
      if (!have(3)) throw new Error('cut short')
      const head = buf.readUIntLE(at, 3)
      last = head & 1
      const type = (head >> 1) & 3
      const length = head >> 3
      if (length > 128 * 1024 || type === 3) throw new Error('bad block')
      Atomics.add(beat, 0, 1)
      stream.push(take(3 + (type === 1 ? 1 : length) + (last && flags & 4 ? 4 : 0)), !!last)
    }
    if (have(1) || (size !== null && total !== size)) throw new Error('not the stated size')
  } finally {
    fs.closeSync(fd)
  }
}

/** The first record, cut down to what decides whether this is the user's chat. */
function readHead(file) {
  const parts = []
  let length = 0
  let line = null
  try {
    decode(file, (piece) => {
      const nl = piece.indexOf(10)
      parts.push(nl < 0 ? piece : piece.subarray(0, nl))
      length += parts.at(-1).length
      if (nl < 0 && length <= CHUNK) return
      if (length <= CHUNK) line = Buffer.concat(parts)
      throw DONE
    })
    line = Buffer.concat(parts)
  } catch (err) {
    if (err !== DONE) return { error: true }
  }
  // Too long to read whole: its start may still name another folder.
  if (!line) return { start: Buffer.concat(parts).toString('utf8', 0, 16 * 1024) }
  try {
    const { type, payload } = JSON.parse(line.toString('utf8'))
    const { cwd, parent_thread_id, source, thread_source, originator } = payload ?? {}
    return { meta: { type, payload: { cwd, parent_thread_id, source, thread_source, originator } } }
  } catch {
    return { error: true }
  }
}

const MARKS = ['"user_message"', '"agent_message"', '"output_text"'].map((s) => Buffer.from(s))
let lines = []

/** Keeps the records that hold chat, for `older` to hand over from the end. */
function readBody(file) {
  lines = []
  let kept = 0
  let skipped = 0
  let carry = []
  let length = 0
  const end = (part) => {
    length += part.length
    if (length > MAX_LINE) skipped++
    else if (length) {
      const line = carry.length ? Buffer.concat([...carry, part]) : part
      if (MARKS.some((m) => line.includes(m))) {
        kept += line.length
        if (kept > MAX_KEPT) throw new Error('too much chat')
        lines.push(Buffer.from(line))
      }
    }
    carry = []
    length = 0
  }
  try {
    decode(file, (piece) => {
      let from = 0
      for (let nl; (nl = piece.indexOf(10, from)) >= 0; from = nl + 1) end(piece.subarray(from, nl))
      const rest = piece.subarray(from)
      length += rest.length
      if (length > MAX_LINE) carry = []
      else if (rest.length) carry.push(rest)
    })
    end(Buffer.alloc(0))
    return { skipped }
  } catch {
    lines = []
    return { error: true }
  }
}

function older() {
  const out = []
  for (let size = 0; lines.length && size < CHUNK; ) {
    const line = lines.pop()
    size += line.length
    out.push(line.toString('utf8'))
  }
  return out
}

parentPort.on('message', ({ op, files }) => {
  parentPort.postMessage(op === 'heads' ? files.map(readHead) : op === 'body' ? readBody(files[0]) : older())
})
