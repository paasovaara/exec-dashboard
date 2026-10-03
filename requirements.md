# Exec Dashboard — Requirements

## Purpose

A personal dashboard for an executive (or senior leader) to answer two questions at a glance:

1. **What should I personally be doing right now?** — a prioritized personal task list.
2. **How are my most important programs and initiatives doing?** — a status view of the organization's critical objectives.

The two views are connected: personal tasks can be tied to the objectives they serve, so the user can see where their own attention is going.

## Users

A single user managing their own workload and tracking the health of strategic work. Multi-user collaboration, sharing and permissions are out of scope for now.

## Product Areas

The app has three main views, reachable from a persistent top navigation: **Matrix**, **Critical Objectives** and **Activity**. Matrix is the landing view.

---

### 1. Task Prioritization (Matrix)

**Need:** Quickly see and sort my tasks by what matters, so I focus on the right things first. Is based on Eisenhower Matrix - on x-axis is the urgency, on y-axis importancy. 

**Requirements**

- Tasks are shown on a 2×2 Eisenhower matrix with four quadrants:
  - Top left: Urgent & Important — *Do First*
  - Top right: Important & Not Urgent — *Schedule*
  - Bottom left: Urgent & Not Important — *Delegate*
  - Bottom right: Not Important & Not Urgent — *Eliminate*
- Each quadrant lists its active tasks by title and has a clear empty state ("No tasks").
- Quadrants are visually distinguished so the most critical one stands out and the least valuable one recedes.
- There needs to be functionality to add a new task in a simple and straight forward way. 
- A task has:
  - a **title** (required)
  - a **quadrant** (required — chosen with a compact visual selector next to the title)
  - optional **details**
  - optional **due date**
  - optional **links to critical objectives** (programs and/or initiatives; multiple allowed)
- Selecting a task opens it for editing. From there I can:
  - update any of its fields (including moving it to another quadrant)
  - **mark it done**
  - **delete it** (after an explicit confirmation that warns the action cannot be undone)
- Done and deleted tasks disappear from the matrix.
- Tasks that are due today or overdue are visibly flagged (with an icon and attention-drawing animation).
- Tasks linked to critical objectives show a link icon.

---

### 2. Critical Objectives 

**Need:** Maintain a living status view of the programs and initiatives that matter most, and see who owns each and where they stand.

**Concepts**

- **Program** — a top-level body of work grouping several initiatives.
- **Initiative** — a unit of work that can belong to one or more programs.
- **Person** — someone who can be assigned as an initiative's DRI (directly responsible individual).

**Requirements**

- The view shows each program as a card in a responsive grid, with an empty-state prompt to add the first one.
- There needs to be a simple intuitive way to create, update and delete a **Program**, **Initiative** and **Person**.
- Program and initiative each have:
  - **title** (required)
  - **RAG status** — Red / Amber / Green
  - **priority** — P0 (highest), P1 (default), P2 (lowest)
  - optional **target date**
- Initiatives additionally have:
  - an optional **DRI** chosen from people
  - a **"Needs Attention"** flag
  - the programs they belong to
- Programs can be linked to initiatives from the program form, and initiatives to programs from the initiative form — whichever is more convenient.
- A person has first name, last name (required), and optionally a job title and avatar link.
- Each program card shows its title, RAG status, priority, target date, and the list of its initiatives. Each initiative row shows its RAG status, priority, target date, DRI and a "needs attention" marker.
- Cards and rows are colour-coded by RAG status so health is readable at a glance.
- Initiatives within a program are ordered so the most worrying come first: needs-attention, then Red → Amber → Green, then P0 → P1 → P2, then alphabetically.
- Clicking a program or an initiative opens it for editing; both can be deleted after a confirmation. Deleting an initiative also removes it from any programs.

**Connection to tasks**

- Programs and initiatives show small icons for the active tasks linked to them, indicating each task's quadrant. Tasks that are neither urgent nor important are omitted.
- Hovering the icons lists the linked tasks by name.

---

### 3. Activity

**Need:** See a history of what I did with my tasks, so I can later reflect on my activities and their impact. The activity view should also contain analytics and reporting about everything that has happened. 

**Requirements**

