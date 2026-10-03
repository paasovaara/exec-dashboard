#!/usr/bin/env bash
# Decides whether a change branch may be auto-merged or needs human review.
# Usage: pr-risk.sh <change-name> [base-ref]   (run on the change branch)
# Prints "AUTO" or "HUMAN" on the first line, then one reason per line (HUMAN only).
# Deterministic on purpose: merge policy must not depend on an LLM's judgment.
set -euo pipefail
change="${1:?usage: pr-risk.sh <change-name> [base-ref]}"
base="${2:-origin/main}"
MAX_FILES=5
MAX_LINES=150
reasons=()

# Paths where a mistake is costly or the human must always look.
sensitive='^(openspec/specs/|requirements\.md$|package\.json$|package-lock\.json$|apps/[^/]+/package\.json$|packages/[^/]+/package\.json$|infra/|\.github/|\.claude/|AGENTS\.md$|CLAUDE\.md$|scripts/harness/|supabase/|\.env)|(^|/)(auth|sync|migrations?)[^/]*(/|\.)'

files=$(git diff --name-only "$base"...HEAD)
[ -n "$files" ] || { echo "HUMAN"; echo "empty diff"; exit 0; }

# Planning artifacts of this change are human-approved separately; exclude from size limits.
code_files=$(echo "$files" | grep -v "^openspec/changes/$change/" || true)
n_files=$(echo "$code_files" | grep -c . || true)
n_lines=$(git diff --numstat "$base"...HEAD -- . ":(exclude)openspec/changes/$change" \
  | awk '{a+=$1; d+=$2} END {print a+d+0}')

[ "$n_files" -le "$MAX_FILES" ] || reasons+=("$n_files files changed (limit $MAX_FILES)")
[ "$n_lines" -le "$MAX_LINES" ] || reasons+=("$n_lines lines changed (limit $MAX_LINES)")

hits=$(echo "$files" | grep -E "$sensitive" || true)
[ -z "$hits" ] || reasons+=("touches sensitive paths: $(echo "$hits" | tr '\n' ' ')")

tasks="openspec/changes/$change/tasks.md"
if [ -f "$tasks" ] && grep -q '\[L\]' "$tasks"; then reasons+=("change contains [L] tasks"); fi
if [ -f "$tasks" ] && grep -q '\[UI\]' "$tasks"; then reasons+=("change contains [UI] tasks (visual sign-off)"); fi
[ -d .github/workflows ] || reasons+=("no CI workflows; nothing independent verifies the tests")

if [ ${#reasons[@]} -eq 0 ]; then echo "AUTO"; else echo "HUMAN"; printf '%s\n' "${reasons[@]}"; fi
