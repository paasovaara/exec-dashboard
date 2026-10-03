---
name: "Harness: Build"
description: "Confirm an OpenSpec change with the human, then orchestrate implementation (tiered subagents) and review"
argument-hint: "<change-name>"
allowed-tools: Bash(openspec:*), Bash(scripts/harness/*:*), Bash(git:*), Bash(gh:*), Bash(npm:*), Bash(npx:*)
---

Read the `Mode:` line in AGENTS.md. Steps marked **(pr)** apply only in `Mode: pr`; in `Mode: local` skip them, work on local `main`, and never push.

You are the **orchestrator** for OpenSpec change `$ARGUMENTS`. Read `AGENTS.md` first; it defines the roles, models and rules. If no change name was given, run `openspec list --json` and ask which one.

## 1. Gate: validate and get human confirmation

1. `openspec validate "<name>" --strict`. On errors, stop and report; do not fix specs yourself.
2. Read proposal, delta specs, design, tasks. Every task in `tasks.md` must carry a tier tag `[S]`/`[M]`/`[L]` (plus `[UI]` where relevant) and say which spec scenarios it covers. If tags are missing, propose them to the human as a `tasks.md` edit; do not apply without a yes.
3. Compute `scripts/harness/spec-fingerprint.sh "<name>"`. If `openspec/changes/<name>/.approved` exists and matches, skip to step 2 and say so.
4. Otherwise present a concise summary to the human: what changes (requirement-level adds/modifies/removes from the delta specs), task list with tiers, open risks, and which UI tasks lack a `design/<name>/` handoff. Then ask for confirmation with AskUserQuestion (options: confirm / needs changes). Only on "confirm", write the fingerprint into `openspec/changes/<name>/.approved`, then **(pr)** create the work branch `change/<name>` from an up-to-date `main` (`git switch -c`; if the planning artifacts are uncommitted, commit them there first as `docs(spec): <name>`). **(pr)** Never work on `main`. In `Mode: local`, commit the planning artifacts on `main` as `docs(spec): <name>` instead (only after the confirm). On "needs changes", stop and hand back to the proposal flow (`/opsx:update`).

No code is written before this file exists with a matching fingerprint. If artifacts change mid-build (fingerprint mismatch), stop and re-confirm.

## 2. Plan the dispatch

Use `openspec instructions apply --change "<name>" --json` for the task list and context files. Group tasks into dependency order. Independent tasks touching disjoint files may run in parallel (multiple Agent calls in one message); tasks touching the same files run sequentially. `[UI]` tasks without a design handoff are skipped and reported, not guessed.

## 3. Per task: implement → review → fix

1. **Route** by tier: `[S]` → `implementer-light`, `[M]` → `implementer`, `[L]` → first try to split into `[S]`/`[M]` pieces (tell the human if the split changes tasks.md); what cannot be split safely (e.g. major refactorings) → `implementer-senior`.
2. **Brief the implementer** with only what it needs: task text, the exact spec scenarios, relevant design notes, file paths, the design handoff path for `[UI]`, and the test requirement. Do not pass the whole change.
3. If it replies `ESCALATE`/`BLOCKED`: escalate one tier (light → implementer → senior), or stop and ask the human if the cause is the spec. A spec gap is never patched by an agent.
4. **Review**: dispatch `reviewer` with the task, scenarios and the diff scope. On `CHANGES_REQUESTED`, send must-fix items back to the implementer (one tier up after the second failed round). Max two fix rounds per tier, then stop and ask the human; there is no tier above senior.
5. On `APPROVE`: run the relevant tests yourself once, tick the task in `tasks.md`, and make one conventional commit for the task (on `change/<name>` in `Mode: pr`, on local `main` in `Mode: local`).

## 4. Finish and open the PR

**Local mode:** do items 1–2, then skip the rest. Report the commit range (`git log --oneline <start-sha>..HEAD`, where `<start-sha>` is `main` at the confirm gate) with the usual summary, and ask the human to review it. Do not push, open a PR or run `pr-risk.sh`. Suggest `/opsx:archive` on `main` once the human accepts.

**PR mode:**

1. Run lint, typecheck and the full test suite; all must pass.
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
