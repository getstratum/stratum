// lib/png.js: PNG read in all its kinds, written back, and a logo's
// transparent margins taken off (ADR-0031: a logo exported with wide
// margins showed tiny in the side bar).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { decodePng, encodePng, trimTransparent } from '../lib/png.js'
import { sniffImage } from '../lib/brand.js'

function chunk(type, body) {
  const len = Buffer.alloc(4); len.writeUInt32BE(body.length)
  return Buffer.concat([len, Buffer.from(type, 'latin1'), body, Buffer.alloc(4)]) // the reader does not check CRC
}

/**
 * A PNG of `type` and `depth` from samples per pixel (pixel(x, y) → array),
 * each row with another filter, so all five are undone.
 */
function png(w, h, type, depth, pixel, extra = []) {
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type]
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = depth; ihdr[9] = type
  const stride = Math.ceil((w * ch * depth) / 8)
  const bpp = Math.max(1, (ch * depth) >> 3)
  const lines = []
  let prev = Buffer.alloc(stride)
  for (let y = 0; y < h; y++) {
    const raw = Buffer.alloc(stride)
    for (let x = 0; x < w; x++) {
      pixel(x, y).forEach((v, c) => {
        const i = x * ch + c
        if (depth === 16) raw.writeUInt16BE(v, i * 2)
        else if (depth === 8) raw[i] = v
        else { const per = 8 / depth; raw[Math.floor(i / per)] |= v << (8 - depth * ((i % per) + 1)) }
      })
    }
    const f = y % 5
    const out = Buffer.alloc(stride)
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? raw[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      out[i] = (raw[i] - [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 0xff
    }
    lines.push(Buffer.from([f]), out)
    prev = raw
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), ...extra,
    chunk('IDAT', deflateSync(Buffer.concat(lines))), chunk('IEND', Buffer.alloc(0))])
}
const at = (img, x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)]

test('png: every kind and depth reads as RGBA', () => {
  // A logo exported as a palette of 256 colors with transparency (tRNS).
  const plte = chunk('PLTE', Buffer.from([0, 0, 0, 31, 63, 174, 255, 255, 255]))
  const trns = chunk('tRNS', Buffer.from([0, 255, 128]))
  const pal = decodePng(png(5, 4, 3, 8, (x, y) => [x === 2 && y === 1 ? 1 : x === 3 ? 2 : 0], [plte, trns]))
  assert.deepEqual(at(pal, 0, 0), [0, 0, 0, 0], 'palette 0: transparent')
  assert.deepEqual(at(pal, 2, 1), [31, 63, 174, 255])
  assert.deepEqual(at(pal, 3, 3), [255, 255, 255, 128])
  // 4 bits of palette, 2 bits of gray.
  assert.deepEqual(at(decodePng(png(7, 3, 3, 4, (x) => [x % 3], [plte])), 4, 2), [31, 63, 174, 255])
  assert.deepEqual(at(decodePng(png(9, 2, 0, 2, (x) => [x % 4])), 3, 1), [255, 255, 255, 255])
  assert.deepEqual(at(decodePng(png(9, 2, 0, 1, (x) => [x % 2])), 1, 0), [255, 255, 255, 255])
  // RGB of 16 bits with one color transparent; gray with alpha; RGBA.
  const key = Buffer.alloc(6); key.writeUInt16BE(0x1111, 0); key.writeUInt16BE(0x2222, 2); key.writeUInt16BE(0x3333, 4)
  const rgb16 = decodePng(png(3, 3, 2, 16, (x) => (x === 0 ? [0x1111, 0x2222, 0x3333] : [0xff00, 0x8000, 0x0100]), [chunk('tRNS', key)]))
  assert.deepEqual(at(rgb16, 0, 2), [0x11, 0x22, 0x33, 0])
  assert.deepEqual(at(rgb16, 2, 2), [255, 128, 1, 255])
  assert.deepEqual(at(decodePng(png(4, 4, 4, 8, (x, y) => [x * 10, y * 20])), 3, 2), [30, 30, 30, 40])
  assert.deepEqual(at(decodePng(png(4, 6, 6, 8, (x, y) => [x, y, x + y, 200])), 3, 5), [3, 5, 8, 200])
  // What it does not read: interlaced, not a PNG.
  const inter = png(2, 2, 6, 8, () => [1, 2, 3, 4]); inter[8 + 8 + 12] = 1
  assert.equal(decodePng(inter), null)
  assert.equal(decodePng(Buffer.from('GIF89a')), null)
})

test('png: written back as RGBA, it reads the same', () => {
  const img = decodePng(png(6, 5, 6, 8, (x, y) => [x * 40, y * 50, 7, (x + y) * 20]))
  const out = encodePng(img)
  assert.deepEqual(decodePng(out), img)
  assert.deepEqual(sniffImage(out), { mime: 'image/png', width: 6, height: 5 })
})

test('png: a logo\'s transparent margins go, and nothing else', () => {
  // 40 × 20 with the logo at x 10..29, y 6..11; one faint pixel outside (an
  // exporter's edge) does not count.
  const plte = chunk('PLTE', Buffer.from([0, 0, 0, 31, 63, 174, 0, 0, 0]))
  const trns = chunk('tRNS', Buffer.from([0, 255, 5]))
  const logo = png(40, 20, 3, 8, (x, y) => [x >= 10 && x <= 29 && y >= 6 && y <= 11 ? 1 : x === 1 && y === 1 ? 2 : 0], [plte, trns])
  const t = trimTransparent(logo)
  assert.deepEqual([t.width, t.height], [20, 6])
  assert.deepEqual(t.trimmed, { top: 6, right: 10, bottom: 8, left: 10 })
  const back = decodePng(t.buf)
  assert.deepEqual(at(back, 0, 0), [31, 63, 174, 255])
  assert.deepEqual(at(back, 19, 5), [31, 63, 174, 255])
  // Nothing to take off: opaque, all transparent, or touching every edge.
  assert.equal(trimTransparent(png(4, 4, 2, 8, () => [1, 2, 3])), null)
  assert.equal(trimTransparent(png(4, 4, 6, 8, () => [1, 2, 3, 0])), null)
  assert.equal(trimTransparent(png(4, 4, 6, 8, (x, y) => [1, 2, 3, (x + y) % 2 ? 255 : 0])), null)
  assert.equal(trimTransparent(Buffer.from('not a png at all, not at all....')), null)
})
