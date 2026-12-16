# ADR-0029: Gateways outside the console's network: one way in, and mutual TLS

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

A gateway in a customer's network, with the console hosted elsewhere, is
the hybrid offer: the customer's text stays in their network, only
configuration and usage metadata cross it. The gateway never receives
connections from outside: it calls the console (sync, usage, the MCP
catalog, people's tokens), all on `STRATUM_CP_URL`, over HTTPS. So the
machine needs no public address, only a way out on 443, often through the
customer's HTTP proxy.

What the console has to answer from the internet is then the four routes
gateways call, `/api/internal/sync`, `/usage`, `/mcp-catalog` and
`/person-token`. Each asks for the gateway's sync token: 256 bits, stored
as a hash, rotated or revoked in Gateways. Deployments so far kept those
routes off the internet (the demo answered them with 404 from outside) and
let only the gateways inside the console's network reach them.

Allowing them by source address does not work for a customer whose way out
has no fixed address, and is weak when it does (a shared NAT). A VPN to
the console's network works but is more to run for each customer.

## Decision

1. **One way in for gateways**, on its own name (`sync.<domain>` in the
   guides), answering only those four routes; the console's name keeps
   refusing them from outside. It is where whatever stands in front of the
   console asks gateways for more than their token.
2. **Mutual TLS there**, terminated by that proxy (Caddy, nginx, an
   ingress or a cloud load balancer), against a CA for gateways. The
   gateway presents a certificate from `STRATUM_CP_CLIENT_CERT` and
   `STRATUM_CP_CLIENT_KEY`, the same for all its calls to the console. It
   reads the files again when they change (checked at most every 30 s), so
   a renewal needs no restart; a file that does not load keeps the
   certificate in use, with an error in the log. It warns in the log from
   14 days before the certificate expires, and exposes the date in
   `stratum_cp_client_cert_expiry_timestamp_seconds`.
3. **`STRATUM_CP_CA_FILE`**: the roots trusted for the console's
   certificate, instead of the system's, for a console behind a private CA.
   Like `STRATUM_VALKEY_CA_FILE` (ADR-0011).
4. **The calls to the console keep the proxy from the environment**
   (`HTTPS_PROXY`, `NO_PROXY`), now through one transport.
5. A certificate or a CA file with a plain `http://` URL, a certificate
   without its key, and a key that is not the certificate's are
   configuration errors at boot.
6. The Helm chart mounts the certificate from a `kubernetes.io/tls` Secret
   (`controlPlane.clientCertSecret`), whole and without `subPath`, so a
   renewal by cert-manager reaches the pods; the CA from a ConfigMap
   (`controlPlane.caConfigMap`).

## The certificate and the token

The certificate says the caller may talk to the console's way in for
gateways; the sync token says which gateway it is, and what it receives.
Revoking one gateway is revoking its token in Gateways, at once. A
certificate is revoked by its expiry (short lives: 90 days in the guides),
or at once by trusting single certificates instead of the CA where the
proxy allows it (Caddy's `trusted_leaf_cert_file`). The console does not
see the certificate and does not check it against the token: that would
need the proxy to pass it on in a header the console trusts, for a check
the token already does.

## Consequences

- A gateway in a network without a public address, behind NAT or a proxy,
  syncs with a console on the internet, and a stolen sync token alone is
  not enough to call the console.
- One more secret per gateway, with an expiry to watch.
- Proxies that terminate TLS before the console's (a corporate TLS
  inspection proxy on the customer's side) break mutual TLS: the console's
  name has to be left out of the inspection.
- Without a certificate nothing changes: the setting is optional.

## ISO/IEC 42001

A.4.5 (system and computing resources) and A.6.2.6 (operation and
monitoring): the link that carries the configuration and the usage records
of the AI systems is authenticated in both directions.
