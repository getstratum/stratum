# Capacity bench

How many requests per second one gateway CPU takes while the gateway's
own time on each stays under **p50 1 ms and p99 3 ms** (decided
2026-12-21). The number sets what a gateway reports as its capacity
(`STRATUM_CAPACITY_RPS_PER_CPU`, times its CPUs) and what Gateways in the
console compares its traffic with.

```sh
gateway/bench/run.sh                        # prints each step and the capacity
STRATUM_BENCH_OUT=result.json gateway/bench/run.sh -baseline gateway/bench/baseline.json
```

`run.sh` builds the gateway, the mock LLM and `stratum-bench`, and runs
the gateway alone on one CPU (`taskset -c 0`, `GOMAXPROCS=1`) with the
policy of a real team (PII redacted, DLP blocking, `config.json`), the
mock (answering at once) on the next CPU and the load on the rest. It
needs Go and 2 CPUs; with fewer than 4 the mock and the load share CPUs
and the result is only a floor.

## What it measures

- **The gateway's own time**, from its `/metrics`
  (`stratum_gateway_overhead_seconds`), not timed from outside: the load
  generator's own delays do not count.
- **What the client sees**, the whole request with the mock and the
  loopback. It catches what the gateway's own measure cannot: a request
  waiting for a CPU before the gateway starts on it. A step fails above
  twice the p99 target.
- **The gateway's CPU** (`stratum_gateway_cpu_seconds_total`), to tell the
  two apart: a step that misses with the gateway under 85 % of its CPU was
  stopped by this machine, and the result says `limited_by: load
  generator` (the capacity is at least the number).

The rates go up in steps (open loop, as real clients do not wait for each
other) until one has errors, falls short of its rate, or misses a target.
The capacity is the last step that passed.

## In CI

The `gateway capacity` job of `ci.yml` runs it on every change to code and
fails when the capacity per CPU drops more than 25 % against
`baseline.json`. GitHub's shared runners vary, hence the margin. To move
the baseline, take the job summary's JSON of a clean run on `main` and
commit it here, saying why in the commit.

`baseline.json` is the first CI run on `main` (2026-12-22): 3200 requests
per second per CPU, stopped by the gateway's CPU, so a run under 2400 fails.

## Prompt size

PII and DLP scan every string of the request, so the gateway's own time
grows with the prompt. `-prompt-kb N` sends a support conversation of
about N KB (instructions, turns with mail addresses, phones, order ids
and a card's last digits) instead of the short question. Each request
ends with a turn of its own, as in a real conversation: the history
repeats from request to request (and the gateway's scan cache answers
it) and the last message is new. Measured on a 2-CPU machine
(2026-12-22), with PII redacting and DLP blocking:

| Prompt | Gateway's own time, p50 / p99 | CPU per request |
|---|---|---|
| short (0.3 KB) | 0.1 ms / 0.25 ms | 0.3 ms |
| 8 KB | 0.38 ms / 1 ms | about 0.8 ms |
| 32 KB | 0.93 ms / 4 ms | about 1.7 ms |
| 64 KB | 1.8 ms / 6 ms | about 2.6 ms |

Up to about 8 KB the gateway stays well within its target; from 32 KB
the p50 still does, the p99 not yet: decoding and encoding the body
remains, and grows with it. The first request of a long conversation
the gateway has not seen pays the whole scan. The CI job runs both the
short prompt and 8 KB (`baseline-8kb.json`), and
`STRATUM_CAPACITY_RPS_PER_CPU` (1000) is about what one CPU takes with
8 KB prompts.
