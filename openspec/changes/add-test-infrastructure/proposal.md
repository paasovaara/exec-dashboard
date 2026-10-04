# Proposal

## Why

The repo has no test runner, no typecheck script that covers every workspace, and no CI. The harness (AGENTS.md) requires every task to ship with tests that fail without the change, and `requirements.md` requires unit, integration and offline end-to-end tests to run headlessly from the command line, locally and in CI. Until this exists, no later change can meet the harness rules and auto-merge in PR mode stays blocked (`pr-risk.sh` returns HUMAN when no CI workflow exists). This is the first change to build.

## What Changes

- Add Vitest for `packages/shared` (node environment) and `apps/frontend` (jsdom, React Testing Library, jest-dom matchers).
- Add Playwright for end-to-end tests in `apps/frontend`, started against the Vite dev server in local-storage persistence mode (no Supabase, no network).
- Add one passing smoke test per layer to prove the wiring: a shared schema unit test, a component test, and an app-boots e2e test.
- Add root npm scripts `test`, `test:e2e`, `typecheck`, and keep `lint`; each runs across all workspaces and exits non-zero on failure. Test scripts support machine-readable output (JUnit/JSON via reporter flag).
- Add a GitHub Actions workflow running lint, typecheck, unit tests and e2e on pull requests and pushes to `main`.
- Add a root `check` script (lint, typecheck, unit tests, e2e) as the single local gate, and make the harness require it to pass before anything is committed to local `main` (AGENTS.md and `/harness:build`). The remote is ignored for now, so this local gate is the only enforced check.
- Update AGENTS.md "Rules for every agent" with the exact verify commands.

No application behavior changes and no product requirement changes. This is tooling only, so the change opts out of delta specs (`skip_specs: true`).

## Capabilities

### New Capabilities
<!-- None: tooling only, no spec-level behavior. -->

### Modified Capabilities
<!-- None. -->

## Non-goals

- Backfilling tests for existing code beyond the three smoke tests.
- Backend/API tests (DynamoDB Local, Lambda) and offline-sync e2e scenarios; those come with the backend migration.
- Coverage thresholds, visual regression, Firefox/WebKit projects (Chromium only for now).
- Deploy pipelines, branch protection and required-check configuration (needs repo admin access and an approved org).
- Fixing existing lint or type errors beyond what is needed for the new scripts to pass; if there are any, they are reported rather than silently fixed.

## Impact

- New dev dependencies (exact versions pinned, added via Cloudsmith and audited): `vitest`, `jsdom`, `@testing-library/react`, `@testing-library/jest-dom`, `@testing-library/user-event`, `@playwright/test`.
- Files: root and workspace `package.json`, `package-lock.json`, `apps/frontend/vite.config.ts` or a new `vitest.config.ts`, `apps/frontend/playwright.config.ts`, `packages/shared/vitest.config.ts`, new test files, `.github/workflows/ci.yml`, `.gitignore` (Playwright output), AGENTS.md.
- Sensitive paths for `pr-risk.sh` (dependencies, lockfile, CI): this change will always be HUMAN-reviewed.
- The CI workflow is written but not exercised: the remote is out of scope for now (see AGENTS.md "Harness mode"). Local `npm run check` is the gate until then.