- A reverse-chronological feed (newest first) of task events: **added**, **done**, **deleted**.
- User needs to have ability to filter and sort the list. 
- Each entry shows the event type, time, and task title. 
- For newly added tasks, the entry also notes the due date and whether the task was linked to initiatives or programs.
- Empty state when there is no activity yet.
- Trend analysis over time about Tasks, Programs and Initiatives, on multiple dimensions. These dimensions are to be defined. 
---

## Cross-cutting Experience

- **Error visibility:** If loading or saving data fails, a clear, non-blocking error message appears at the top of every view.
- **Confirmations:** Destructive actions (deleting tasks, programs, initiatives) always require explicit confirmation.
- **Dialogs for editing:** Creating and editing happens in modal dialogs, so the user never loses their place in the underlying view.
- **Responsive:** Usable on both desktop and mobile — grids collapse to a single column, and controls are large enough for touch.
- **Look and feel:** A professional color palette and style; specific colors are reserved for meaning (urgency quadrants, RAG status, alerts).
- **Loading states:** Views show a simple "Loading…" message while data is being fetched.
- **Sign-in:** The user signs in once per device (passkey or password + MFA) and stays signed in. Nothing is visible without signing in.
- **Sync status:** A small, always-visible indicator shows one of: *Synced*, *Syncing*, *Offline — N changes waiting to sync*, or *Sync problem* (with a way to see details and retry). The user can keep adding and editing while offline; nothing is blocked or lost.
- **Installable:** The app can be installed to the home screen / dock and opens instantly, even with no connection.

## Out of Scope (current)

- Multiple users, sharing, or permissions (a single account is used)
- Restoring done or deleted tasks from the UI, or browsing a done-task archive other than the activity feed (deleted data is nevertheless recoverable by the operator, see Data Safety)
- Recurring tasks, reminders or notifications

---

# Non-Functional Requirements

## Architecture shape

- The system consists of a **frontend** (installable web app), a **backend** (cloud API + data store) and **shared code** (types, validation schemas, sync/merge logic) used by both.
- The **backend is the source of truth**. All data is synced to it, and any device signing in receives the full, current data set.
- The frontend is **offline-first**: it keeps a complete local copy, reads and writes against that copy, and syncs in the background. The UI never waits on the network for a read or a write.

## Offline and sync

- Without a connection the user can do everything they can do online (view, add, edit, mark done, delete, link). The sync indicator reflects the offline state.
- Changes are queued durably on the device (surviving reloads, crashes and browser restarts) and are sent automatically when the connection returns, in order, with retry and back-off.
- Sync is **idempotent**: re-sending a change (because an acknowledgement was lost) never duplicates or corrupts data.
- Two-way sync: the client also pulls changes made elsewhere (another device or browser), on start-up, on regaining connectivity, on tab focus and periodically while open.
- **A queued change is only removed from the device after the backend has confirmed it.**

### Conflict resolution strategy

Conflicts are expected to be rare (one user, a few devices), so the strategy favours simplicity and never silently losing information:

1. **Granularity:** conflicts are resolved **per field**, not per record. Editing the title on one device and the due date on another merges cleanly.
2. **Ordering:** every change carries a hybrid logical clock timestamp (wall-clock time plus counter) and a device id, so ordering is deterministic and tolerates device clocks that are wrong. The backend assigns the final sequence.
3. **Same field edited concurrently:** the latest change wins (last-writer-wins by logical clock). The overwritten value is **not discarded** — it stays in the change history.
4. **Delete vs. edit:** a delete wins over a concurrent edit, but deletes are *soft* (tombstones), so the record and the competing edit remain recoverable.
5. **Link lists** (task↔objective links, program↔initiative membership): merged as set operations (add/remove of individual links), not as whole-list overwrites, so concurrent additions are both kept.
6. **Referential integrity:** a link pointing to something deleted elsewhere is dropped on merge rather than left dangling.
7. **Visibility:** when a remote change overwrote a local edit during merge, the user is told (non-blocking) and can see what was replaced.
8. The change history is **append-only** and sufficient to rebuild current state, which also feeds the Activity view and trend analysis.

## Data safety (guardrails)

