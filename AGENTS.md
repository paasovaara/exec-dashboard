# Exec Dashboard — Agent Guide

Product requirements: [requirements.md](requirements.md). Specs and changes live in `openspec/` (OpenSpec, spec-driven).
Stack: TypeScript monorepo (npm workspaces): `apps/frontend`, `packages/shared`; more per requirements.md.

## The workflow

```
 /opsx:propose  ──►  HUMAN REVIEWS SPEC  ──►  /harness:build  ──►  HUMAN CONFIRMS  ──►  /opsx:archive
 (proposal, delta      (edit / approve)        gate → dispatch →     (merge into          (specs updated)
  specs, design,                                implement → review    openspec/specs)
  tasks)
```

1. **Propose** (`/opsx:propose "<idea>"`). Creates `openspec/changes/<name>/` with proposal, delta specs, design, tasks. It stops there. No code.
2. **Human reviews the spec.** Every requirement change (anything under `openspec/specs/` or `requirements.md`) goes through a change proposal and a human. Agents never edit specs directly, and never mark a spec approved on their own.
3. **Confirm gate.** `/harness:build <name>` validates the change, summarizes it, and asks the human to confirm. Only a "yes" writes `openspec/changes/<name>/.approved` (a fingerprint of the artifacts). If the artifacts change afterwards, the fingerprint no longer matches and confirmation is asked again.
4. **Build** (`/harness:build`). The main session is the **orchestrator**: it splits work by the tier tags in `tasks.md` and dispatches subagents (cheapest model that can do the job), then sends each result to the **reviewer**.
5. **Merge.** Everything happens on a branch, never on `main`. `Mode: pr`: the orchestrator opens a PR when the build is done and the merge policy below decides who merges. `Mode: local`: the human confirms the merge of `change/<name>` into local `main` (see Harness mode).
6. **Archive** (`/opsx:archive`) happens after the merge and is always human-confirmed because it merges delta specs into `openspec/specs/`. `Mode: pr`: on its own `archive/<name>` branch and PR. `Mode: local`: on `main`, after the human's yes.

## Roles and models

| Role | Agent | Model | Used for |
|---|---|---|---|
| Orchestrator | main session (`/harness:build`) | session model | gate, task routing, ticking tasks, integration, final summary |
| Light implementer | `implementer-light` | haiku | `[S]` tasks: mechanical, single-file, copy/config/rename, trivial test additions |
| Implementer | `implementer` | sonnet | `[M]` tasks: normal feature work in a few files, with tests |
| Senior implementer | `implementer-senior` | opus | `[L]` tasks: major refactorings, cross-cutting or risky changes (sync/merge, security) |
| Reviewer | `reviewer` | opus | every task's diff against the spec; read-only |

`[L]` tasks (major refactorings, cross-cutting, security/sync/merge logic) go to `implementer-senior`, but the orchestrator first tries to split them into `[S]`/`[M]` pieces and keeps `[L]` only for what cannot be split safely. Escalate one tier up (light → implementer → senior) if an implementer fails twice; never retry the same tier a third time. If senior fails, stop and ask the human.

## Rules for every agent

- **Spec is the source of truth.** Implement what the delta specs say, no more. If the spec is wrong or silent, stop and report; do not improvise or narrow it.
- **Every task ships with tests** that exercise the scenarios the task covers (Vitest for unit/integration, Playwright for UI/offline flows). A task is not done until its tests exist, fail without the change, and pass with it.
- **Verify before claiming done.** Run `npm run check` (lint, typecheck, `npm test`, `npm run test:e2e` in that order; stops at the first failure) and report actual output. Extra args are forwarded: `npm test -- --reporter=json`. For machine-readable e2e output use `npm run --silent test:e2e -- --reporter=json` (npm's own banner otherwise corrupts stdout).
- **`npm run check` gate:** Before every task commit on `change/<name>` and before merging into `main`, `npm run check` must pass on the final state. The archive commit on `main` is gated too. Exempt: only the planning commit (`docs(spec): <name>`), which lands on `change/<name>`. A failing run blocks the commit and fixes go back through the normal implement/review loop. If it cannot run for environment reasons (e.g. Playwright browser missing), tell the human instead of skipping. Never skip with `--no-verify` or by editing the script or tests.
- Only the orchestrator ticks `tasks.md` boxes (after the reviewer's `APPROVE`) and writes `.approved`. Ticking is allowed without re-confirmation: the spec fingerprint ignores checkbox state, but any edit to task text, tiers or other artifacts voids the approval. Implementers and the reviewer do not touch `openspec/`.
- Keep diffs minimal and in the repo's existing style. No drive-by refactors.
- **Branches only.** Work on `change/<name>` (created at the confirm gate); never commit to `main` except through the human-confirmed merge and archive commit (local mode) or a merged PR (`Mode: pr`), and never push in `Mode: local`. One conventional commit per reviewer-approved task. Never force-push or rewrite pushed history.

## Harness mode

**Mode: local** (temporary, until access to an approved GitHub org is sorted out). Nothing is ever pushed and no PRs are opened. Work still happens on a local branch `change/<name>`, one commit per reviewer-approved task, never directly on `main` (the `npm run check` gate in "Rules for every agent" applies before each task commit, the merge and the archive commit). The human makes exactly two decisions after the spec confirm: (1) **merging `change/<name>` into local `main`** and (2) **archiving the spec** (`/opsx:archive`, which merges delta specs into `openspec/specs/`). Agents ask for each with AskUserQuestion and never merge or archive on their own. To go back to the PR flow, change the line above to `Mode: pr`.

The rest of this section and the push/PR rules apply only in `Mode: pr`.

## Pull requests and merge policy

One PR per change, from `change/<name>` to `main`. Body: summary, spec link (`openspec/changes/<name>/`), task list with tier and model used, test evidence, reviewer verdicts.

`scripts/harness/pr-risk.sh <name>` decides who merges (deterministic, not LLM judgment). It prints `AUTO` or `HUMAN` plus reasons.

- **AUTO** (small): at most 5 files and 150 changed lines outside the change's own planning folder; no `[L]` or `[UI]` tasks; no sensitive paths (specs, `requirements.md`, dependencies and lockfiles, infra, CI, auth/sync/migrations, `supabase/`, env files, agent/harness config); CI workflows exist. Additionally every task has a reviewer `APPROVE`, a final `reviewer` pass over the whole PR diff is `APPROVE`, and CI is green. Then `gh pr merge --auto --squash --delete-branch`, so GitHub merges only after required checks pass.
- **HUMAN** (large, complex, or sensitive): leave the PR open for a human reviewer with the script's reasons in the PR description. The orchestrator never merges it.
- Any doubt, failed check, or reviewer `CHANGES_REQUESTED` means HUMAN. Archive PRs are always HUMAN.
- Push only to approved GitHub orgs (`jouzen`, `oura-health-playground`, `OURA-Interviews`). Check `git remote get-url origin` before the first push and stop if it is elsewhere.

## UI work (Claude Design)

UI is iterated visually in **Claude Design**, not by agents guessing.
- Design handoff exports (bundles, screenshots, notes) go in `design/<change-name>/`.
- A task tagged `[UI]` must reference a design file in that folder. If none exists, the orchestrator stops and asks the human to produce it in Claude Design; agents do not invent layout, colors or copy.
- Implementers match the handoff using the existing Tailwind setup; deviations are reported, not silently made. UI tasks still need tests (component tests, plus Playwright for flows).
- Visual feedback from Claude Design that changes behavior is a requirement change: back to step 1.
