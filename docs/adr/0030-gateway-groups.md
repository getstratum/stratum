# ADR-0030: Gateway groups: which gateways hold which agents, and with which providers

- **Status:** Accepted
- **Date:** 2026-12-16

## Context

An organization runs workloads of different weight: a sales assistant, a
team that answers customers, an agent that reads clinical or banking data.
The heavier ones are often meant to run on gateways of their own, in a
network segment with stricter controls (ADR-0029 put gateways in the
customer's network).

Today that separation exists only in where each application points. The
console gives every gateway of an organization the same snapshot
(`lib/sync.js` filters by organization only):

- every API key of every team and agent;
- every team's policy and the people directory;
- every provider credential, decrypted, and every MCP server's and
  guardrail's credential.

So a gateway placed in a DMZ for a minor application holds, in memory and
in its encrypted snapshot on disk, the provider keys that the critical
workload uses; and any Stratum key works on any gateway of the
organization. A critical agent can be pointed at the least controlled
gateway, and nothing in Stratum says so. Whoever compromises one gateway
holds the organization's credentials.

Routing requests between gateways is not the problem: the application
chooses the URL, and that stays so.

## Decision

1. **Gateway groups.** An organization has groups of gateways; every
   gateway belongs to exactly one (chosen when it is registered, changeable
   later). Each organization starts with one group, "General", that holds
   every existing gateway: nothing changes until someone makes a second
   group.

2. **The unit is the agent.** Each agent belongs to exactly one group
   (default "General"); its key goes only to that group's gateways. People's
   keys, the portal and Stratum Enterprise stay in "General", as today:
   what needs isolation is a workload, and workloads are agents. One group
   per agent keeps the isolation real (an agent in two groups would put its
   key in both); high availability is several gateways in the same group,
   in several zones or regions.

3. **What else a group receives.** The policies of the teams its agents
   belong to (a policy is rules, not secrets, and the agent is enforced by
   its team's policy wherever it runs), those teams' usage this month, and
   the people directory when one of its agents delegates (ids and teams
   only, as today). A team's quota and budget are enforced in every group
   that serves it, each counting its own usage plus what the console
   reports, as between gateways without a shared Valkey today: an overrun
   is bounded by the sync interval.

4. **Provider configs, MCP servers and guardrails say in which groups they
   are available** (default: all). A group's gateways receive only those,
   so the critical group can hold a provider the others never see, and the
   others hold nothing of it. Model aliases are sent as today; a target
   whose provider is not in the group fails there as an unavailable model.
   The models listed in `/v1/models` follow the group's providers.

5. **Several configs of one provider.** A provider can have several
   configs in an organization, each with a name ("Azure OpenAI, private
   endpoint"; "Azure OpenAI, public"), as long as **no group has two
   enabled configs of the same provider**: a gateway still has one config
   per provider, so it never has to choose, and the router does not
   change. The unique index on `(org_id, provider)` goes; the console
   checks the rule whenever a config's groups or state change, and a new
   config of a provider that already has one asks in which groups it goes
   (`POST /api/internal/providers` with `add: true`; without it, a provider
   with one config has it replaced, as before). Which config served a
   request follows from its gateway's group. From 1.4 (migration 077) a
   config can be **only for routes**: a route target names it, requests to
   the provider by name never reach it, and it does not count for this
   rule, so the router still never has to choose. Requests record the
   config that answered.

6. **Enforcement falls out of scope.** A key that is not in a gateway's
   snapshot is unknown there: 401, as any unknown key. No new check on the
   request path.

7. **How the console sends a group's snapshot.** `buildSyncResponse` takes
   the gateway's group:
   - rows in scope go as today;
   - rows out of scope go as **revocations without content** (id,
     `revoked: true`, empty hash, no label, no team); deltas carry them
     when an agent or a provider config leaves the group, and a full sync
     carries them for every row out of scope, as it does for removed keys.
     So a gateway never sees a key hash, a name or a credential of another
     group, only that some ids exist; and the snapshot guard
     (`STRATUM_SNAPSHOT_MAX_DROP_RATIO`, which only counts keys that vanish
     without a revocation) is not tripped by moving many agents out;
   - moving an agent between groups moves the version of its key, and
     changing where a provider config, MCP server or guardrail is
     available moves its version, so the next delta of both groups
     carries the change. The gateway needs no change.

8. **The console shows it.** Gateways lists them by group, with each
   group's health (gateways syncing, versions running) and what it holds
   (agents, providers). Agentes says each agent's group, and an agent is
   moved there. Requests says the gateway that served each request and its
   group, and filters by group (each request already records its gateway,
   `request_logs.instance_id`); Consumo by group comes later. Every change
   of group, scope or availability goes to the Audit log.

9. **Who changes it:** Owners and Admins (`gateways.manage`); a Team
   manager edits their agents but not their group.

10. **A gateway that changes group** gets its next sync built from scratch
    (`data_plane_instances.resync_version`, migration 071): what is out of
    its new group arrives as revocations at once, not at its next full
    resync.

## Requirements per group (later, its own ADR)

A group could also state what its gateways must meet, and the console mark
the ones that do not: a minimum version (the console sees it), policies of
its agents' teams with PII and DLP on `block`, decision services required.
Mutual TLS is not visible to the console (the proxy terminates it,
ADR-0029) and would stay a deployment rule.

## Left out

- **People, the portal and Stratum Enterprise** stay in "General". A
  person's key working only on some gateways, or a portal for a group, can
  come later on the same mechanism.
- **A default group per team** for its new agents: convenient, not needed
  to start.
- **Consumo by group**, a plan's cap on groups, and setting an agent's
  group through the API v1 (it reads it): later.

## Consequences

- A compromised or misplaced gateway exposes only its group's agent keys
  and credentials; a critical agent cannot run on a gateway outside its
  group, and its provider credentials live only there.
- A provider reached two ways (a private endpoint for one group, the
  public one for the rest) is two configs, not a custom provider.
- The sync is per group, not per organization: the console builds it per
  gateway already, so its cost does not change, but the filter is in every
  query of `lib/sync.js`. A mistake there either leaves agents without
  service or hands a gateway what it should not have: every query gets a
  test with two groups.
- One more concept in the console. With one group, nothing of it shows
  beyond the gateway's group in Gateways.

## ISO/IEC 42001

A.4.5 (system and computing resources) and A.6.2.6 (operation and
monitoring): the resources each AI system runs on are separated and
documented, and the record of who changed that is kept. A.9.4 (intended
use): a system cannot be used outside the infrastructure meant for it.