The product has two phases, with a deliberate switch between them:

- **Pre-production (development):** data may be wiped and schemas may change in breaking ways. Local environments are disposable and can be re-seeded.
- **Production (from first real deployment, the "data freeze point"):** user data is treated as irreplaceable. Breaking changes and data loss are no longer acceptable. The guardrails below are in place *before* the first production deployment.

| Guardrail | Intent |
|---|---|
| **Point-in-time recovery** on the production data store (restore to any second in the last 35 days) | Undo accidents and bad deploys |
| **Scheduled backups** (daily, with long retention, stored in a separate backup vault) | Recover beyond the PITR window; survive table loss |
| **Automatic backup immediately before every production deploy** | A known-good restore point for every release |
| **Deletion protection** on the production table and **`protect`/retain-on-delete** on stateful infrastructure resources | A mistaken infrastructure change cannot drop the data store |
| **Infra change gate in CI:** the deploy preview must show no replace/delete of protected resources, or the pipeline stops and requires explicit human approval | Catches destructive infra changes before they apply |
| **Least-privilege runtime permissions:** the API's runtime role can read/write items but cannot delete tables, backups or alter the schema | Application bugs cannot destroy the store |
| **Separate deploy identity** with short-lived credentials, used only by CI | No standing admin credentials |
| **Soft delete everywhere:** deletes are tombstones, purged only by an explicit, rate-limited, manual process after a long retention period | User deletes are recoverable by the operator |
| **Append-only change history** | State can be rebuilt; bad merges can be inspected and reversed |
| **Expand/contract migrations only:** add fields and keep old ones working first, remove only in a later release after all clients have moved on. Migrations are scripted, re-runnable and tested | No big-bang schema changes |
| **Migration rehearsal:** every migration is run against a restored copy of production data in a throw-away stack before running in production | Real data catches what test data doesn't |
| **Backward-compatible API:** changes are additive; the backend rejects clients older than a minimum supported version with a clear "please update" message rather than mis-handling their data | Stale installed PWAs can't corrupt data |
| **Client never destroys data it has not synced:** local data and the pending queue are not cleared on sign-out, update or error while unsynced changes exist | Offline edits survive |
| **Server-side validation** of every write using the shared schemas | Garbage cannot enter the store |
| **User-accessible export** of all data as a file | The user always has their own copy |
| **Restore runbook with a periodic restore drill** | A backup that has not been restored is not a backup |
| **Alarms** on unusual delete volume, sync error rate and backup failure | Problems are noticed within hours, not weeks |

## Reliability and error handling

- **No swallowed exceptions.** Every caught error is either handled meaningfully, or logged and rethrown/surfaced. Empty catch blocks and unawaited promises are banned and enforced by lint rules in CI.
- User-visible failures are shown in the error banner in plain language; technical detail goes to the logs and to a "details" view for the sync problem state.
- Failures in one area (e.g. the Activity view) never take down the rest of the app (error boundaries per view).
- Network calls have timeouts, bounded retries with back-off, and distinguish "offline" from "server error" from "rejected data".

## Logging and observability

- **Backend and frontend both log in a structured (JSON) format** with level, timestamp, component, version and a **correlation id** that follows a request from the UI to the backend.
- Backend logs go to the cloud log service with a defined retention period.
- **Frontend logs** capture handled errors, uncaught exceptions, unhandled promise rejections and rendering errors, plus key sync events. They are buffered locally and shipped to the backend when online, so offline failures are not lost.
- Logs never contain secrets, tokens, or task/objective text content beyond what is needed to diagnose (ids are preferred).
- Alarms on error rate, plus a simple operational dashboard (request rate, errors, sync lag, cost).

## Security

- Every API call requires a valid signed-in identity; the backend authorises each request against the caller's identity and data is partitioned per user, so one user's id can never address another's records.
- All traffic is encrypted in transit; data is encrypted at rest.
- No secrets in the frontend bundle or in the repository; infrastructure credentials are short-lived (OIDC).
- Input validated at the edge with the shared schemas; no dynamic query construction from user input.
- Dependencies are installed through the company artifact registry and audited when added (company policy).
- A local-development shortcut for sign-in must be impossible to enable in a production build.

