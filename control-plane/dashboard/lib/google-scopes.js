// The scopes Google's own MCP servers ask for, by their host
// (developers.google.com/workspace/guides/configure-mcp-servers): what the
// console proposes for a Google service account (ADR-0026); the Workspace
// administrator delegates the same ones in the Google Admin console.
// gmail.settings.basic is only for create_filter: left out.
const auth = (names) => names.map(s => `https://www.googleapis.com/auth/${s}`)
const DRIVE = auth(['drive.readonly', 'drive.file'])
export const GOOGLE_SCOPES = {
  'gmailmcp.googleapis.com': auth(['gmail.readonly', 'gmail.compose', 'gmail.modify']),
  'drivemcp.googleapis.com': DRIVE,
  'calendarmcp.googleapis.com': auth(['calendar.calendarlist.readonly', 'calendar.events.freebusy', 'calendar.events.readonly', 'calendar.events']),
  'docsmcp.googleapis.com': [...DRIVE, ...auth(['documents.readonly', 'documents'])],
  'sheetsmcp.googleapis.com': [...DRIVE, ...auth(['spreadsheets.readonly', 'spreadsheets'])],
  'slidesmcp.googleapis.com': [...DRIVE, ...auth(['presentations.readonly', 'presentations'])],
  'tasksmcp.googleapis.com': auth(['tasks.readonly', 'tasks']),
}

/** The scopes for a server's URL, when it is one of Google's; null otherwise. */
export function scopesFor(url) {
  try { return GOOGLE_SCOPES[new URL(url).host] ?? null } catch { return null }
}
