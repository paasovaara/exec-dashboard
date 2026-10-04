# Tasks

Two chains can run in parallel because they touch disjoint files:
- **Chain A:** 1.1 → 1.2 → 3.1 (`packages/shared`, `apps/backend/src/sync/store*`).
- **Chain B:** 2.1 → 2.2 (`apps/backend/src/app.ts`, `auth/`, `config.ts`, `server.ts`, ESLint config).

3.2 needs both chains; 4.1 comes last.

## 1. Shared sync contract and merge

- [x] 1.1 [M] **Shared sync schemas.**
  - Add `packages/shared/src/sync/` (exported from `src/index.ts`):
    - Per-entity wire *fields* schemas derived from the existing schemas, with create-required key lists (design §1).
    - Link-op schema, `HlcSchema`, `ChangeSchema`, the push request/response schemas, `SnapshotSchema`, the pull response schema and `ExportSchema`.
    - A `compareClock` helper.
  - Leave the existing schemas unchanged.
  - Vitest unit tests cover these sync-api "Change format" scenarios at schema level: valid task upsert, unknown field, wrong field type, empty upsert, oversized string, and the 10,000-character metadata limit. Also test a `null` on a required field and `compareClock` ordering (wallMs, then counter, then deviceId, then seq).
  - Verify: `npm test -w @exec-dashboard/shared` passes.
- [x] 1.2 [L] **Pure merge function.**
  - In `packages/shared/src/sync/merge.ts`, implement `applyChange(state | undefined, change, seq)` and `toSnapshot(state)` per design §2.
  - Unit tests cover these sync-api scenarios:
    - New entities must be complete: create without a required field, partial update of an existing entity.
    - Per-field LWW: different fields edited concurrently, same field with an older clock arriving later, equal wall time decided by counter, equal clock decided by device id.
    - Link sets: concurrent additions both kept, remove then stale add, re-add after remove.
    - Tombstones: delete wins over a newer edit, deleted data is kept, delete before create.
    - The snapshot's link arrays contain only present ids.
  - Kept as one [L] task: merge rules are one tightly coupled function, and splitting it would scatter its invariants. Depends on 1.1.

## 2. Logging and auth

- [x] 2.1 [S] **Route pattern in the request log.**
  - In `apps/backend/src/app.ts`, log `route` (the matched pattern via `hono/route`, or `unmatched`) instead of `path`. Log `userId` when `c.var.userId` is set (design §9); extend `AppEnv` with an optional `userId`.
  - Update `src/app.test.ts` and `src/health.test.ts` for these backend-api scenarios: request is logged (route `/health`), unmatched path not logged verbatim, sensitive headers not logged.
  - Verify: `npm test -w @exec-dashboard/backend` passes.
- [x] 2.2 [M] **Authenticator, auth middleware and dev sign-in stub.** Security-sensitive; the reviewer checks the guards. Depends on 2.1.
  - Add the `Authenticator` interface and middleware (`src/auth/`).
  - `createApp` gets an optional `authenticator`; the middleware covers `/sync/*` and `/export` and returns `401` `{"error":"unauthorized"}`.
  - Add the `src/auth/dev.ts` token parser and `assertDevAuthAllowed`.
  - Add `AUTH_MODE` to `config.ts` (`z.enum(['dev']).optional()`) and wire it in `server.ts`.
  - Add the `no-restricted-imports` rule in `apps/backend/eslint.config.js`, which allows only `src/server.ts` and the dev module's tests.
  - Root `dev:backend` sets `AUTH_MODE=${AUTH_MODE:-dev}`.
  - Tests cover these api-auth scenarios:
    - Missing credentials and no authenticator configured (against `/sync/pull` and `/export`, which return 401 before routing).
    - Health needs no sign-in.
    - Malformed dev token.
    - Production environment, real AWS data store, non-loopback endpoint and unknown auth mode (via `assertDevAuthAllowed`/`loadConfig`, plus one `startServer` or child-process check that start-up fails non-zero).
    - Import from another module (ESLint Node API run on a fixture file that imports `auth/dev`, asserting an error).
  - Verify: `npm run lint && npm test -w @exec-dashboard/backend` pass.

## 3. Store and endpoints

- [x] 3.1 [L] **DynamoDB sync store.**
  - Add `apps/backend/src/sync/store.ts` with these functions, using the item layout of design §3 and the transaction and retry protocol of design §4:
    - `pushChanges(userId, changes)`, which returns per-change results.
    - `pullSince(userId, cursor, limit)`.
    - `exportAll(userId)`.
    - Cursor encode/decode.
  - Use `applyChange` from shared.
  - Integration tests against DynamoDB Local (`useTestTable`) cover these sync-api scenarios:
    - Batch applied in order.
    - Re-sent change is a duplicate.
    - Rejected change does not block the batch.
    - History records overwritten values.
    - Concurrent pushes get distinct sequence numbers (≥2 parallel `pushChanges` calls, all seqs distinct and contiguous).
    - Initial pull, incremental pull, nothing changed, paging.
    - Export contains everything, and export of an empty account.
    - Other user's data is invisible, same entity id for two users, same change id for two users.
    - Link to a deleted initiative is kept in storage, and link to an unknown id is accepted.
  - Kept [L]: concurrency and idempotency are one protocol that can't be safely split. Depends on 1.2.
- [ ] 3.2 [M] **HTTP routes.** Depends on 2.2 and 3.1.
  - Add `POST /sync/push`, `GET /sync/pull` and `GET /export` in `apps/backend/src/sync/routes.ts`, registered by `createApp`:
    - `bodyLimit` of 1 MiB.
    - Envelope and query validation.
    - Zod issues mapped to `{path, message}` without values.
    - `cursor` in the push response.
    - Export `content-disposition: attachment` with a `.json` filename.
    - A count-only push log line.
  - HTTP tests via `app.request` with the dev authenticator against DynamoDB Local cover:
    - sync-api: valid task upsert is accepted, too many changes, body too large, validation error does not echo values (response and captured logs), invalid cursor, and export as a download.
    - api-auth: invalid credentials do not write, and valid dev token (alice sees only alice's data).
    - backend-api: query string is not logged (route `/sync/pull`, `userId` present, cursor absent).
  - Verify: `npm run check` passes.

## 4. Docs

- [ ] 4.1 [S] **README API section.** In `README.md`, document the local API under "Local backend": endpoints, the `Authorization: Bearer dev:<userId>` token, `AUTH_MODE=dev` only working against a local loopback DynamoDB, and a `curl` push/pull example. Verify: the commands in the README work against `npm run dev:all`, and `npm run check` passes.
