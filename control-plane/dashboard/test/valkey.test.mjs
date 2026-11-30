// The console's Valkey (lib/valkey.js) and the API v1's rate limit shared
// through it (lib/api-v1/rate-limit.js).
//
// A small RESP server in this process stands in for Valkey; with
// STRATUM_TEST_VALKEY_URL (redis://...) the same checks also run against a
// real Valkey or Redis.

import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { randomUUID } from 'node:crypto'

const { Valkey, valkeyConfig, parseReply } = await import('../lib/valkey.js')
const { take, resetRateLimits } = await import('../lib/api-v1/rate-limit.js')

const servers = []
after(() => { for (const s of servers) s.close() })

/** A RESP server that knows AUTH, SELECT, INCR and EXPIRE; or answers nothing. */
async function fakeValkey({ password = null, silent = false } = {}) {
  const data = new Map()
  const server = net.createServer((sock) => {
    let authed = !password
    let buf = Buffer.alloc(0)
    sock.on('data', (chunk) => {
      if (silent) return
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        const r = parseReply(buf)
        if (!r) break
        buf = buf.subarray(r.next)
        const [cmd, ...args] = r.value
        const out = (() => {
          switch (cmd.toUpperCase()) {
            case 'AUTH': return args.at(-1) === password ? (authed = true, '+OK') : '-WRONGPASS invalid username-password pair'
            case 'SELECT': return '+OK'
            case 'INCR': {
              if (!authed) return '-NOAUTH Authentication required.'
              const v = (data.get(args[0]) ?? 0) + 1
              data.set(args[0], v)
              return `:${v}`
            }
            case 'EXPIRE': return authed ? ':1' : '-NOAUTH Authentication required.'
            default: return `-ERR unknown command '${cmd}'`
          }
        })()
        sock.write(`${out}\r\n`)
      }
    })
    sock.on('error', () => {})
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  servers.push(server)
  return { port: server.address().port, data, server }
}

const store = (port, extra = {}) => new Valkey({ host: '127.0.0.1', port, tls: false, user: null, password: null, db: 0, prefix: 'stratum', ...extra })

test('the URL as the gateways read it, the password apart', () => {
  assert.equal(valkeyConfig({}), null)
  const c = valkeyConfig({ STRATUM_VALKEY_URL: 'redis://cache:6380/1', STRATUM_VALKEY_PASSWORD: 'pw' })
  assert.deepEqual([c.host, c.port, c.tls, c.password, c.db, c.prefix], ['cache', 6380, false, 'pw', 1, 'stratum'])
  const t = valkeyConfig({ STRATUM_VALKEY_URL: 'rediss://app:s%40cret@10.0.0.5', STRATUM_VALKEY_KEY_PREFIX: 'acme' })
  assert.deepEqual([t.host, t.port, t.tls, t.user, t.password, t.db, t.prefix], ['10.0.0.5', 6379, true, 'app', 's@cret', 0, 'acme'])
  assert.throws(() => valkeyConfig({ STRATUM_VALKEY_URL: 'http://cache' }), /redis:\/\//)
  assert.throws(() => valkeyConfig({ STRATUM_VALKEY_URL: 'redis://cache/x' }), /database/)
})

test('replies: complete or not yet', () => {
  const b = (s) => Buffer.from(s)
  assert.deepEqual(parseReply(b(':12\r\n')), { value: 12, next: 5 })
  assert.equal(parseReply(b('$5\r\nhel')), null)
  assert.deepEqual(parseReply(b('$5\r\nhello\r\n')).value, 'hello')
  assert.deepEqual(parseReply(b('*2\r\n:1\r\n$-1\r\n')).value, [1, null])
  assert.equal(parseReply(b('*2\r\n:1\r\n')), null)
  assert.match(parseReply(b('-ERR nope\r\n')).value.message, /nope/)
})

test('two replicas count together through Valkey', async () => {
  resetRateLimits()
  const { port, data } = await fakeValkey({ password: 'pw' })
  const a = store(port, { password: 'pw' })
  const b = store(port, { password: 'pw' })
  const now = 60_000 * 2000
  const key = `token:${randomUUID()}`
  const r1 = await take(key, { now, quota: 3, store: a })
  const r2 = await take(key, { now, quota: 3, store: b })
  const r3 = await take(key, { now, quota: 3, store: a })
  const r4 = await take(key, { now, quota: 3, store: b })
  assert.deepEqual([r1.ok, r2.ok, r3.ok, r4.ok], [true, true, true, false])
  assert.equal(r3.headers.RateLimit, '"default";r=0;t=60')
  const [k] = data.keys()
  assert.match(k, /^stratum:api:rate:[0-9a-f]{32}:2000$/, 'the credential is not in the key, only a hash of it')
  assert.equal(data.get(k), 4, 'counted in Valkey, not on each replica')
  a.close(); b.close()
})

test('a Valkey without a password, on database 0: nothing to say before the first command', async () => {
  resetRateLimits()
  const { port, data } = await fakeValkey()
  const a = store(port)
  const now = 60_000 * 2500
  assert.equal((await take('k-open', { now, quota: 3, store: a })).ok, true)
  assert.equal([...data.values()][0], 1, 'it reached Valkey')
  a.close()
})

test('Valkey away, wrong or silent: each replica counts on its own, at once', async () => {
  resetRateLimits()
  const now = 60_000 * 3000
  // Nothing listening.
  const closed = await fakeValkey()
  const { port } = closed
  await new Promise((r) => closed.server.close(r))
  const t0 = Date.now()
  const r = await take('k1', { now, quota: 1, store: store(port) })
  assert.equal(r.ok, true)
  assert.equal((await take('k1', { now, quota: 1, store: store(port) })).ok, false, 'counted here')
  assert.ok(Date.now() - t0 < 1000)

  // Wrong password.
  const auth = await fakeValkey({ password: 'right' })
  const wrong = store(auth.port, { password: 'wrong' })
  assert.equal((await take('k2', { now, quota: 5, store: wrong })).ok, true)
  assert.equal(auth.data.size, 0)

  // Answers nothing: given up after the timeout.
  const silent = await fakeValkey({ silent: true })
  const s = store(silent.port)
  const t1 = Date.now()
  assert.equal((await take('k3', { now, quota: 5, store: s })).ok, true)
  const took = Date.now() - t1
  assert.ok(took >= 200 && took < 1000, `${took} ms`)
  // And does not try again on every request: the next one is immediate.
  const t2 = Date.now()
  await take('k3', { now, quota: 5, store: s })
  assert.ok(Date.now() - t2 < 50)
  s.close(); wrong.close()
})

test('against a real Valkey', { skip: process.env.STRATUM_TEST_VALKEY_URL ? false : 'STRATUM_TEST_VALKEY_URL not set' }, async () => {
  resetRateLimits()
  const cfg = valkeyConfig({ ...process.env, STRATUM_VALKEY_URL: process.env.STRATUM_TEST_VALKEY_URL, STRATUM_VALKEY_KEY_PREFIX: `test-${randomUUID()}` })
  const a = new Valkey(cfg)
  const b = new Valkey(cfg)
  // It answers: a failure here is the connection, not the counting.
  assert.deepEqual(await a.run([['PING']]), ['PONG'])
  const now = Date.now()
  const key = `token:${randomUUID()}`
  const oks = []
  for (let i = 0; i < 4; i++) oks.push((await take(key, { now, quota: 3, store: i % 2 ? b : a })).ok)
  assert.deepEqual(oks, [true, true, true, false])
  // Counted there, with its expiry; not on each replica (which would also give these answers).
  const [keys] = await a.run([['KEYS', `${cfg.prefix}:api:rate:*`]])
  assert.equal(keys.length, 1)
  const [count, ttl] = await a.run([['GET', keys[0]], ['TTL', keys[0]]])
  assert.equal(count, '4')
  assert.ok(ttl > 60 && ttl <= 120, String(ttl))
  await a.run([['DEL', keys[0]]])
  a.close(); b.close()
})
