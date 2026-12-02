#!/usr/bin/env bash
# helm dependency update, tried again when a download fails on the way.
#
#   scripts/helm-deps.sh deploy/helm/stratum
#
# The umbrella chart pulls Valkey's chart from a GitHub release; GitHub's
# download links are signed and short-lived, and now and then one answers
# "618 jwt:expired" (or a 5xx) before the download starts. That is not the
# chart's fault: try again, three times in all, waiting a little longer
# each time. A chart that is wrong fails the same way every time, and so
# fails here too.
set -euo pipefail

chart="${1:?usage: helm-deps.sh <chart dir>}"
for attempt in 1 2 3; do
  if helm dependency update "$chart"; then
    exit 0
  fi
  [ "$attempt" = 3 ] && break
  wait=$((attempt * 15))
  echo "helm dependency update failed (attempt $attempt of 3); again in ${wait}s" >&2
  sleep "$wait"
done
echo "helm dependency update failed 3 times" >&2
exit 1
