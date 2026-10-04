# Proposal

## Why

Step 2 of the Supabase → AWS migration (the roadmap is in `openspec/changes/archive/2026-10-04-add-backend-skeleton/proposal.md`). The new backend has only `GET /health`. Before any data can move to it (step 3) or the frontend can talk to it (step 4), it needs a data API.

The API is sync-shaped rather than CRUD so that its stored data model does not have to change after real data arrives. That model is an append-only change history, per-field merge, soft deletes and idempotent pushes, all of which `requirements.md` asks for.

## What Changes

- **Shared sync contract** in `packages/shared`, used by both the backend and later the frontend: Zod schemas for a *change*, push and pull payloads, entity snapshots and the export file, plus a pure merge function that applies a change to an entity.
- **Change model:**
  - Each change carries a change id, device id and hybrid logical clock (HLC).
  - A change is either an upsert of some fields of one entity or a delete of that entity.
  - Link lists (task ↔ objective links, program ↔ initiative membership) change only through add/remove operations on individual ids.
  - Entity types: `task`, `person`, `initiative`, `program`, `activity`. Field rules come from the existing shared schemas, in a JSON wire form.
- **Merge rules (server-side):**
  - Last writer wins per field, by HLC.
  - Each link is decided on its own by HLC, so concurrent additions are both kept.
  - A delete leaves a tombstone. The tombstone wins over concurrent and later edits, but those edits stay in history.
  - Every accepted change is appended to the history with a server-assigned sequence number.
- `POST /sync/push`: a batch of up to 100 changes, applied in order and idempotent by change id. Each change gets its own result (`applied`, `duplicate` or `rejected` with validation issues). A rejected change does not block the others.
- `GET /sync/pull?since=<cursor>`: current snapshots, including tombstones, of entities changed after the cursor. Paged, with a next cursor.
- `GET /export`: all of the caller's data (entity snapshots and the full change history) as one downloadable JSON file.
- **Authentication and partitioning:**
  - Every data endpoint requires a signed-in identity.
  - Data is stored per user, and the user id comes only from the identity, never from the request. One user cannot read or write another user's records.
  - Without an authenticator configured, data endpoints return `401`. Fail closed.
- **Dev-only sign-in stub** (`AUTH_MODE=dev`, bearer token `dev:<userId>`) for local work and tests. The backend refuses to start with it unless the data store endpoint is a loopback address and `NODE_ENV` is not `production`. A lint rule allows only the local Node entry point to import it, so the Lambda entry point in step 5 cannot. Real sign-in (Cognito) arrives in step 5.
- **Requirement change (`backend-api` logging):**
  - The request log records the matched route pattern instead of the concrete path. Unmatched requests are logged as `unmatched`.
  - The request log adds the user id for authenticated requests.
  - Log lines for data endpoints record counts only, never field values.
- `dev:backend` / `dev:all` start the local backend with `AUTH_MODE=dev`.

## Capabilities

### New Capabilities
- `sync-api`: the push, pull and export endpoints, the change format, validation, idempotency, merge rules, change history and per-user partitioning.
- `api-auth`: authentication of data endpoints and the dev-only sign-in stub with its production guards.

### Modified Capabilities
- `backend-api`: "Structured request and error logging" now logs the route pattern (not the concrete path) and the user id.

## Non-goals

- Frontend changes, API repositories in the frontend, CORS or a Vite proxy (step 4).
- The migration tool, and import from or verification against Supabase (step 3).
- Cognito or any real authenticator, the Lambda entry point and cloud infrastructure (step 5).
- `POST /client-logs`, minimum client version checks (`426`), an OpenAPI document.
- Restoring deleted records, purging tombstones, cascading deletes on the server (see design: dangling links).
- Notifying users about overwritten values (requirements item 7). That needs the client and belongs to the offline-first initiative.
- Changing the existing `TaskSchema` / `LocalStoreDumpSchema` or the Supabase repositories.

## Requirement changes for human review

1. **`backend-api` logging:** the logged `path` becomes the route pattern, and `userId` is added. This modifies an existing requirement; see the delta spec.
2. **Referential integrity (requirements.md, conflict rule 6):**
   - The server stores links exactly as pushed and does not drop links to deleted entities.
   - Consumers treat a link whose target is tombstoned or unknown as absent.
   - The frontend already removes an initiative from its programs when deleting it, and will keep doing that by pushing link-remove changes.
   - This narrows rule 6 to "dropped when read" rather than "dropped on merge", so nothing is ever lost.
3. **`requirements.md` "Migration of existing data":** still says one-time import, then retire Supabase. The roadmap keeps Supabase switchable until step 7. This change does not touch migration, so the text update is deferred to the step 3 proposal (`add-data-migration-tool`), which defines the import.

## Impact

- **New code:**
  - `packages/shared/src/sync/**`: schemas, HLC compare, merge.
  - `apps/backend/src/sync/**`: store, routes.
  - `apps/backend/src/auth/**`.
  - Changes to `apps/backend/src/app.ts`, `server.ts`, `config.ts` and `eslint.config.js`.
- **DynamoDB items** in the existing single table (no table or index change). Per-user partition `USER#<userId>` holding entity, change history, idempotency and sequence-counter items.
- **Root `package.json`:** `dev:backend` sets `AUTH_MODE=dev`. README gets an API section.
- **Dependencies:** no new packages. `apps/backend` starts using its existing `@exec-dashboard/shared` dependency, which resolves the step 1 leftover.
- **Behavior:** nothing changes for current users. The frontend still talks only to Supabase.
- **`pr-risk.sh`:** sensitive paths (auth, sync, specs) mean HUMAN review in PR mode.
