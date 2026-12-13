#!/usr/bin/env bash
# Regenerates data/blocklist.txt from the pinned Pwdb list.
#
#   devenv shell -- ./scripts/generate-blocklist.sh
#
# The source is pinned to the SecLists commit the list was taken from and its
# checksum is checked before anything is written, so a run either reproduces
# the committed file byte for byte or fails. The filtering is done by
# examples/generate-blocklist.rs, the same code that checks passwords at
# sign-up. Needs only curl and cargo; the build itself needs no network.

set -euo pipefail
shopt -s nullglob

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd)

SOURCE_URL=https://raw.githubusercontent.com/danielmiessler/SecLists/d5bda8ae2d59ef644dec34d6da5e76f78d62f807/Passwords/Common-Credentials/Pwdb_top-10000000.txt
SOURCE_SHA256=18dc49ca32b62455a61e3398f4ab9f93eb700ff142fa0d4b9fd11a727f3b80e4
OUTPUT=${1:-$REPO_ROOT/data/blocklist.txt}

log() { printf '==> %s\n' "$*" >&2; }
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null || fail "curl is not on PATH"
command -v cargo >/dev/null || fail "cargo is not on PATH; run in 'devenv shell'"

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT

log "downloading the pinned source ($SOURCE_URL)"
curl -fsSL --retry 3 -o "$tmp" "$SOURCE_URL" || fail "could not download the source"

log "checking the source's sha256"
printf '%s  %s\n' "$SOURCE_SHA256" "$tmp" | sha256sum -c --quiet - || fail "the source is not the pinned file"

log "filtering into $OUTPUT"
cargo run --quiet --manifest-path "$REPO_ROOT/Cargo.toml" \
  --example generate-blocklist <"$tmp" >"$OUTPUT.tmp" || fail "the filter failed"
mv "$OUTPUT.tmp" "$OUTPUT"

log "$(wc -l <"$OUTPUT") entries, $(wc -c <"$OUTPUT") bytes"
