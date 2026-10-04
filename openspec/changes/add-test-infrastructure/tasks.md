# Tasks

Independent after 1.1: groups 2 and 3 can run in parallel. Group 4 needs 2 and 3. Group 5 needs 4. Task 5.4 changes the harness itself, so the orchestrator applies it only with explicit human approval of the diff; the new gate applies to commits after it lands. No `[UI]` tasks; there is no design handoff for this change.

## 1. Dependencies

- [x] 1.1 [S] Confirm how npm installs are routed through Cloudsmith for this repo (check for `.npmrc`, org docs); if not configured, stop and report. Verify with `npm config get registry` output in the report.
- [x] 1.2 [S] Install `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`, `@playwright/test` as exact-pinned devDependencies in the right workspaces; run `npm audit` and report Moderate+ findings. Verify `npm ls` resolves them and `package-lock.json` is updated.

## 2. Unit tests: shared

- [x] 2.1 [S] Add `packages/shared/vitest.config.ts` (node env) and a `test` script; add a smoke test parsing a valid and an invalid task with the zod schema in `packages/shared/src/schemas/task.ts`. Verify `npm test --workspace=packages/shared` passes, and fails when the schema's required field check is removed.

## 3. Unit and component tests: frontend

- [x] 3.1 [M] Add `apps/frontend/vitest.config.ts` (jsdom, setup file registering jest-dom, cleanup between tests) and a `test` script, plus `tsconfig.test.json` so test files typecheck without loosening the app config. Verify `tsc -b` still passes.
- [x] 3.2 [S] Add a smoke component test rendering `ConnectionStatusBanner` (or the nearest simple presentational component) with React Testing Library. Verify it passes and fails if the asserted text changes.

## 4. End-to-end tests

- [x] 4.1 [M] Add `apps/frontend/playwright.config.ts` (Chromium, `webServer` running Vite on a fixed port in localStorage mode, trace on first retry) and `test:e2e` script; add `e2e/smoke.spec.ts` asserting the app loads and the Matrix view with its four quadrant headings is visible. Verify `npm run test:e2e` passes headless and that `--reporter=json` produces machine-readable output. Add Playwright output dirs to `.gitignore`.

## 5. Root scripts, CI and docs

- [x] 5.1 [S] Add root scripts `test`, `test:e2e`, `typecheck` (all workspaces, non-zero exit on failure, extra args passed through); rename `packages/shared`'s `lint` script to `typecheck`. Also add root `check` (lint, typecheck, test, test:e2e in order, stop on first failure). Verify each root script runs and exit codes are correct by breaking one test locally and reverting. Report any pre-existing lint or type errors without fixing them.
- [x] 5.2 [M] Add `.github/workflows/ci.yml` with `check` and `e2e` jobs as described in design.md (SHA-pinned actions, npm and Playwright caches, `permissions: contents: read`, report upload on e2e failure). Verify the YAML parses and, if `actionlint` is available, lints clean; note that a real run needs the remote fixed.
- [x] 5.3 [S] Update AGENTS.md "Rules for every agent" with the verify commands (`npm run lint`, `npm run typecheck`, `npm test`, `npm run test:e2e`). Verify the commands named match the root `package.json` scripts.
- [ ] 5.4 [S] Update the harness so `Mode: local` requires a passing `npm run check` before any commit to local `main`: add the rule to AGENTS.md ("Rules for every agent" and "Harness mode") and a run-the-gate step before the commit in `.claude/commands/harness/build.md` step 3.5 and the local-mode finish. Verify by reading both files and confirming they name the same command, and that a deliberately failing test makes `npm run check` exit non-zero.