## Performance

- Reads and writes in the UI feel instant (served from the local copy); no spinner for normal interactions.
- Installed app starts and is usable in under 1 second on a warm start, with no network.
- Background sync of a typical change completes within a few seconds of connectivity.
- Designed for a data set of thousands of tasks and hundreds of objectives for one user — not for scale-out.

## Cost

- **Pay-per-use only.** No always-on servers, no provisioned capacity, no idle database instances. Expected idle cost is close to zero and total running cost in the low single-digit USD per month for one user.
- A budget alarm warns when monthly cost exceeds a set threshold.
- Log retention and backup retention are chosen deliberately to bound storage cost.

## Development and delivery

- **Monorepo** with clearly separated locations for the frontend, the backend, shared code and infrastructure.
- **Spec-driven development:** behaviour is specified first, and changes are proposed, reviewed and archived as specs; code and tests trace back to a spec. This document is the high-level input to those specs.
- **Everything runs locally:** frontend, backend, data store and the sync flow run on a developer machine (or agent sandbox) with one command, with no cloud account needed. All automated tests can run locally and in CI.
- **Promotion path:** local → automated tests → (recommended) a staging stack that mirrors production → production. Only a build that has passed all tests locally and in CI can be deployed. Production deployment is automated and repeatable, never manual.
- **Infrastructure as code:** all cloud resources are defined in code; there are no hand-made resources.
- **Testability by agents:** unit tests, API/integration tests and UI end-to-end tests are all runnable headlessly from the command line with machine-readable output, so AI coding agents can run them and act on failures. The offline/sync behaviour is covered by end-to-end tests (go offline, edit, reconnect, verify; two devices editing the same record).
- Static analysis (type-check, lint, format) is a blocking CI step.

## Browser and device support

- Current versions of Chrome, Safari, Firefox and Edge on desktop; Safari on iOS and Chrome on Android as installable mobile apps.

---

# Technology Selections

Selections marked **(proposed)** are my recommendations for you to confirm; the rest were given as decisions.

| Area | Selection | Rationale |
|---|---|---|
| Cloud platform | **AWS** | Decided |
| Infrastructure as code | **Pulumi** (TypeScript) | Decided; same language as the rest of the stack |
| Language | **TypeScript** everywhere (strict mode) | Decided; one language lets types and validation be shared end to end |
| Repo layout | **Monorepo, npm workspaces**: `apps/frontend`, `apps/backend`, `packages/shared`, `infra/` | Extends the existing layout; backend and infra are added as separate locations |
| Spec-driven workflow | **OpenSpec** (`openspec/` folder: specs + change proposals) | Decided |
| Frontend framework **(proposed)** | **React 19 + Vite + Tailwind** (existing), plus **vite-plugin-pwa** (installable, offline shell) | Keep what already works; no rewrite |
| Local data store & sync client **(proposed)** | **IndexedDB** via **Dexie**, with a small custom sync engine (outbox queue + pull cursor) built on the shared merge logic | Durable offline storage that works in all target browsers; the data model is small enough that a custom engine is simpler than adopting a sync platform |
| Backend framework **(proposed)** | **Hono** on **AWS Lambda** (Node.js 22 LTS, arm64) | Tiny, fast cold starts, TypeScript-native, and the same app also runs as a plain Node server locally — so "run the backend locally" needs no emulation of the API layer |
| API protocol **(proposed)** | **REST/JSON** over **API Gateway HTTP API**, with the contract defined once as **Zod schemas** in `packages/shared` and an **OpenAPI** document generated from them | See "Why REST" below |
| Data store **(proposed)** | **DynamoDB** (on-demand, single table, per-user partition key) | Serverless, no idle cost, PITR and backups built in. The data is small and the access pattern is "sync everything for this user", which suits it |
| Authentication **(proposed)** | **Amazon Cognito** user pool, one account, passkey/MFA; API Gateway JWT authorizer | Decided in discussion; free at this scale |
| Frontend hosting **(proposed)** | **S3 + CloudFront** | Static, pay-per-use, HTTPS, global cache |
| Logging **(proposed)** | Backend: **AWS Lambda Powertools (TypeScript)** structured logger → CloudWatch Logs. Frontend: a thin logger + error boundary + global handlers, shipped in batches to a `POST /client-logs` endpoint | Structured logs, correlation ids, offline-safe client logging, no third-party service to pay for |
| Validation | **Zod** (shared) | One definition for types, form validation, API validation and OpenAPI |
| Unit & integration testing **(proposed)** | **Vitest** (+ React Testing Library for components; backend tests run against **DynamoDB Local**) | Fast, TypeScript-native, same config as Vite |
| E2E UI testing **(proposed)** | **Playwright** (see below) | |
| Backups & recovery | DynamoDB PITR + **AWS Backup** vault | Covers the data-safety guardrails |
| CI/CD | **GitHub Actions**, AWS access via **OIDC** only, actions pinned to commit SHAs | Company policy |
| Static analysis | **ESLint** (with `no-empty`, `no-floating-promises`, `no-misused-promises`), **Prettier**, `tsc --noEmit` | Enforces the "never swallow exceptions" rule |

