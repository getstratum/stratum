#!/usr/bin/env node
// Fails when the API v1 contract breaks a client written against the
// previous one (docs/console/api-v1.md, "Versions and compatibility"):
//
//   node scripts/openapi-breaking.mjs <base openapi.json> <head openapi.json>
//
// Breaking: an operation, a parameter, an answer or a field of an answer
// that disappears; a field of an answer that stops being required or gains
// a type (null included); a parameter or a field of a body that becomes
// required, or a new required one; a type or a value of an enum that a
// request could send and no longer may. Not breaking, by the contract's
// rules: new operations, new optional parameters and fields, new fields in
// answers, new values of an enum in an answer.
import { readFileSync } from 'node:fs'

const [baseFile, headFile] = process.argv.slice(2)
if (!baseFile || !headFile) {
  console.error('usage: openapi-breaking.mjs <base.json> <head.json>')
  process.exit(2)
}
const base = JSON.parse(readFileSync(baseFile, 'utf8'))
const head = JSON.parse(readFileSync(headFile, 'utf8'))
const problems = []

const resolve = (doc, s) => {
  while (s?.$ref) s = s.$ref.split('/').slice(1).reduce((o, k) => o?.[k], doc)
  return s
}
const typesOf = (s) => new Set([].concat(s?.type ?? []))

// Every field of an object schema, with allOf merged.
function shape(doc, s) {
  s = resolve(doc, s)
  const props = { ...(s?.properties ?? {}) }
  const required = new Set(s?.required ?? [])
  for (const part of s?.allOf ?? []) {
    const p = shape(doc, part)
    Object.assign(props, p.props)
    for (const r of p.required) required.add(r)
  }
  return { s, props, required }
}

/**
 * `dir` 'out' for answers (head may say less), 'in' for requests (head may
 * accept more).
 */
function compare(b, h, at, dir, depth = 0) {
  if (depth > 12) return
  const B = shape(base, b)
  const H = shape(head, h)
  if (!B.s || !H.s) {
    if (B.s && !H.s) problems.push(`${at}: no longer described`)
    return
  }
  const bt = typesOf(B.s), ht = typesOf(H.s)
  if (bt.size && ht.size) {
    if (dir === 'out') for (const t of ht) if (!bt.has(t)) problems.push(`${at}: may now be ${t}`)
    if (dir === 'in') for (const t of bt) if (!ht.has(t)) problems.push(`${at}: no longer accepts ${t}`)
  }
  if (dir === 'in' && B.s.enum && H.s.enum) {
    for (const v of B.s.enum) if (!H.s.enum.includes(v)) problems.push(`${at}: no longer accepts ${JSON.stringify(v)}`)
  }
  if (dir === 'in' && !B.s.enum && H.s.enum) problems.push(`${at}: now only accepts ${H.s.enum.join(', ')}`)
  for (const [k, bp] of Object.entries(B.props)) {
    const hp = H.props[k]
    if (dir === 'out') {
      if (!hp) { problems.push(`${at}.${k}: removed`); continue }
      if (B.required.has(k) && !H.required.has(k)) problems.push(`${at}.${k}: no longer always there`)
    } else {
      if (!hp) continue // an input it no longer reads is ignored
      if (!B.required.has(k) && H.required.has(k)) problems.push(`${at}.${k}: now required`)
    }
    compare(bp, hp, `${at}.${k}`, dir, depth + 1)
  }
  if (dir === 'in') for (const k of H.required) if (!B.props[k] && !B.required.has(k)) problems.push(`${at}.${k}: new and required`)
  const bi = resolve(base, B.s.items), hi = resolve(head, H.s.items)
  if (bi && hi) compare(B.s.items, H.s.items, `${at}[]`, dir, depth + 1)
  for (const [i, x] of (B.s.oneOf ?? []).entries()) if (H.s.oneOf?.[i]) compare(x, H.s.oneOf[i], `${at}|${i}`, dir, depth + 1)
}

const params = (doc, op) => new Map((op.parameters ?? []).map((p) => resolve(doc, p)).map((p) => [`${p.in}:${p.name}`, p]))
const bodyOf = (doc, op) => resolve(doc, op.requestBody)?.content?.['application/json']?.schema
const answer = (doc, r) => {
  const c = resolve(doc, r)?.content
  return c && Object.values(c)[0].schema
}

for (const [path, item] of Object.entries(base.paths)) {
  for (const [method, bop] of Object.entries(item)) {
    const where = `${method.toUpperCase()} ${path}`
    const hop = head.paths[path]?.[method]
    if (!hop) { problems.push(`${where}: removed`); continue }
    const bp = params(base, bop), hp = params(head, hop)
    for (const [k, p] of bp) {
      const q = hp.get(k)
      if (!q) { problems.push(`${where} ${k}: removed`); continue }
      if (!p.required && q.required) problems.push(`${where} ${k}: now required`)
      compare(p.schema, q.schema, `${where} ${k}`, 'in')
    }
    for (const [k, q] of hp) if (!bp.has(k) && q.required) problems.push(`${where} ${k}: new and required`)
    const bb = bodyOf(base, bop), hb = bodyOf(head, hop)
    if (bb && hb) compare(bb, hb, `${where} body`, 'in')
    if (!bb && hb && resolve(head, hop.requestBody)?.required) problems.push(`${where}: now requires a body`)
    for (const [status, r] of Object.entries(bop.responses)) {
      if (status === 'default') continue
      if (!hop.responses[status]) { problems.push(`${where} ${status}: removed`); continue }
      const bs = answer(base, r), hs = answer(head, hop.responses[status])
      if (bs && hs) compare(bs, hs, `${where} ${status}`, 'out')
    }
  }
}

if (problems.length) {
  console.error(`The API v1 contract breaks clients (docs/console/api-v1.md: such a change is v2):\n  ${problems.join('\n  ')}`)
  process.exit(1)
}
console.log('API v1: no breaking change.')
