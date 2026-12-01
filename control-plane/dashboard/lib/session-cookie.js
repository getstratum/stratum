// The console session cookie's name. Kept apart from lib/session.js so the
// proxy does not import node:crypto or the database.
export const COOKIE = 'stratum_session'

// The sign-in session's cookie (lib/signin.js): one sign-in for the console
// and the organization's applications.
export const SIGNIN_COOKIE = 'stratum_signin'
