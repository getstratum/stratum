/**
 * lib/png.js — reads and writes PNG with node:zlib alone, for the brand's
 * logos (ADR-0031): a logo exported with wide transparent margins is shown
 * small wherever a height bounds it, so Marca trims them (trimTransparent).
 *
 * Reads every non-interlaced PNG: gray, RGB, palette (with tRNS), gray and
 * alpha, RGBA; 1, 2, 4, 8 and 16 bits. Writes RGBA, 8 bits. An interlaced
 * one is not read (null), and is kept as it came.
 */

import { inflateSync, deflateSync, crc32 } from 'node:zlib'

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }
const MAX_PIXELS = 4096 * 4096

function paeth(a, b, c) {
  const p = a + b - c
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** The pixels as RGBA, 8 bits: { width, height, data }; null when it cannot. */
export function decodePng(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(SIG)) return null
  let ihdr = null, plte = null, trns = null
  const idat = []
  for (let i = 8; i + 8 <= buf.length;) {
    const len = buf.readUInt32BE(i)
    const type = buf.toString('latin1', i + 4, i + 8)
    const body = buf.subarray(i + 8, i + 8 + len)
    if (type === 'IHDR') ihdr = body
    else if (type === 'PLTE') plte = body
    else if (type === 'tRNS') trns = body
    else if (type === 'IDAT') idat.push(body)
    else if (type === 'IEND') break
    i += 12 + len
  }
  if (!ihdr || ihdr.length < 13 || !idat.length) return null
  const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4)
  const depth = ihdr[8], type = ihdr[9], interlace = ihdr[12]
  const ch = CHANNELS[type]
  if (!ch || interlace !== 0 || !width || !height || width * height > MAX_PIXELS) return null
  if (![1, 2, 4, 8, 16].includes(depth) || (depth < 8 && ![0, 3].includes(type)) || (depth === 16 && type === 3)) return null
  if (type === 3 && !plte) return null

  let raw
  try { raw = inflateSync(Buffer.concat(idat)) } catch { return null }
  const bitsPerPixel = ch * depth
  const stride = Math.ceil((width * bitsPerPixel) / 8)
  const bpp = Math.max(1, bitsPerPixel >> 3) // bytes back for the filters
  if (raw.length < height * (stride + 1)) return null
  const rows = Buffer.alloc(height * stride)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)]
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    const row = rows.subarray(y * stride, (y + 1) * stride)
    const up = y ? rows.subarray((y - 1) * stride, y * stride) : null
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? row[x - bpp] : 0
      const b = up ? up[x] : 0
      const c = up && x >= bpp ? up[x - bpp] : 0
      const v = src[x]
      row[x] = (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : f === 4 ? v + paeth(a, b, c) : v) & 0xff
    }
  }

  // One sample: 8 bits, whatever the depth.
  const sample = (row, i) => {
    if (depth === 8) return row[i]
    if (depth === 16) return row[i * 2]
    const per = 8 / depth
    const byte = row[Math.floor(i / per)]
    const shift = 8 - depth * ((i % per) + 1)
    return (byte >> shift) & ((1 << depth) - 1)
  }
  const scale = depth < 8 && type === 0 ? 255 / ((1 << depth) - 1) : 1
  // tRNS for gray and RGB: the one color that is transparent (16-bit values).
  const key = trns && type === 0 ? [trns.readUInt16BE(0)] : trns && type === 2 && trns.length >= 6 ? [trns.readUInt16BE(0), trns.readUInt16BE(2), trns.readUInt16BE(4)] : null
  const raw16 = (row, i) => (depth === 16 ? row.readUInt16BE(i * 2) : sample(row, i))

  const data = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y++) {
    const row = rows.subarray(y * stride, (y + 1) * stride)
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4
      const s = x * ch
      if (type === 3) {
        const k = sample(row, s)
        plte.copy(data, o, k * 3, k * 3 + 3)
        data[o + 3] = trns && k < trns.length ? trns[k] : 255
      } else if (type === 0 || type === 4) {
        const g = Math.round(sample(row, s) * scale)
        data[o] = data[o + 1] = data[o + 2] = g
        data[o + 3] = type === 4 ? sample(row, s + 1) : key && raw16(row, s) === key[0] ? 0 : 255
      } else {
        data[o] = sample(row, s); data[o + 1] = sample(row, s + 1); data[o + 2] = sample(row, s + 2)
        data[o + 3] = type === 6 ? sample(row, s + 3)
          : key && raw16(row, s) === key[0] && raw16(row, s + 1) === key[1] && raw16(row, s + 2) === key[2] ? 0 : 255
      }
    }
  }
  return { width, height, data }
}

function chunk(type, body) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(body.length)
  const name = Buffer.from(type, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([name, body])))
  return Buffer.concat([len, name, body, crc])
}

/** RGBA, 8 bits, as a PNG. */
export function encodePng({ width, height, data }) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y++) {
    // Filter "up": logos have long runs of the same color down a column.
    const at = y * (stride + 1)
    raw[at] = 2
    for (let x = 0; x < stride; x++) {
      const v = data[y * stride + x]
      raw[at + 1 + x] = (v - (y ? data[(y - 1) * stride + x] : 0)) & 0xff
    }
  }
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

/**
 * A PNG without its transparent margins: { buf, width, height, trimmed }
 * with what was cut, or null when there is nothing to cut (no transparent
 * margin, all of it transparent, or a PNG this cannot read). Pixels at
 * most `faint` opaque (out of 255) count as transparent: an edge left by
 * the program that exported it.
 */
export function trimTransparent(buf, { faint = 8 } = {}) {
  const img = decodePng(buf)
  if (!img) return null
  const { width, height, data } = img
  let top = height, bottom = -1, left = width, right = -1
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > faint) {
        if (y < top) top = y
        if (y > bottom) bottom = y
        if (x < left) left = x
        if (x > right) right = x
      }
    }
  }
  if (bottom < 0) return null // all transparent: leave it
  if (top === 0 && left === 0 && bottom === height - 1 && right === width - 1) return null
  const w = right - left + 1, h = bottom - top + 1
  const out = Buffer.alloc(w * h * 4)
  for (let y = 0; y < h; y++) data.copy(out, y * w * 4, ((top + y) * width + left) * 4, ((top + y) * width + right + 1) * 4)
  return { buf: encodePng({ width: w, height: h, data: out }), width: w, height: h, trimmed: { top, right: width - 1 - right, bottom: height - 1 - bottom, left } }
}
