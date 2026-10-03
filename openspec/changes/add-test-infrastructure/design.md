# Design

## Context

npm workspaces monorepo: `apps/frontend` (React 19, Vite 7, Tailwind 4, ESLint 9) and `packages/shared` (zod schemas; its `lint` script is actually `tsc --noEmit`). Frontend `build` runs `tsc -b`. Persistence is chosen at build time via `VITE_USE_SUPABASE`; unset means localStorage repositories, which need no network. There is no `.github/`, no test files and no Vitest/Playwright dependency. Stack choices come from requirements.md ("Unit & integration testing", "E2E UI testing").

## Goals / Non-Goals

**Goals:** one command per concern from the repo root, identical locally and in CI, runnable headless by agents with parseable output.

**Non-Goals:** see proposal. Also no shared test utilities package until a second consumer exists.

## Decisions

- **Vitest per workspace, not one root config.** `packages/shared` runs in `node`, `apps/frontend` in `jsdom`. Root `npm test` uses `--workspaces --if-present`. Alternative: Vitest `projects` at root; rejected as more config for two small workspaces. Frontend config goes in its own `vitest.config.ts` (merging the Vite config) so the build-only env checks in `vite.config.ts` stay untouched.
- **Playwright lives in `apps/frontend`** with `webServer` starting `vite` (dev) on a fixed port, no `VITE_USE_SUPABASE`, Chromium only. `reuseExistingServer` off in CI. Alternative: test the built preview; deferred until PWA/service worker work, where the built output matters.
- **Typecheck script.** Root `typecheck` runs `tsc -b` for the references in the root `tsconfig.json` plus `packages/shared`'s `tsc --noEmit`; the frontend `lint` stays ESLint only. Rename shared's misleading `lint` to `typecheck` and give it a real lint-free role later.
- **Test file placement.** Colocated `*.test.ts(x)` next to source; e2e in `apps/frontend/e2e/`. Both excluded from the production `tsc -b` app build only if they break it (jsdom types); prefer a separate `tsconfig.test.json` over loosening the app config.
- **Machine-readable output.** Scripts pass extra args through, so agents run `npm test -- --reporter=junit` or `npm run test:e2e -- --reporter=json`. No default reporter change.
- **Local gate.** Root `npm run check` runs lint, typecheck, `test` and `test:e2e` in sequence and stops at the first failure. In `Mode: local` the orchestrator runs it on the final state before each commit to `main` (not just the task's own tests), and a failing run blocks the commit; fixes go through the normal implement/review loop. Never skipped with `--no-verify` or by editing the script to pass. Alternative: a git pre-commit hook; rejected for now because e2e is slow and hooks aren't versioned by default.
- **CI.** One workflow, jobs: `check` (install, lint, typecheck, unit) and `e2e` (Playwright, Chromium, upload report on failure). Actions pinned to full commit SHAs; `npm ci` with the npm cache keyed on `package-lock.json`; packages resolved through Cloudsmith (`https://npm.artifacts.oura.cloud/main/`) per org policy. Minimal `permissions: contents: read`. No secrets needed (localStorage mode).
- **Dependencies** installed through Cloudsmith, audited with `npm audit`, versions pinned exactly in the lockfile.

## Risks / Trade-offs

- [CI cannot run while the remote is out of scope] → Workflow is written and validated locally (`actionlint` if available); first real run happens after the remote is fixed. The local gate covers the gap.
- [Full e2e before every commit is slow] → Acceptable while suites are tiny; revisit (e.g. unit-only per task, full check at the end of the build) when e2e grows, as a human-reviewed harness change.
- [Existing code may already fail lint or typecheck] → Implementer reports the failures; the human decides whether to fix them in this change or a follow-up. The CI gate is not weakened to pass.
- [Cloudsmith registry config unknown for this repo (no `.npmrc`)] → First task confirms how installs are routed; if it needs credentials or org setup, stop and ask rather than falling back to the public registry.
- [Playwright browser download in CI is slow] → Cache `~/.cache/ms-playwright` keyed on the Playwright version.
