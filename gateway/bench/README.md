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

`baseline.json` starts at 1000 per CPU, under what a 2-CPU machine
measured (3200, p99 under 0.5 ms): replace it with the first CI result.
