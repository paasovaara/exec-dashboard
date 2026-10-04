# Eisenhower Matrix Dashboard

A modern, mobile-responsive web application for task management using the Eisenhower Matrix methodology. Organize your tasks by urgency and importance across a 2x2 grid to prioritize effectively.

## Tech Stack

- **React 19** + **TypeScript** + **Vite** + **Tailwind CSS 4** — frontend
- **Supabase** (PostgreSQL + PostgREST) — backend / persistence
- **npm workspaces** — monorepo

## Project Structure

```
exec-dashboard/
├── apps/frontend/       # React app (Vite)
├── apps/backend/        # Hono API on Node (DynamoDB Local in dev)
├── packages/shared/     # Shared types, Zod schemas, helpers
├── supabase/            # Supabase config + SQL migrations
├── scripts/             # Seed / migration scripts
└── package.json         # Workspace root
```

## Prerequisites

- **Node.js** >= 18
- **Docker** — DynamoDB Local for the backend and tests (`npm test`, `npm run check`, `dev:all`), and Supabase local
- **Supabase CLI** — `brew install supabase/tap/supabase`

## Install

```bash
npm install
```

---

## Runtime config: local vs remote (Vite)

The app reads **`VITE_SUPABASE_URL`**, **`VITE_SUPABASE_ANON_KEY`**, and **`VITE_USE_SUPABASE`** at **build time** (and when the dev server starts). Use **mode-specific** files so `npm run dev` hits local Supabase and `npm run build` / `preview` can target your hosted project without hand-editing env each time.

| File | When it applies |
|------|-----------------|
| [apps/frontend/.env.development.example](apps/frontend/.env.development.example) | Template for **`npm run dev`** — copy to **`.env.development.local`** |
| [apps/frontend/.env.production.example](apps/frontend/.env.production.example) | Template for **`npm run build`** / **`preview`** — copy to **`.env.production.local`** |
| [apps/frontend/.env.example](apps/frontend/.env.example) | Generic template; copy to **`.env.local`** if you want one file for quick experiments |

