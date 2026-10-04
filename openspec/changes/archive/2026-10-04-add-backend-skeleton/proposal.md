# Proposal

## Why

Today Supabase is the only backend. `requirements.md` targets a TypeScript backend on AWS (Hono, Lambda, DynamoDB) that runs fully locally. We are moving there without losing data or taking the app down, so the migration happens in small steps that can each be reversed. This change is step 1: a backend that runs locally and can be tested, with one endpoint, so later steps build on a proven base (server, data store, logging, tests).

## Migration roadmap (context for this and later changes)

Each step is a separate OpenSpec change, proposed after the previous one lands. Only this change (step 1) is specified here. The rest is the agreed direction, not an approved spec.

| # | Change | Outcome |
|---|---|---|
| 1 | `add-backend-skeleton` (this change) | `apps/backend` runs locally against DynamoDB Local; `GET /health`; integration tests in `npm run check` |
| 2 | `add-backend-data-api` | Sync-shaped API (`POST /sync/push`, `GET /sync/pull`, `GET /export`) with an append-only change history, soft deletes, server-side validation using the shared schemas, and a dev-only sign-in stub that cannot be enabled in production builds. Chosen over a CRUD API so the data model doesn't change after real data arrives |
| 3 | `add-data-migration-tool` | Idempotent, ID-preserving copy Supabase → new backend and back (rollback), with dry-run and a `verify` that compares counts and per-record checksums; rehearsed locally on a copy of real data |
| 4 | `add-switchable-backend` | Frontend API repositories behind a backend flag (`supabase` / `api`), with the active backend visible in the UI; the same e2e suite runs against both. Production default stays Supabase. The local backend is for dev and test only and never holds the real data |
| 5 | `add-cloud-infrastructure` | Pulumi: DynamoDB with PITR, scheduled backups, deletion protection and least-privilege roles; Lambda + API Gateway; Cognito; alarms and budget alarm; CI deploy via OIDC. **Blocked** until the repo is in an approved GitHub org |
| 6 | `cutover-to-cloud-backend` | Staging rehearsal, then a short write freeze → final migrate → verify → switch production to the AWS backend. Supabase stays as a fallback via reverse migration. This is the data freeze point |
| 7 | `remove-supabase` | After a 2–4 week soak with no rollback: archive a final Supabase export, then remove Supabase code, dependencies and `supabase/` |

Principles for every step: only one backend accepts writes at a time (no dual-write); reads never go down; every data copy is re-runnable and verified before anything is switched. The offline-first client (local database, outbox queue) is a separate initiative after step 7.

**Requirement change for human review:** `requirements.md` ("Migration of existing data") says the data is imported once and Supabase is then retired. The roadmap instead keeps Supabase switchable as a fallback until step 7, adds a reverse migration path, and moves the import after the AWS guardrails exist (step 6, the data freeze point). This change does not edit `requirements.md`. The text should be updated through a change proposal; the proposal for step 3 or step 6 is the natural place.

## What Changes

- New workspace `apps/backend`: a Hono app with a Node entry point for local running (the Lambda entry point comes in step 5).
- `GET /health`: reports whether the backend can reach its data store. Healthy returns 200; data store unreachable returns 503. It never returns user data.
- Correlation id on every request: taken from the request header when present, otherwise generated, and returned in the response header.
- Structured JSON logs (level, timestamp, component, version, correlation id) for every request and error. No stack traces or internal paths in responses.
- Local DynamoDB (DynamoDB Local in a container) plus a table bootstrap script that creates the single table if missing.
- One root command (`npm run dev:all`) starts DynamoDB Local, the backend and the frontend. The existing `npm run dev` keeps its current behavior.
- Backend integration tests (Vitest) run against DynamoDB Local and are part of `npm test`, so `npm run check` covers them.
- CI: the existing workflow gets a DynamoDB Local service so `npm test` passes there too. It stays unexercised until the remote is sorted out.

No change to the frontend, Supabase or any user-visible behavior.

## Capabilities

### New Capabilities
- `backend-api`: cross-cutting HTTP behavior of the new backend (health endpoint, correlation id, structured logging, safe error responses).
- `local-dev-environment`: running and testing the full stack locally with no cloud account (one-command start, local data store, backend tests in the standard gate).

### Modified Capabilities
<!-- None. -->

## Non-goals

- Any data endpoints, data model beyond creating the table, auth or sign-in (step 2).
- Frontend changes or a switch between backends (step 4).
- Lambda handler, Pulumi, AWS resources, deploy pipeline (step 5).
- Data migration from Supabase (step 3).
- Client log shipping (`POST /client-logs`), API minimum-version checks (step 2 or later).
- An operational dashboard or alarms (step 5).

## Impact

- New workspace `apps/backend`, added to root `tsconfig.json` references and `typecheck`/`lint`/`test` scripts.
- New dependencies (exact-pinned, installed through Cloudsmith, audited): `hono`, `@hono/node-server`, `@aws-sdk/client-dynamodb`, `@aws-sdk/lib-dynamodb`, `@aws-lambda-powertools/logger`; dev: `tsx` (already at root), `vitest` (already used), and `concurrently` for the one-command start.
- New container dependency: DynamoDB Local image pulled through `docker.artifacts.oura.cloud/main/`. Docker becomes required for `npm test` (previously only for Supabase local).
- Files: `apps/backend/**`, root `package.json`, `package-lock.json`, `tsconfig.json`, `docker-compose.yml` (or equivalent), `.github/workflows/ci.yml`, `README.md` (local setup), `.gitignore`.
- `pr-risk.sh` sensitive paths (dependencies, lockfile, CI): HUMAN review in PR mode.
