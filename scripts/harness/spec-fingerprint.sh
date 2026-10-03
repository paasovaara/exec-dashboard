#!/usr/bin/env bash
# Prints a sha256 fingerprint of a change's planning artifacts (proposal, design,
# tasks, delta specs). The harness stores it in .approved when the human confirms
# the spec; if the fingerprint later differs, the approval is void.
set -euo pipefail
dir="openspec/changes/${1:?usage: spec-fingerprint.sh <change-name>}"
[ -d "$dir" ] || { echo "no such change: $dir" >&2; exit 1; }
find "$dir" -type f \( -name proposal.md -o -name design.md -o -name tasks.md -o -path '*/specs/*' \) \
  ! -name .approved | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256 | cut -d' ' -f1
