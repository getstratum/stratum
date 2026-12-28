#!/bin/sh
# Installs kubeconform from its GitHub release into DIR, checked against a
# pinned SHA-256. CI used `go install`, which also asks the Go module
# proxy and the checksum database about newer versions; a transient error
# there (sum.golang.org, HTTP/2 INTERNAL_ERROR) failed the job.
#
#   scripts/install-kubeconform.sh DIR
#
# To upgrade: change VERSION and SHA256 (the release's CHECKSUMS file,
# kubeconform-linux-amd64.tar.gz).
set -eu
VERSION=v0.6.7
SHA256=95f14e87aa28c09d5941f11bd024c1d02fdc0303ccaa23f61cef67bc92619d73

dest="${1:?usage: install-kubeconform.sh DIR}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
curl -fsSL --retry 3 --retry-all-errors -o "$tmp/kubeconform.tar.gz" \
  "https://github.com/yannh/kubeconform/releases/download/${VERSION}/kubeconform-linux-amd64.tar.gz"
echo "${SHA256}  $tmp/kubeconform.tar.gz" | sha256sum -c - >/dev/null
tar -xzf "$tmp/kubeconform.tar.gz" -C "$tmp" kubeconform
mkdir -p "$dest"
install -m 0755 "$tmp/kubeconform" "$dest/kubeconform.bin"

# kubeconform downloads each schema from raw.githubusercontent.com, and a
# download that fails three times (it happens, 2026-12-26 and 12-28) fails
# the job with every manifest valid. The wrapper keeps the schemas in a
# cache for the rest of the job (each render asks for the same ones again)
# and, only when a schema could not be downloaded, tries again twice. An
# invalid manifest fails at once, as before.
cat > "$dest/kubeconform" <<'WRAP'
#!/bin/sh
set -u
bin="$(dirname "$0")/kubeconform.bin"
cache="${KUBECONFORM_CACHE:-${HOME}/.cache/kubeconform}"
for a in "$@"; do case "$a" in -v|-h|-help) exec "$bin" "$@" ;; esac; done
mkdir -p "$cache"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
# Without files to check, the manifests come on stdin: keep them to retry.
files=no
for a in "$@"; do case "$a" in -*) ;; *) [ -e "$a" ] && files=yes ;; esac; done
[ "$files" = yes ] || cat > "$tmp/stdin"
for try in 1 2 3; do
  if [ "$files" = yes ]; then "$bin" -cache "$cache" "$@" > "$tmp/out" 2>&1; else "$bin" -cache "$cache" "$@" < "$tmp/stdin" > "$tmp/out" 2>&1; fi
  rc=$?
  cat "$tmp/out"
  [ "$rc" -eq 0 ] && exit 0
  grep -q 'failed downloading schema' "$tmp/out" || exit "$rc"
  [ "$try" -lt 3 ] && { echo "kubeconform: a schema did not download; trying again in 20 s ($try/3)" >&2; sleep 20; }
done
exit "$rc"
WRAP
chmod 0755 "$dest/kubeconform"
"$dest/kubeconform" -v </dev/null
