/**
 * lib/valkey.js — the console's connection to Valkey (or Redis), when the
 * installation has one: STRATUM_VALKEY_URL, as the gateways read it
 * (redis://host:6379/0, or rediss:// with TLS), STRATUM_VALKEY_PASSWORD
 * when the URL has none, STRATUM_VALKEY_CA_FILE for a private CA and
 * STRATUM_VALKEY_KEY_PREFIX (default "stratum").
 *
 * Only for counters that the console's replicas share (the API v1's rate
 * limit). Nothing depends on it: a command that fails or takes longer than
 * TIMEOUT_MS rejects, and the caller counts on its own. Without the URL,
 * valkey() is null.
 *
 * A small RESP2 client of its own: one connection per replica, commands
 * pipelined on it, reconnected on the next command after a failure (at
 * most once every RETRY_MS).
 */
import net from 'node:net'
import tls from 'node:tls'
import { readFileSync } from 'node:fs'

export const TIMEOUT_MS = 250
const RETRY_MS = 5_000

/** The connection settings from the environment, or null without a URL. Throws on a malformed one. */
export function valkeyConfig(env = process.env) {
  const raw = env.STRATUM_VALKEY_URL
  if (!raw) return null
  let u
  try {
    u = new URL(raw)
  } catch {
    throw new Error('STRATUM_VALKEY_URL is not a URL (redis://host:6379/0 or rediss://...)')
  }
  if (!['redis:', 'rediss:'].includes(u.protocol)) throw new Error('STRATUM_VALKEY_URL must start with redis:// or rediss://')
  const db = u.pathname.replace(/^\//, '')
  if (db && !/^\d{1,2}$/.test(db)) throw new Error('STRATUM_VALKEY_URL: the database is a number (/0)')
  return {
    host: u.hostname.replace(/^\[|\]$/g, ''),
    port: Number(u.port || 6379),
    tls: u.protocol === 'rediss:',
    user: decodeURIComponent(u.username) || null,
    password: decodeURIComponent(u.password) || env.STRATUM_VALKEY_PASSWORD || null,
    db: db ? Number(db) : 0,
    ca: env.STRATUM_VALKEY_CA_FILE ? readFileSync(env.STRATUM_VALKEY_CA_FILE) : undefined,
    prefix: env.STRATUM_VALKEY_KEY_PREFIX || 'stratum',
  }
}

const encode = (args) => {
  let out = `*${args.length}\r\n`
  for (const a of args) {
    const s = String(a)
    out += `$${Buffer.byteLength(s)}\r\n${s}\r\n`
  }
  return out
}

/**
 * Reads one RESP2 reply from `buf` at `pos`: { value, next } or null when
 * the reply is not complete yet. Error replies come back as Error values.
 */
export function parseReply(buf, pos = 0) {
  if (pos >= buf.length) return null
  const end = buf.indexOf('\r\n', pos)
  if (end < 0) return null
  const type = String.fromCharCode(buf[pos])
  const line = buf.toString('utf8', pos + 1, end)
  const after = end + 2
  switch (type) {
    case '+': return { value: line, next: after }
    case '-': return { value: new Error(line), next: after }
    case ':': return { value: Number(line), next: after }
    case '$': {
      const n = Number(line)
      if (n < 0) return { value: null, next: after }
      if (buf.length < after + n + 2) return null
      return { value: buf.toString('utf8', after, after + n), next: after + n + 2 }
    }
    case '*': {
      const n = Number(line)
      if (n < 0) return { value: null, next: after }
      const items = []
      let p = after
      for (let i = 0; i < n; i++) {
        const r = parseReply(buf, p)
        if (!r) return null
        items.push(r.value)
        p = r.next
      }
      return { value: items, next: p }
    }
    default:
      throw new Error(`Valkey: unexpected reply type ${JSON.stringify(type)}`)
  }
}

export class Valkey {
  constructor(cfg) {
    this.cfg = cfg
    this.socket = null
    this.ready = null
    this.pending = []
    this.buf = Buffer.alloc(0)
    this.failedAt = 0
  }

  key(...parts) {
    return [this.cfg.prefix, ...parts].join(':')
  }

  connect() {
    if (this.ready) return this.ready
    if (Date.now() - this.failedAt < RETRY_MS) return Promise.reject(new Error('Valkey: waiting to reconnect'))
    const { host, port } = this.cfg
    const socket = this.cfg.tls
      ? tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, ca: this.cfg.ca })
      : net.connect({ host, port })
    socket.setNoDelay(true)
    this.socket = socket
    this.buf = Buffer.alloc(0)
    socket.on('data', (chunk) => this.onData(chunk))
    const fail = (err) => this.reset(err ?? new Error('Valkey: connection closed'))
    socket.on('error', fail)
    socket.on('close', () => fail())
    this.ready = new Promise((resolve, reject) => {
      socket.once(this.cfg.tls ? 'secureConnect' : 'connect', resolve)
      socket.once('error', reject)
    }).then(async () => {
      const hello = []
      if (this.cfg.password) hello.push(this.cfg.user ? ['AUTH', this.cfg.user, this.cfg.password] : ['AUTH', this.cfg.password])
      if (this.cfg.db) hello.push(['SELECT', this.cfg.db])
      // Without a password and on database 0 there is nothing to say first.
      if (!hello.length) return
      for (const r of await this.send(hello)) if (r instanceof Error) throw new Error(`Valkey: ${r.message}`)
    })
    this.ready.catch(fail)
    return this.ready
  }

  reset(err) {
    if (this.socket) {
      this.socket.removeAllListeners('data')
      this.socket.destroy()
    }
    this.socket = null
    this.ready = null
    this.failedAt = Date.now()
    const pending = this.pending
    this.pending = []
    for (const p of pending) p.reject(err)
  }

  onData(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
    let pos = 0
    for (;;) {
      let r
      try {
        r = parseReply(this.buf, pos)
      } catch (err) {
        this.reset(err)
        return
      }
      if (!r) break
      pos = r.next
      const p = this.pending.shift()
      if (p) p.reply(r.value)
    }
    this.buf = this.buf.subarray(pos)
  }

  /** Sends commands as one pipeline; resolves with their replies (Error values for error replies). */
  send(commands) {
    // No command, no reply to wait for: it would only time out.
    if (!commands.length) return Promise.resolve([])
    return new Promise((resolve, reject) => {
      const replies = []
      let left = commands.length
      let done = false
      const timer = setTimeout(() => {
        if (done) return
        done = true
        reject(new Error(`Valkey: no answer in ${TIMEOUT_MS} ms`))
        // The answers that do arrive would be read as another command's.
        this.reset(new Error('Valkey: timed out'))
      }, TIMEOUT_MS)
      const finish = (fn) => { if (!done) { done = true; clearTimeout(timer); fn() } }
      for (const _ of commands) {
        this.pending.push({
          reply: (v) => { replies.push(v); if (--left === 0) finish(() => resolve(replies)) },
          reject: (err) => finish(() => reject(err)),
        })
      }
      this.socket.write(commands.map(encode).join(''))
    })
  }

  /** Connects if needed, then runs the pipeline. */
  async run(commands) {
    await this.connect()
    return this.send(commands)
  }

  close() {
    this.reset(new Error('Valkey: closed'))
    this.failedAt = 0
  }
}

let shared

/** The installation's Valkey, or null when there is none. */
export function valkey(env = process.env) {
  if (shared !== undefined) return shared
  let cfg = null
  try {
    cfg = valkeyConfig(env)
  } catch (err) {
    // Counting per replica beats refusing every request.
    console.error(`[valkey] ${err.message}: not used`)
  }
  shared = cfg ? new Valkey(cfg) : null
  return shared
}

/** For tests: forget the connection, so the next valkey() reads the environment again. */
export function resetValkey() {
  shared?.close()
  shared = undefined
}
