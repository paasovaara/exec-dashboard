# Design

## Context

npm workspaces monorepo with `apps/frontend` (React, Vite) and `packages/shared` (Zod schemas). The root gate is `npm run check` (lint → typecheck → test → test:e2e). The npm registry is already Cloudsmith (`npm config get registry`). CI (`.github/workflows/ci.yml`) has `check` and `e2e` jobs but has never run, because the remote is not in an approved org. Stack choices come from `requirements.md` → Technology Selections (Hono, DynamoDB single table, Powertools logger, Vitest against DynamoDB Local).

## Goals / Non-Goals

**Goals:** a backend shape that later steps extend without restructuring. Concretely: the app factory is separate from its entry points (Node now, Lambda in step 5), the data store client is injected, and the test harness can provide an isolated table.

**Non-Goals:** the data model, keys and indexes beyond the table's primary key (step 2 designs them); auth middleware (step 2).

## Decisions

- **Layout.** `apps/backend/src/app.ts` exports `createApp(deps)`, where `deps` holds the DynamoDB document client, table name, logger and version. `src/server.ts` is the Node entry point (`@hono/node-server`; port from `PORT`, default 8787). `src/config.ts` reads env (`DYNAMODB_ENDPOINT`, `TABLE_NAME`, `AWS_REGION`) once at the edge and validates it with Zod. Alternative: a module-level singleton client; rejected because tests need to point at different tables and endpoints.
- **Health check.** It runs `DescribeTable` on the configured table with a 2 s abort signal. Success → 200. Any error or timeout → 503, with the error logged at warn. This proves both connectivity and that the table exists, without reading user data. Alternative: `ListTables`; rejected because it doesn't confirm *our* table and needs a broader permission (least privilege in step 5).
- **Table.** One table, `PK` (string) + `SK` (string) and `PAY_PER_REQUEST`, matching the planned single-table design. Step 2 may add GSIs (additive). `scripts/setup-table.ts` in `apps/backend` creates it if absent (`ResourceInUseException` = already exists = success). It is local-only for now; step 5 defines the cloud table in Pulumi, so the same definition must not drift. Step 2 extracts the key schema into one shared constant.
- **Local data store.** Root `docker-compose.yml` with a `dynamodb-local` service from `docker.artifacts.oura.cloud/main/amazon/dynamodb-local:<pinned tag>` on port 8000, run in-memory (`-inMemory -sharedDb`): data is disposable and reset is a container restart. Dummy static credentials (`local`/`local`) are set only in the local config for the SDK. They are not secrets and are rejected outside a local endpoint (config validation refuses dummy credentials when `DYNAMODB_ENDPOINT` is unset).
- **Scripts.** Root: `db:up` (`docker compose up -d --wait dynamodb-local`), `db:down`, `db:reset` (down + up), `dev:backend` (setup-table then `tsx watch src/server.ts`), `dev:all` (`db:up && concurrently -k -n backend,frontend ...`). `concurrently -k` kills the rest when one dies, which covers the "stops all of them" scenario. `npm run dev` stays frontend-only.
- **Logging.** `@aws-lambda-powertools/logger` (JSON, works outside Lambda) with `serviceName: exec-dashboard-backend` as the component. A Hono middleware resolves the correlation id (validated against `^[A-Za-z0-9_-]{1,128}$`, else `crypto.randomUUID()`), creates a child logger with `correlationId`, sets the response header, and logs one line on completion. A Hono `onError` handler logs at error level and returns the generic 500 body; `notFound` returns the 404 body. Version comes from `apps/backend/package.json`. In tests the logger writes through an injectable sink so assertions can read log lines.
- **Tests.** `apps/backend/vitest.config.ts` (node env) with a `globalSetup` that checks the DynamoDB Local endpoint and fails with "run `npm run db:up`" if it is unreachable. Each test file creates its own table (`test-<random>`) in `beforeAll` and deletes it in `afterAll`, which gives isolation and repeatability. Tests drive the app in-process with `app.request()`, with no port binding, which keeps them fast and parallel-safe. The "unreachable" case points the client at a closed local port; the "missing table" case uses a table name that doesn't exist. One smoke test starts the real Node server on a random port to cover `server.ts`.
- **One-command start test.** A test that runs `dev:all` would be slow and flaky in the gate. It is verified manually in the task (start, `curl /health`, Ctrl-C, confirm processes exit) and recorded in the task report. The Docker-down scenario is verified the same way.
- **TypeScript and lint.** `apps/backend/tsconfig.json` (strict, `module`/`moduleResolution` `NodeNext` or `Bundler`, matching `packages/shared`), referenced from the root `tsconfig.json`. ESLint flat config matching the frontend's, plus `@typescript-eslint/no-floating-promises` and `no-misused-promises` (type-aware) per the reliability requirements. If that type-aware config isn't already in the frontend, it is added here for the backend only.
- **CI.** Add `amazon/dynamodb-local` as a job `services:` container (same Cloudsmith image path) to the `check` job, with `DYNAMODB_ENDPOINT` env. The image pull needs Cloudsmith auth through OIDC, the same open TODO as npm. The first real run happens after the org move.

## Risks / Trade-offs

- [Docker now required for `npm test`/`npm run check`] → The global setup fails fast with a clear message. This is accepted because the requirements require backend tests against DynamoDB Local.
- [DynamoDB Local image not mirrored in Cloudsmith] → Task 1.1 checks this first; if it's missing, stop and ask (no fallback to Docker Hub).
- [DynamoDB Local differs from real DynamoDB (e.g. limits, some error codes)] → Acceptable for a health check. Step 5 adds a smoke test against the deployed stack.
- [Table definition duplicated between the setup script and Pulumi later] → Single key-schema constant in step 2; step 5 imports it.
- [`-sharedDb` in-memory: concurrent test files share one DB] → Per-file random table names prevent collisions.

## Migration Plan

Additive only: new workspace and scripts, no change to running code paths. Rollback = revert the commits.