## Why REST rather than GraphQL

- **Cost and simplicity:** API Gateway HTTP API + Lambda is the cheapest, simplest serverless combination. GraphQL on AWS means AppSync (priced per operation, with its own resolver model and local-dev story) or running a GraphQL server inside Lambda, which adds weight for no benefit here.
- **The API is tiny and sync-shaped:** essentially "push my changes", "give me changes since cursor N", "sign-in/profile" and "ship logs". GraphQL's strengths (flexible queries across large graphs, many client types) don't apply.
- **Offline sync wants explicit change messages**, which fit a small set of REST endpoints better than GraphQL mutations and queries.
- **Types are still end-to-end:** shared Zod schemas give the same compile-time safety GraphQL codegen would.

Sketch of the API surface: `POST /sync/push` (batch of changes, idempotent by change id), `GET /sync/pull?since=<cursor>`, `GET /export`, `POST /client-logs`, `GET /health`.

## Why Playwright for UI end-to-end tests (rather than Maestro)

Maestro is an excellent choice for native iOS/Android apps, and it does have a web (beta) mode. For this product, I propose **Playwright** instead, because:

- This is a web app / PWA, and Playwright is its best-supported tool, running real Chromium, Firefox and WebKit headlessly.
- **Offline is first-class**: the tests need to go offline, edit, come back, and simulate two devices editing the same data. Playwright can toggle network state, use multiple isolated browser contexts as "devices", and control the clock. Maestro's web mode cannot do this reliably.
- It is very agent-friendly: runs from the CLI, produces traces, screenshots and video on failure, and has an official MCP server so an agent can drive and debug a page directly.
- It starts against the local frontend + local backend with no cloud dependency.

Maestro would become the right addition if a native mobile wrapper (e.g. Capacitor or React Native) is ever introduced.

## Local development setup

- One command starts: the frontend dev server, the backend (Hono as a local Node server), and DynamoDB Local (container). Sign-in uses a development-only stub that is compiled out of production builds.
- A seed command loads realistic sample data; a reset command wipes everything (allowed pre-production).
- The same local stack is what Playwright and the backend integration tests run against, locally and in CI.
- Pulumi is only needed to deploy; local work needs no AWS account.

## Migration of existing data

- The current Supabase/browser-local data is imported once into the new backend using the existing export/seed tooling, adapted to the new data model. After a verified import, Supabase is retired and its code removed.
- This import is done **before** the data freeze point, so the import can be repeated if it needs correcting.

---

# Open Items

- **Analytics dimensions** for trend analysis in Activity are still to be defined (e.g. tasks completed per week, time-to-complete, quadrant mix over time, RAG status history per program/initiative). RAG history requires status changes to be recorded as events, which affects the change history and should be settled before the data freeze point.
- **Retention:** how long should activity/change history and soft-deleted records be kept? Proposed default: keep indefinitely (the volume is tiny), purge soft-deleted records only manually.
- **Staging stack:** proposed as a recommended step before production (rehearse migrations on a copy of real data). Confirm whether you want it, as it adds a small amount of cost and pipeline work.
- **Domain name and region:** the AWS region and custom domain for the app are not yet chosen.
