// Checks catalog/models.json and catalog/connectors.json with the parsers
// the control plane applies them with (control-plane/dashboard/lib/
// model-feed.js and connector-feed.js): a feed that would be refused never
// reaches main. Run by .github/workflows/catalog.yml, in seconds, for pull
// requests that change only the catalog.
//
//   node catalog/check.mjs [models.json] [connectors.json]

import { readFileSync } from 'node:fs'
import { parseFeed } from '../control-plane/dashboard/lib/model-feed.js'
import { parseConnectorFeed, KNOWN } from '../control-plane/dashboard/lib/connector-feed.js'

const models = process.argv[2] ?? new URL('./models.json', import.meta.url)
const parsed = parseFeed(JSON.parse(readFileSync(models, 'utf8')))
const retiring = parsed.models.filter(m => m.deprecatedOn).length
console.log(`catalog ${parsed.updated}: ${parsed.models.length} models, ${retiring} with a retirement date`)

// Connectors (ADR-0028): every one must be known to this console, which
// fixes where its tokens may go; a skipped one would never be offered.
const path = process.argv[3] ?? new URL('./connectors.json', import.meta.url)
const connectors = parseConnectorFeed(JSON.parse(readFileSync(path, 'utf8')))
if (connectors.skipped.length) {
  throw new Error(`connectors unknown to this console: ${connectors.skipped.join(', ')} (add them to KNOWN in lib/connector-feed.js, with their hosts)`)
}
for (const c of connectors.connectors) {
  console.log(`connector ${c.id} v${c.version}: ${c.apps.length} apps (${c.apps.map(a => a.name).join(', ')}), hosts ${KNOWN[c.id].hosts.join(', ')}`)
}
