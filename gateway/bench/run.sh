#!/usr/bin/env bash
# The capacity bench (decided 2026-12-21): how many requests per second one
# gateway CPU takes with the gateway's own time under p50 1 ms and p99 3 ms.
#
#   gateway/bench/run.sh [stratum-bench flags...]
#
# Builds the gateway, the mock LLM (answering at once) and stratum-bench,
# runs the gateway alone on one CPU (taskset + GOMAXPROCS=1), the mock and
# the load on the others, with the policy of a real team: PII and DLP on.
# Needs Go and 2 CPUs or more. STRATUM_BENCH_OUT keeps the result JSON.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
WORK="$(mktemp -d)"
trap 'kill $(jobs -p) 2>/dev/null || true; rm -rf "$WORK"' EXIT

# The gateway on CPU 0, the mock on CPU 1, the load on the rest: with fewer
# than 4 CPUs the mock and the load share one, and the result is only a
# floor (the bench says "limited by: load generator").
CPUS=$(nproc)
if (( CPUS < 2 )); then echo "the bench needs 2 CPUs or more (this has $CPUS)" >&2; exit 1; fi
if (( CPUS >= 4 )); then MOCK_CPUS=1; LOAD_CPUS="2-$((CPUS - 1))"; else MOCK_CPUS="1-$((CPUS - 1))"; LOAD_CPUS="$MOCK_CPUS"
  echo "only $CPUS CPUs: the mock and the load share them, the result is a floor" >&2; fi

(cd "$ROOT/gateway" && go build -o "$WORK/gateway" ./cmd/stratum-gateway && go build -o "$WORK/bench" ./cmd/stratum-bench)
(cd "$ROOT/deploy/gcp/mock-llm" && go build -o "$WORK/mock" .)

KEY="aig_sk_bench_$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
HASH=$("$WORK/gateway" hash-key "$KEY")
sed -e "s/@HASH@/$HASH/" "$ROOT/gateway/bench/config.json" > "$WORK/config.json"

MOCK_LATENCY_MS=0 taskset -c "$MOCK_CPUS" "$WORK/mock" > "$WORK/mock.log" 2>&1 &
GOMAXPROCS=1 STRATUM_CONFIG_FILE="$WORK/config.json" STRATUM_SNAPSHOT_PATH="$WORK/snap" \
  STRATUM_LISTEN_ADDR=127.0.0.1:20128 STRATUM_ADMIN_ADDR=127.0.0.1:9090 STRATUM_LOG_LEVEL=warn \
  STRATUM_MAX_INFLIGHT=100000 taskset -c 0 "$WORK/gateway" > "$WORK/gateway.log" 2>&1 &
for _ in $(seq 50); do curl -fsS http://127.0.0.1:9090/readyz >/dev/null 2>&1 && break; sleep 0.2; done

taskset -c "$LOAD_CPUS" "$WORK/bench" -key "$KEY" -cpus 1 ${STRATUM_BENCH_OUT:+-out "$STRATUM_BENCH_OUT"} "$@"
