# Design

## Context

`apps/backend` already has the following, from step 1:
- `createApp(deps)`, which handles correlation ids, the request log, safe errors and `/health`.
- A single DynamoDB table (`PK`/`SK`, on-demand) created by `ensureTable`.
- `useTestTable()`, which gives each test file its own throwaway table on DynamoDB Local.

`packages/shared` holds Zod schemas for tasks, activity, persons, initiatives and programs. These are the frontend and Supabase shapes: camelCase fields, `TaskSchema.dueDate` as `z.coerce.date()`, and link lists as whole arrays. The backend lists `@exec-dashboard/shared` as a dependency but does not use it yet.

## Goals / Non-Goals

**Goals:**
- A storage model that can stay as it is through production: per-user partition, append-only history, tombstones and per-field clocks.
- Merge logic as a pure function in `packages/shared`, so the future offline client can reuse it as-is.

**Non-Goals:**
- Read-side projections or indexes for Activity analytics.
- Garbage-collecting link clocks.
- Streaming exports.

## Decisions

### 1. Wire schemas are new, derived from the existing ones
`packages/shared/src/sync/entities.ts` defines one *fields* schema per entity type. Each is built from the existing schema with `.pick()`/`.extend()`. Optional fields become `.nullable()`, `dueDate` becomes an ISO date-time string, and string and metadata size limits are added.

Link lists are taken out of `fields` and become link operations. Every entity's existing schema has a matching *create-required* key list.

The existing `TaskSchema` and other schemas are left untouched, because the frontend and the seed script depend on them.

**Alternative rejected:** changing `TaskSchema` to string dates. That would break the frontend in a backend-only change.

### 2. Merge is a pure function over a stored entity state
The stored state is:

```ts
EntityState = {
  fields:    Record<string, unknown>;                                    // current values
  clocks:    Record<string, Clock>;                                      // per-field winning clock
  links:     Record<string, Record<string, { present: boolean; clock: Clock }>>;
  deleted:   null | { clock: Clock };
  createdSeq: number;
  seq: number;
}

Clock = { wallMs: number; counter: number; deviceId: string; seq: number }
```

- Comparison is `(wallMs, counter, deviceId, seq)`. `seq` is the final tiebreak, so the change applied later wins.
- `applyChange(state | undefined, change, seq)` returns `{ ok: true, state }` or `{ ok: false, error: 'incomplete_entity' }`.
- The snapshot projection (`toSnapshot`) turns the state into `{ entityType, entityId, deleted, data, seq }`. It drops absent links and keeps fields as they are.
- Completeness is checked only when there is no prior state. A tombstone-only state (delete before create) counts as existing, so the later create is applied, recorded and stays deleted.

### 3. DynamoDB items (all in partition `PK = USER#<userId>`)

| SK | Item |
|---|---|
| `META#seq` | `{ seq: number }`, the per-user sequence counter |
| `ENT#<entityType>#<entityId>` | `EntityState` |
| `CHG#<seq, zero-padded to 12 digits>` | `{ change, seq, receivedAt }` |
| `CID#<changeId>` | `{ seq }`, the idempotency record |

The table, keys and indexes do not change. Zero-padding makes the `CHG#` sort order equal to `seq` order, so range queries work.

### 4. One transaction per change, with optimistic locking on the user's counter
Each change is applied as follows:
1. Get `CID#`. If it exists, the result is `duplicate`.
2. Read `META#seq` (n) and the `ENT#` item.
3. Run `applyChange`.
4. `TransactWriteItems` with four items:
   - `META#seq` set to n+1, with the condition that the stored seq is n (or the item does not exist).
   - `CID#` put, with the condition `attribute_not_exists`.
   - `CHG#` put.
   - `ENT#` put.

If the transaction is cancelled by a condition failure, the cause is checked:
- A `CID#` conflict means the result is `duplicate`.
- Otherwise the change is retried from step 1, at most 5 times with jittered backoff.

After that the push responds `503` `{"error":"busy"}` for the remaining changes. The changes already applied stay applied, and the client re-sends the rest idempotently.

Because the counter condition serializes every write for a user, the read-modify-write of the entity is safe too. There is no separate entity version.

**Alternatives rejected:**
- A per-entity version, which still needs a counter for `seq`.
- Batch transactions (≤100 items, which is 25 changes). A single failing condition would abort the whole batch and make per-change results awkward.

