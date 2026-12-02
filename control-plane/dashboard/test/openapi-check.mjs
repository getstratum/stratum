// Checks a value against a schema of openapi/v1.json: the part of JSON
// Schema the contract uses (type, properties, required, items, enum, $ref,
// allOf, oneOf, pattern, format date-time/uuid/date). Returns the errors,
// with where each is.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/

function typeOk(t, v) {
  switch (t) {
    case 'null': return v === null
    case 'array': return Array.isArray(v)
    case 'object': return v !== null && typeof v === 'object' && !Array.isArray(v)
    case 'integer': return Number.isInteger(v)
    case 'number': return typeof v === 'number' && Number.isFinite(v)
    default: return typeof v === t
  }
}

export function resolve(spec, s) {
  while (s?.$ref) s = s.$ref.split('/').slice(1).reduce((o, k) => o?.[k], spec)
  return s
}

// Every field an object of the contract may have: its own and its allOf's.
function known(spec, s) {
  s = resolve(spec, s)
  return [...Object.keys(s?.properties ?? {}), ...(s?.allOf ?? []).flatMap((x) => known(spec, x))]
}

/**
 * strict: also an error, a field the schema does not name (on objects that
 * name their fields), so what the API answers is all documented.
 */
export function check(spec, schema, value, at = '$', errors = [], strict = true) {
  const s = resolve(spec, schema)
  if (!s) { errors.push(`${at}: unresolved ${schema?.$ref}`); return errors }
  if (s.allOf) {
    // Each part checks its own fields; the unknown ones are counted once, below.
    for (const x of s.allOf) check(spec, x, value, at, errors, false)
    if (strict && typeOk('object', value)) {
      const names = new Set(known(spec, s))
      for (const k of Object.keys(value)) if (!names.has(k)) errors.push(`${at}: ${k} is not in the contract`)
    }
  }
  if (s.oneOf) {
    const fits = s.oneOf.filter((x) => check(spec, x, value, at, [], strict).length === 0).length
    if (fits !== 1) errors.push(`${at}: fits ${fits} of oneOf`)
  }
  if (s.type) {
    const types = [].concat(s.type)
    if (!types.some((t) => typeOk(t, value))) {
      errors.push(`${at}: ${JSON.stringify(value)?.slice(0, 60)} is not ${types.join('|')}`)
      return errors
    }
  }
  if (value === null) return errors
  if (s.enum && !s.enum.includes(value)) errors.push(`${at}: ${JSON.stringify(value)} not in ${s.enum.join(',')}`)
  if (typeof value === 'string') {
    if (s.pattern && !new RegExp(s.pattern).test(value)) errors.push(`${at}: "${value}" does not match ${s.pattern}`)
    if (s.format === 'uuid' && !UUID.test(value)) errors.push(`${at}: "${value}" is not a uuid`)
    if (s.format === 'date-time' && !ISO.test(value)) errors.push(`${at}: "${value}" is not a date-time`)
    if (s.format === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) errors.push(`${at}: "${value}" is not a date`)
  }
  if (Array.isArray(value) && s.items) value.forEach((v, i) => check(spec, s.items, v, `${at}[${i}]`, errors, strict))
  if (typeOk('object', value)) {
    for (const k of s.required ?? []) if (!(k in value)) errors.push(`${at}: missing ${k}`)
    for (const [k, p] of Object.entries(s.properties ?? {})) if (k in value) check(spec, p, value[k], `${at}.${k}`, errors, strict)
    if (strict && s.properties && at.split('.').length < 8) {
      const names = new Set(known(spec, s))
      for (const k of Object.keys(value)) if (!names.has(k)) errors.push(`${at}: ${k} is not in the contract`)
    }
  }
  return errors
}

/** The schema of the answer `status` of an operation, or undefined. */
export function answerSchema(spec, path, method, status) {
  const op = spec.paths[path]?.[method.toLowerCase()]
  const r = resolve(spec, op?.responses?.[String(status)] ?? op?.responses?.default)
  return r?.content && Object.values(r.content)[0].schema
}
