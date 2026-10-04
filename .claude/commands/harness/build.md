---
name: "Harness: Build"
description: "Confirm an OpenSpec change with the human, then orchestrate implementation (tiered subagents) and review"
argument-hint: "<change-name>"
allowed-tools: Bash(openspec:*), Bash(scripts/harness/*:*), Bash(git:*), Bash(gh:*), Bash(npm:*), Bash(npx:*)
---

Read the `Mode:` line in AGENTS.md. The "PR mode" part of step 4 applies only in `Mode: pr`; in `Mode: local` never push. In both modes work on branch `change/<name>`; touch `main` only for the human-confirmed merge and archive in step 4.

You are the **orchestrator** for OpenSpec change `$ARGUMENTS`. Read `AGENTS.md` first; it defines the roles, models and rules. If no change name was given, run `openspec list --json` and ask which one.

## 1. Gate: validate and get human confirmation

1. `openspec validate "<name>" --strict`. On errors, stop and report; do not fix specs yourself.
2. Read proposal, delta specs, design, tasks. Every task in `tasks.md` must carry a tier tag `[S]`/`[M]`/`[L]` (plus `[UI]` where relevant) and say which spec scenarios it covers. If tags are missing, propose them to the human as a `tasks.md` edit; do not apply without a yes.
3. Compute `scripts/harness/spec-fingerprint.sh "<name>"`. If `openspec/changes/<name>/.approved` exists and matches, skip to step 2 and say so.
4. Otherwise present a concise summary to the human: what changes (requirement-level adds/modifies/removes from the delta specs), task list with tiers, open risks, and which UI tasks lack a `design/<name>/` handoff. Then ask for confirmation with AskUserQuestion (options: confirm / needs changes). Only on "confirm", write the fingerprint into `openspec/changes/<name>/.approved`, then create the work branch `change/<name>` from `main` if it does not exist (`git switch -c`; in `Mode: pr` from an up-to-date `main`). Commit the planning artifacts there first as `docs(spec): <name>` if uncommitted. Never work on `main`. On "needs changes", stop and hand back to the proposal flow (`/opsx:update`).

No code is written before this file exists with a matching fingerprint. If artifacts change mid-build (fingerprint mismatch), stop and re-confirm.

## 2. Plan the dispatch

Use `openspec instructions apply --change "<name>" --json` for the task list and context files. Group tasks into dependency order. Independent tasks touching disjoint files may run in parallel (multiple Agent calls in one message); tasks touching the same files run sequentially. `[UI]` tasks without a design handoff are skipped and reported, not guessed.

## 3. Per task: implement → review → fix

1. **Route** by tier: `[S]` → `implementer-light`, `[M]` → `implementer`, `[L]` → first try to split into `[S]`/`[M]` pieces (tell the human if the split changes tasks.md); what cannot be split safely (e.g. major refactorings) → `implementer-senior`.
2. **Brief the implementer** with only what it needs: task text, the exact spec scenarios, relevant design notes, file paths, the design handoff path for `[UI]`, and the test requirement. Do not pass the whole change.
3. If it replies `ESCALATE`/`BLOCKED`: escalate one tier (light → implementer → senior), or stop and ask the human if the cause is the spec. A spec gap is never patched by an agent.
4. **Review**: dispatch `reviewer` with the task, scenarios and the diff scope. On `CHANGES_REQUESTED`, send must-fix items back to the implementer (one tier up after the second failed round). Max two fix rounds per tier, then stop and ask the human; there is no tier above senior.
5. On `APPROVE`: run `npm run check` (see AGENTS.md for environment handling); if it fails, do not commit, send findings back via the normal fix loop (escalation rules apply). On success, tick the task in `tasks.md` and make one conventional commit for the task (on `change/<name>`).

## 4. Finish and open the PR

**Local mode:**

1. Run `npm run check`; all must pass (per the rule in AGENTS.md, environment reasons are reported, not skipped).
2. Dispatch `reviewer` once over the whole branch diff (`git diff main...HEAD`) for integration problems across tasks; fix via the normal loop. After any fixes, re-run `npm run check` before step 4.
3. Report the commit list (`git log --oneline main..HEAD`) and the usual summary (tasks done/skipped/blocked, tests added, model per task, reviewer nits, spec deviations).
4. **Human decision 1, merge:** ask with AskUserQuestion whether to merge `change/<name>` into local `main` (options: merge / not yet). Only on "merge": `git switch main && git merge --no-ff --no-commit change/<name>`, if it stops with conflicts, `git merge --abort` and report to the human (never resolve conflicts on `main` unasked); otherwise run `npm run check` on the merged tree; if it passes, `git commit` with message `chore: merge change/<name>`; if it fails, `git merge --abort`, do not merge, and send findings back through the fix loop / report to the human.
5. **Human decision 2, archive:** after the merge, ask with AskUserQuestion whether to archive the spec (options: archive / not yet). Only on "archive": run `/opsx:archive` on `main`, run `npm run check`, and only if it passes commit the result as `docs(spec): archive <name>` (on failure, do not commit; report to the human). Never archive without that yes.

**PR mode:**

1. Run `npm run check`; all must pass (per AGENTS.md, environment reasons are reported, not skipped).
2. Dispatch `reviewer` once over the whole branch diff (`git diff origin/main...HEAD`) for integration problems across tasks. On `CHANGES_REQUESTED`, fix via the normal loop.
3. Verify the push target: `git remote get-url origin` must belong to an approved org (see AGENTS.md); otherwise stop and tell the human. Push `change/<name>` and open the PR with `gh pr create` (body per AGENTS.md: summary, spec link, tasks with tier/model, test evidence, reviewer verdicts).
4. Run `scripts/harness/pr-risk.sh "<name>"`.
   - `AUTO` and CI is green or pending: `gh pr merge --auto --squash --delete-branch`, report that it will merge once checks pass.
   - `HUMAN`: do not merge. Put the reasons in the PR description and report them to the human.
5. Report: PR link, tasks done/skipped/blocked, tests added, model used per task, reviewer nits, spec deviations (should be none), and the merge decision.
6. After the PR is merged, offer `/opsx:archive` on a new `archive/<name>` branch and PR (always HUMAN). Never archive or merge a HUMAN PR on your own.

## Guardrails

- Never edit `openspec/specs/`, `requirements.md`, or the change's spec artifacts during build.
- In `Mode: pr`, never commit, push or merge to `main` directly. In every mode, never force-push, and never push in `Mode: local`.
- Never mark a task done without passing tests and a reviewer `APPROVE`.
- Prefer the cheaper tier; escalate on evidence, not by default.
