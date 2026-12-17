# Console functional test

Drives the console in a real browser (Playwright, Chromium) the way an
administrator would, and checks the effect on a gateway synced with it:

| Step | What it checks |
|---|---|
| Sign-in | A wrong password is refused with a message that does not say why; the owner sees every section. |
| Security | The session cookie is `HttpOnly` (and `Secure` over https); a request from another site gets 403. |
| Providers | A custom endpoint can be added, disabled and revoked, and its credential is never returned. A preset refuses a plain `http://` address. |
| Gateways | Registering shows the sync token once; rotating gives a new one; disabling works. At least one gateway of the installation is online. |
| Gateway groups | A group made in Gateways; an agent moved into it is refused by the installation's gateway (in General) after the sync, and accepted again once back (ADR-0030). |
| Brand | The owner sets a color and a logo in Marca and publishes: the console takes its colors and logo at once; an SVG is refused whatever it is called (ADR-0031). |
| Agents | A new agent key is refused before the sync and accepted after it through the gateway; the request then shows up in the console's usage for the agent (the gateway reports it); once revoked the key is refused again. |
| People and roles | The owner creates an auditor, who can read but not change anything: the buttons that would change something are hidden, and the API answers 403. |
| My account | Changing the password works and the old one stops working. |
| Deactivation | Deactivating a person ends their session at once. |
| Second factor | A new Admin can only reach the account page until they set it up (QR, key, a wrong and a right code, ten recovery codes); the next sign-in asks for a code; a recovery code works once; the owner resets it and the admin's session ends. |
| Audit log | Everything above is recorded, refusals included; the filter shows only refusals. |
| Sign-out | The session ends on the server too, not just in the browser. |

Everything the test creates carries `e2e-<run>` in its name and is revoked,
disabled or deactivated at the end, even when a step fails. It also signs in
once with a wrong password as the owner (one of the ten attempts allowed in
15 minutes). Each code from an authenticator works once, so the test may
wait up to 30 s for the next one when it signs the owner in again.

## Against a running installation

```sh
cd control-plane/e2e
npm ci
npx playwright install --with-deps chromium   # once

STRATUM_E2E_CONSOLE_URL=https://console.example.com \
STRATUM_E2E_GATEWAY_URL=https://gateway.example.com \
STRATUM_E2E_EMAIL=owner@example.com \
STRATUM_E2E_PASSWORD='...' \
STRATUM_E2E_TOTP_SECRET='...' \
npx playwright test
```

| Variable | Default | |
|---|---|---|
| `STRATUM_E2E_CONSOLE_URL` | required | The console. |
| `STRATUM_E2E_EMAIL`, `STRATUM_E2E_PASSWORD` | required | An Owner of the organization. |
| `STRATUM_E2E_TOTP_SECRET` | required for an Owner with a second factor | The Owner's authenticator key (base32), from which the test computes codes. Owners must have one: set it up with `stratum-admin enroll-mfa --secret-stdin`. |
| `STRATUM_E2E_GATEWAY_URL` | none | A gateway synced with that console. Without it the gateway steps are skipped. |
| `STRATUM_E2E_TEAM` | `Engineering` | Team for the test agent; its policy must allow the model below. |
| `STRATUM_E2E_MODEL` | `ollama/mock-1` | Model the agent calls through the gateway. |
| `STRATUM_E2E_SYNC_TIMEOUT_S` | `60` | How long a key change may take to reach the gateway (the sync interval is 30 s, ±20%). |
| `STRATUM_E2E_WEBHOOK_RECEIVER` | none | `1` when the console can post to `http://127.0.0.1` on the machine running the test (`STRATUM_WEBHOOK_ALLOW_HTTP=true`, `STRATUM_WEBHOOK_ALLOW_NETWORKS=127.0.0.1/32`, as `run-local.sh` starts it): the webhook step then checks that the test event arrives signed. Without it, only that it is queued. |
| `STRATUM_E2E_INSECURE_TLS` | `false` | `true` accepts a self-signed console certificate. |
| `STRATUM_E2E_CHROMIUM` | Playwright's | Path to another Chromium build. |

The HTML report is written to `report/` (`npx playwright show-report report`);
screenshots and traces of failed steps to `results/`.

On the GCP reference deployment: `make test-console` in `deploy/gcp`.

## Against a stack started here

`run-local.sh` starts the console, a gateway and the mock LLM against a
PostgreSQL database with every migration applied, and runs the test. CI runs
it on every pull request. It changes the database (owner password, policies,
providers), so use a throwaway one:

```sh
DATABASE_URL=postgres://stratum:stratum@localhost:5432/stratum control-plane/e2e/run-local.sh
```

It needs Node.js, Go, `psql`, `jq`, `openssl`, `base32` and `python3`, and ports 3125, 8080,
18090 (a mock identity provider, `mock-idp.mjs`, for signing in with SSO), 20128 and 20129.
