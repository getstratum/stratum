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
fails when the capacity per CPU drops more than 40 % against
`baseline.json`. GitHub's shared runners vary, hence the margin: on
2026-12-24 the same gateway took 3200 requests per second per CPU on one
runner (3200 at 73 % of its CPU) and 9600 to 12000 on others (3200 at
25 %). The baseline is the slowest runner seen with no regression (4800,
oss-0210), and the margin covers one slower still; it was 25 % until that
run failed. When a slow runner fails it again, widen the margin rather
than lowering the baseline, and look at the gateway's CPU per request in
the log first: a step's CPU share at the same rate tells a slower runner
from slower code. To move the baseline, take the job summary's JSON of a
clean run on `main` and commit it here, saying why in the commit.

The job's rates go well past what a runner has taken so far: a result
that says `limited_by: rates` passed every step and only shows the list
ended, not the gateway's limit. Lengthen the list before taking such a
run as a baseline.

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

| Prompt | Gateway's own time, p50 / p99 |
|---|---|
| short (0.3 KB) | 0.1 ms / 0.25 ms |
| 8 KB | 0.18 ms / 0.5 ms |
| 32 KB | 0.36 ms / 0.8 ms |
| 64 KB | 0.40 ms / 1.2 ms |
| 300 KB (an agent) | 1.8 ms / 3.5 to 4.5 ms |

The gateway does not rebuild the body: it decodes only the top level,
passes the members it does not change as the client sent them, and PII
and DLP walk the JSON's bytes, rewriting only the strings they redact.
Up to 64 KB it stays within its target; at 300 KB, the size of an agent
that resends its history, the p50 is about 1.8 ms and the p99 over 3 ms:
what is left is hashing each string for the cache and walking the body.
The first request of a long conversation the gateway has not seen pays
the whole scan. The CI job runs the short prompt and 8 KB with a
baseline (`baseline-8kb.json`) and reports 300 KB without one;
`STRATUM_CAPACITY_RPS_PER_CPU` (1000) is below what one CPU takes with
8 KB prompts.

The gateway sets Go's collector for these requests at start, unless the
environment already does: `GOGC=200` and, when the container has a
memory limit, `GOMEMLIMIT` at 90 % of it (300 KB on one CPU: p99 7.9 ms
at Go's 100, 4.8 ms at 200). It logs what it set.