The write rate for one user is tiny, so serializing writes is fine.

### 5. Pull reads the change log, not an index
`since` is the last `seq` covered. Pull does the following:
1. Queries `CHG#` items after `since` (up to 1,000 per page).
2. Collects distinct entity keys until `limit` entities are reached.
3. `BatchGetItem`s their current `ENT#` states.
4. Returns the `seq` of the last change scanned as `cursor`.

Snapshots show current state, which can be newer than `cursor`. That is harmless, because applying a snapshot is idempotent.

`hasMore` means there are `CHG#` items after `cursor`.

The cursor is the decimal `seq` encoded with base64url, prefixed with `v1.`. It is opaque to clients and can be versioned.

**Alternative rejected:** a GSI on `(PK, seq)` over entity items. It is cheaper for big initial pulls, but it would mean changing the table. The change log scan is fine for thousands of changes, and a GSI can be added later without changing the API.

### 6. Export
`ENT#` and `CHG#` items are read with paginated `Query`s, and the whole response is built in memory.

### 7. Auth is an injected `Authenticator`
The interface is `authenticate(authorizationHeader) → { userId } | null`.

- `createApp` takes an optional authenticator. If none is given, every data route returns 401.
- An `authMiddleware` on `/sync/*` and `/export` sets `c.var.userId`.
- `src/auth/dev.ts` implements the `dev:<userId>` token and exports `assertDevAuthAllowed(config, env)`, which holds the start-up guards.
- `server.ts` (the local entry point) reads `AUTH_MODE` and, if it is `dev`, calls the guard and wires the stub in.
- `config.ts` parses `AUTH_MODE` as `z.enum(['dev']).optional()`, so an unknown value fails at start-up.

ESLint `no-restricted-imports` forbids `**/auth/dev*` from every file except `src/server.ts` and the dev module's own test. A Vitest test runs ESLint's Node API on a fixture to prove the rule fires.

**Alternative rejected:** a build-time flag. There is no bundler yet, and the step 5 Lambda bundle will simply not reach the module.

### 8. Request validation
- Hono `bodyLimit` (1 MiB) runs before parsing.
- The envelope is checked with Zod: `changes` is an array of 1–100 items of `unknown`.
- Each change is parsed one by one with `ChangeSchema.safeParse`.
- Zod issues are turned into `{ path, message }` using Zod's message for the code, never `received` values. Custom messages do not interpolate input either.
- Log lines for push record only counts: `applied`, `duplicate`, `rejected`.

### 9. Logging route pattern
`routePath(c)` from `hono/route` is called after `next()` and gives the matched route's pattern. When the last match is the global `*` middleware, it becomes `unmatched`. The authenticated `userId` is read from `c.var` when present.

The log field is renamed from `path` to `route`. That is a breaking change for log queries, which is acceptable because there are no deployed log consumers.

### 10. Local dev
`dev:backend` sets `AUTH_MODE=${AUTH_MODE:-dev}`, so `npm run dev:all` gives a usable local API. Tests build the app with an explicit authenticator and never rely on the environment.

## Risks / Trade-offs

- **A far-future `hlc.wallMs` (a broken device clock) permanently wins a field.** Mitigation: the value is still recoverable from history. A server-side skew policy can be added later as an additive rejection rule. The offline client's HLC implementation will clamp the clock.
- **Export and initial pull hold everything in memory, and Lambda responses are capped at 6 MB.** Mitigation: the data set is thousands of records (well under the cap). Step 5 should add an export size check, and streaming or S3 export if it is ever needed.
- **Link clocks grow forever, because removed links keep a `{ present: false }` entry.** Mitigation: they are tiny at this scale, and compaction can be added later without an API change.
- **Serializing writes per user limits write throughput.** Mitigation: one user, a few devices; the retries are bounded.
- **Dangling links are left for clients to resolve** (requirement change 2 in the proposal). Mitigation: the frontend already pushes link removals when deleting, and tombstones are returned so clients can filter.

## Migration Plan

This change is additive and backend-only. The frontend keeps using Supabase, and no production data touches this backend. Rollback is reverting the merge. The local DynamoDB data is disposable, because this is pre-production.

## Open Questions

- Should Supabase's `created_at`/`updated_at` be preserved as fields during step 3 migration? That would be an additive change to the field schemas, decided in step 3.