**Precedence (per [Vite env and mode](https://vitejs.dev/guide/env-and-mode.html)):** for `development`, later files override earlier — e.g. `.env.development.local` wins over `.env.local`. For `production` builds, **`.env.production.local` overrides `.env.local`**, so put hosted Supabase secrets in `.env.production.local` when you also keep a `.env.local` for local dev.

### Connect to **local** Supabase (development)

1. Start Docker, then from the **repo root**:

   ```bash
   supabase start
   supabase db reset
   ```

   `db reset` applies everything under `supabase/migrations/` to a fresh local database (use whenever you pull new migrations).

2. Copy keys from the CLI:

   ```bash
   supabase status
   ```

3. Configure the dev app:

   ```bash
   cp apps/frontend/.env.development.example apps/frontend/.env.development.local
   ```

   Edit `.env.development.local`: set **`VITE_SUPABASE_URL`** to the **API URL** (usually `http://127.0.0.1:54321`) and **`VITE_SUPABASE_ANON_KEY`** to the **anon** key from `supabase status`. Set **`VITE_USE_SUPABASE=true`**.

4. Run the app:

   ```bash
   npm run dev
   ```

   Open **Supabase Studio** at `http://localhost:54323` while the local stack is running.

### Connect to **remote** Supabase (hosted project)

1. **Create a project** in the [Supabase Dashboard](https://supabase.com/dashboard) (note the **project ref** in the default URL: `https://<project-ref>.supabase.co`).

2. **Link this repo** to that project (CLI must be logged in):

   ```bash
   supabase login
   supabase link --project-ref <your-project-ref>
   ```

3. **Push the same schema** your app expects (from `supabase/migrations/`):

   ```bash
   supabase db push
   ```

   Resolve any prompts about remote changes. After a successful push, the hosted DB matches your migration files.

4. **Get browser-safe keys** from the dashboard: **Project Settings → API**

   - **Project URL** → `VITE_SUPABASE_URL` (e.g. `https://abcdefgh.supabase.co`)
   - **anon public** → `VITE_SUPABASE_ANON_KEY` (never commit the **service_role** key to the frontend)

5. **Production-mode env** (used by `npm run build` and `npm run preview`):

   ```bash
   cp apps/frontend/.env.production.example apps/frontend/.env.production.local
   ```

   Fill in the **Project URL** and **anon public** key from the dashboard. Set **`VITE_USE_SUPABASE=true`**.

6. Build / preview against hosted Supabase:

   ```bash
   npm run build
   npm run preview
   ```

7. **Row Level Security:** new tables may have no RLS policies yet. Before exposing the hosted project to real users, add RLS policies (or restrict writes to trusted backends). Until then, treat the anon key exposure as a security review item.

---

## Supabase CLI quick reference

| Command | What it does |
|---------|----------------|
| `supabase start` | Start local stack (Postgres, API, Studio, …) |
| `supabase stop` | Stop local stack (data stays in Docker volumes) |
| `supabase db reset` | Recreate local DB from migrations (+ seed if configured) |
| `supabase status` | Print local API URL, anon key, **service_role** (for scripts only) |
| `supabase login` | Authenticate CLI for linking / remote commands |
| `supabase link --project-ref <ref>` | Associate repo with a hosted project |
| `supabase db push` | Apply local migrations to the **linked** remote database |

---

## Data migration (localStorage → JSON → Postgres)

1. Run the app **without** Supabase (`VITE_USE_SUPABASE=false` or unset) if you still have data only in the browser.
2. Use **Export Data** in the nav → `localstore-dump.json`.
3. Seed **local** or **remote** (service role bypasses RLS — keep this file secret):

   ```bash
   cp .env.seed.example .env.seed
   # Edit .env.seed: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
   # Local: keys from `supabase status`. Remote: Dashboard → Settings → API.
   npm run seed:from-dump -- ./localstore-dump.json
   ```

   The seed script auto-loads **repo-root `.env.seed`** if it exists (gitignored). You can still `export` variables in the shell instead.

---

## Local backend (DynamoDB Local)

The backend (`apps/backend`, Hono on Node) runs against DynamoDB Local in Docker. No AWS account or credentials are needed.

**Prerequisites:** Docker running, and a one-time login to the Oura registry that hosts the image: `docker login docker.artifacts.oura.cloud -u main` (enter your Cloudsmith entitlement token when prompted; see the Cloudsmith onboarding page).

| Command | What it does |
|---------|--------------|
| `npm run db:up` | Start DynamoDB Local (port 8000) and wait until it is healthy |
| `npm run db:down` | Stop it (data is in-memory and is lost) |
| `npm run db:reset` | `db:down` then `db:up`, giving an empty database |
| `npm run dev:backend` | Create the table if missing and start the backend with reload on `http://localhost:8787` (check `GET /health`) |
| `npm run dev:all` | `db:up`, then backend and frontend dev server together; Ctrl-C stops everything |

`npm run dev:all` exits non-zero if the data store cannot be started or the backend is not healthy within 60 s. `npm run dev` still starts only the frontend.

`npm test` and `npm run check` need DynamoDB Local running (`npm run db:up`).

### Local API

The backend exposes a **data sync API** for local testing. All endpoints except `GET /health` require sign-in.

**Endpoints:**

- **`GET /health`** — no sign-in required. Returns `200` with `{"status":"ok","version":"..."}` when the data store is reachable and the table exists, otherwise `503` with `{"status":"unavailable","version":"..."}`.
- **`POST /sync/push`** — upload up to 100 changes (≤ 1 MiB total):
  - Body: `{ "changes": [ /* array of changes */ ] }`
  - Returns per-change results: `{ "results": [ { "index": ..., "status": "applied"|"duplicate"|"rejected", ... } ], "cursor": "..." }`
- **`GET /sync/pull?since=<cursor>&limit=<1-500>`** — download snapshots of entities changed since a given cursor:
  - Returns: `{ "entities": [ /* array of snapshots */ ], "cursor": "...", "hasMore": true|false }`
  - Keep pulling while `hasMore` is true, updating `since` to the new cursor each time
- **`GET /export`** — download all your data (entities including deleted, full change history) as a JSON file

**Sign-in:**

Pass `Authorization: Bearer dev:<userId>` with each protected request. The `<userId>` must be 1–64 alphanumeric characters, hyphens, or underscores.

The backend refuses to start with `AUTH_MODE=dev` unless:
- `DYNAMODB_ENDPOINT` is a loopback address (`localhost`, `127.0.0.1`, or `::1`)
- `NODE_ENV` is not `production`

Without `AUTH_MODE`, all protected endpoints return 401. `npm run dev:all` and `npm run dev:backend` set `AUTH_MODE=dev` by default.

**Example: push one task and pull it back**

Start DynamoDB Local (no-op if already running):

```bash
npm run db:up
```

In another terminal, start the backend:

```bash
npm run dev:backend
```

The backend logs a JSON line with `"message":"server listening"` when ready. Verify it is healthy:

```bash
curl -s http://127.0.0.1:8787/health
```

(Alternatively, use `npm run dev:all` to start DynamoDB Local, backend, and frontend in one command.)

This example uses `uuidgen` and `jq`. Create IDs and sign-in token:

```bash
USER_ID="readme-demo"
TASK_ID=$(uuidgen | tr A-Z a-z)
CHANGE_ID=$(uuidgen | tr A-Z a-z)
AUTH_HEADER="Authorization: Bearer dev:${USER_ID}"
```

Push a task upsert:

```bash
curl -s -X POST http://127.0.0.1:8787/sync/push \
  -H "${AUTH_HEADER}" \
  -H "Content-Type: application/json" \
  -d "{
    \"changes\": [
      {
        \"changeId\": \"${CHANGE_ID}\",
        \"deviceId\": \"laptop\",
        \"hlc\": { \"wallMs\": 1730000000000, \"counter\": 0 },
        \"entityType\": \"task\",
        \"entityId\": \"${TASK_ID}\",
        \"op\": \"upsert\",
        \"fields\": {
          \"title\": \"Try the API\",
          \"urgency\": true,
          \"importance\": true
        }
      }
    ]
  }"
```

Verify the push succeeded (response should include `"status":"applied"`). Then pull the task back:

```bash
curl -s "http://127.0.0.1:8787/sync/pull?limit=100" \
  -H "${AUTH_HEADER}" | jq --arg id "$TASK_ID" '.entities[] | select(.entityId==$id)'
```

Stop the backend when done (e.g., Ctrl-C if run in the foreground).

For the exact entity and change schemas, see `packages/shared/src/sync/change.ts` and `packages/shared/src/sync/entities.ts`.

---

## LocalStorage fallback

Set **`VITE_USE_SUPABASE=false`** (or leave Supabase URL/key empty and use local-only flow) to use **localStorage** only — no Docker or hosted project required.

---

## Build and lint

```bash
npm run build
npm run lint
```
