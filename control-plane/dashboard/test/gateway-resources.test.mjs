// What a gateway's replicas say about their resources (migration 076).
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseResources } from '../lib/instance-auth.js'
import { summarizeResources, MIN_CPUS } from '../lib/gateway-resources.js'

test('parseResources: known keys with sane values, the rest left out', () => {
  assert.deepEqual(parseResources('host=gw-1;cpus=0.25;limited=true;memory=268435456;capacity_rps=250;max_rps=0;rps=3.5;rejected=0;overloaded=2'), {
    host: 'gw-1', values: { cpus: 0.25, limited: true, memory: 268435456, capacity_rps: 250, max_rps: 0, rps: 3.5, rejected: 0, overloaded: 2 },
  })
  assert.deepEqual(parseResources('host=bad host!;cpus=-1;memory=1.5;rps=NaN;limited=yes;color=red;capacity_rps=10'), { host: '?', values: { capacity_rps: 10 } })
  for (const h of [null, '', 'nothing', 'x'.repeat(2000), 'host=gw-1']) assert.equal(parseResources(h), null, String(h).slice(0, 20))
})

test('summarizeResources: the replicas together, and what to say about them', () => {
  assert.equal(summarizeResources({}), null)
  assert.equal(summarizeResources(null), null)
  const r = (o) => ({ cpus: 1, capacity_rps: 1000, rps: 10, rejected: 0, overloaded: 0, limited: true, ...o })
  assert.equal(summarizeResources({ a: r(), b: r() }).state, 'ok')
  assert.equal(summarizeResources({ a: r({ rps: 800 }), b: r({ rps: 700 }) }).state, 'busy')
  assert.equal(summarizeResources({ a: r({ cpus: MIN_CPUS / 2 }) }).state, 'under_minimum')
  assert.equal(summarizeResources({ a: r({ overloaded: 1, cpus: 0.1 }) }).state, 'turning_away', 'turning away says more than being small')
  const s = summarizeResources({ a: r({ limited: false, memory: 0 }) })
  assert.deepEqual([s.limited, s.memory_min, s.max_rps], [false, null, null])
})
