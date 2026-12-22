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
# Stop the gateway and the mock and wait for them: a second run right after
# (CI runs two) must find the ports free.
stop() { kill $(jobs -p) 2>/dev/null || true; wait 2>/dev/null || true; rm -rf "$WORK"; }
trap stop EXIT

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

# The ports must be free: a gateway still draining from an earlier run would
# answer the readiness check while this one fails to start.
for port in 8080 20128 9090; do
  for _ in $(seq 100); do (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null || break; sleep 0.2; done
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then echo "port $port is still taken" >&2; exit 1; fi
done

MOCK_LATENCY_MS=0 taskset -c "$MOCK_CPUS" "$WORK/mock" > "$WORK/mock.log" 2>&1 &
GOMAXPROCS=1 STRATUM_CONFIG_FILE="$WORK/config.json" STRATUM_SNAPSHOT_PATH="$WORK/snap" \
  STRATUM_LISTEN_ADDR=127.0.0.1:20128 STRATUM_ADMIN_ADDR=127.0.0.1:9090 STRATUM_LOG_LEVEL=warn \
  STRATUM_MAX_INFLIGHT=100000 STRATUM_DRAIN_DELAY=0s STRATUM_SHUTDOWN_TIMEOUT=5s \
  taskset -c 0 "$WORK/gateway" > "$WORK/gateway.log" 2>&1 &
GW=$!
ready=""
for _ in $(seq 100); do
  if ! kill -0 "$GW" 2>/dev/null; then break; fi
  if curl -fsS http://127.0.0.1:9090/readyz >/dev/null 2>&1 && (exec 3<>/dev/tcp/127.0.0.1/8080) 2>/dev/null; then ready=1; break; fi
  sleep 0.2
done
if [ -z "$ready" ] || ! kill -0 "$GW" 2>/dev/null; then
  echo "the gateway did not start:" >&2; tail -20 "$WORK/gateway.log" >&2; exit 1
fi

taskset -c "$LOAD_CPUS" "$WORK/bench" -key "$KEY" -cpus 1 ${STRATUM_BENCH_OUT:+-out "$STRATUM_BENCH_OUT"} "$@"
