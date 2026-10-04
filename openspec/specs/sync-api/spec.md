# sync-api Specification

## Purpose

Defines the backend's sync-shaped data API: how clients push changes, pull current state and export all their data, and the rules by which changes are validated, merged and recorded so that no accepted information is ever lost.

## Requirements

### Requirement: Change format
A change SHALL be a JSON object with:
- `changeId`: a UUID chosen by the client.
- `deviceId`: 1–64 characters drawn from letters, digits, `-` and `_`.
- `hlc`: a hybrid logical clock `{ "wallMs": <integer ≥ 0>, "counter": <integer 0–65535> }`.
- `entityType`: one of `task`, `person`, `initiative`, `program`, `activity`.
- `entityId`: a UUID.
- `op`: `upsert` or `delete`.

An `upsert` SHALL carry `fields` (scalar fields to set), `links` (link-list operations), or both, and SHALL carry at least one field or link operation. A `delete` SHALL carry neither.

Fields and their wire types per entity type:

| Entity | Required to exist | Optional (`null` clears) | Link lists |
|---|---|---|---|
| `task` | `title` (non-empty string), `urgency` (boolean), `importance` (boolean) | `status` (`active`/`done`/`deleted`), `details` (string), `dueDate` (ISO 8601 date-time), `metadata` (object) | `linkedInitiativeIds`, `linkedProgramIds` |
| `person` | `firstname`, `lastname` (non-empty strings) | `title`, `avatar` (strings) | — |
| `initiative` | `title` (non-empty string), `ragStatus` (`red`/`amber`/`green`), `priority` (`P0`/`P1`/`P2`), `needsAttention` (boolean) | `targetDate` (string), `driId` (UUID) | — |
| `program` | `title`, `ragStatus`, `priority` (as for initiative) | `targetDate` (string) | `initiativeIds` |
| `activity` | `type` (`task_added`/`task_done`/`task_deleted`), `taskId` (UUID), `taskTitle` (string), `timestamp` (ISO 8601 date-time) | `metadata` (object) | — |

A link operation SHALL be `{ "add"?: UUID[], "remove"?: UUID[] }` for one link list of that entity type. A change SHALL NOT name a field or link list that its entity type does not have. No string field SHALL exceed 10,000 characters, and no `metadata` object SHALL exceed 10,000 characters when serialized as JSON.

#### Scenario: Valid task upsert is accepted
- **WHEN** a client pushes an `upsert` for a new `task` with `title`, `urgency` and `importance` set and `links.linkedProgramIds.add` containing one UUID
- **THEN** the change's result is `applied`

#### Scenario: Unknown field is rejected
- **WHEN** a client pushes an `upsert` for a `person` whose `fields` contain `ragStatus`
- **THEN** the change's result is `rejected` with error `validation_failed` and an issue whose path points at `fields.ragStatus`

#### Scenario: Wrong field type is rejected
- **WHEN** a client pushes an `upsert` for an `initiative` with `priority` set to `P9`
- **THEN** the change's result is `rejected` with error `validation_failed`

#### Scenario: Empty upsert is rejected
- **WHEN** a client pushes an `upsert` with neither `fields` nor `links`
- **THEN** the change's result is `rejected` with error `validation_failed`

#### Scenario: Oversized string is rejected
- **WHEN** a client pushes an `upsert` for a `task` whose `details` is 10,001 characters long
- **THEN** the change's result is `rejected` with error `validation_failed`

### Requirement: Push applies a batch of changes in order, idempotently
`POST /sync/push` SHALL accept `{ "changes": [ ... ] }` with 1–100 changes and SHALL process them in array order.

It SHALL respond `200` with:
- `results`: one entry per submitted change, in the same order. Each entry holds `index`, the submitted `changeId` (when it was a string) and `status`, which is one of:
  - `applied`, with the server-assigned `seq`.
  - `duplicate`, with the `seq` originally assigned to that `changeId`.
  - `rejected`, with `error` (`validation_failed` or `incomplete_entity`) and `issues` (a list of `{ path, message }`).
- `cursor`: the caller's latest cursor after the push.

Re-sending a change whose `changeId` was already applied for that user SHALL NOT change any data or add history. A rejected change SHALL NOT be stored and SHALL NOT prevent the remaining changes in the batch from being processed.

If the body is not JSON, is not an object with a `changes` array of 1–100 items, or exceeds 1 MiB, the backend SHALL apply nothing. It SHALL respond `400` `{"error":"invalid_request","issues":[...]}` for malformed bodies and `413` `{"error":"payload_too_large"}` for oversized ones. Error issues SHALL describe the location and the rule violated, and SHALL NOT echo submitted values.

#### Scenario: Batch applied in order
- **WHEN** a client pushes three valid changes in one request
- **THEN** the results list three `applied` entries in the submitted order with strictly increasing `seq`

#### Scenario: Re-sent change is a duplicate
- **WHEN** a client pushes a change, then pushes the same `changeId` again
- **THEN** the second result is `duplicate` with the same `seq` as the first, and a pull shows the entity unchanged and the history has one entry for that change

#### Scenario: Rejected change does not block the batch
- **WHEN** a client pushes three changes where the second is invalid
- **THEN** the results are `applied`, `rejected`, `applied`, and only the first and third are in the history

#### Scenario: Too many changes
- **WHEN** a client pushes 101 changes
- **THEN** the response is `400` with `error` `invalid_request` and no change is stored

#### Scenario: Body too large
- **WHEN** a client pushes a body larger than 1 MiB
- **THEN** the response is `413` with `error` `payload_too_large` and no change is stored

#### Scenario: Validation error does not echo values
- **WHEN** a client pushes an invalid change whose `title` contains the text `secret-marker`
- **THEN** neither the response body nor any log line contains `secret-marker`

### Requirement: New entities must be complete
When an `upsert` targets an entity that does not exist yet for the caller, the backend SHALL reject it with `incomplete_entity` unless the resulting entity has every field listed as "required to exist" for its type. An `upsert` to an existing entity MAY set any subset of fields. A required field SHALL NOT be cleared with `null`.

#### Scenario: Create without required field
- **WHEN** a client pushes the first `upsert` for a new `task` with only `title` set
- **THEN** the result is `rejected` with error `incomplete_entity`

#### Scenario: Partial update of existing entity
- **WHEN** a task exists and a client pushes an `upsert` setting only `details`
- **THEN** the result is `applied` and a pull shows the new `details` with all other fields unchanged

#### Scenario: Clearing a required field
- **WHEN** a client pushes an `upsert` for an existing task with `title` set to `null`
- **THEN** the result is `rejected` with error `validation_failed`

### Requirement: Per-field last-writer-wins by hybrid logical clock
For each field, the backend SHALL keep the value from the change with the greatest clock, comparing `hlc.wallMs`, then `hlc.counter`, then `deviceId` (lexicographically). When all three are equal, the change applied later SHALL win. Fields not named in a change SHALL keep their current values. A change whose clock is older than a field's current clock SHALL still be accepted into the history but SHALL NOT alter that field.

#### Scenario: Different fields edited concurrently
- **WHEN** device A pushes a `title` change and device B pushes a `dueDate` change for the same task, each with clocks newer than the task's current values
- **THEN** a pull shows both the new title and the new due date

#### Scenario: Same field, older clock arrives later
- **WHEN** a change setting `title` to "B" with `wallMs` 2000 is applied, and then a change setting `title` to "A" with `wallMs` 1000 is pushed
- **THEN** the second result is `applied`, a pull shows title "B", and the history contains both changes

#### Scenario: Equal wall time, counter decides
- **WHEN** two changes set the same field with equal `wallMs`, one with `counter` 1 and one with `counter` 2
- **THEN** the value from the change with `counter` 2 is kept regardless of push order

#### Scenario: Equal clock, device id decides
- **WHEN** two changes set the same field with equal `wallMs` and `counter` from devices `a` and `b`
- **THEN** the value from device `b` is kept regardless of push order

### Requirement: Link lists merge as sets
Each id in a link list SHALL be decided on its own. An `add` or `remove` of an id SHALL take effect only if its clock (compared as for fields) is newer than the last operation on that same id in that list. Operations on different ids SHALL never override each other. Snapshots SHALL return each link list as an array of the currently present ids.

#### Scenario: Concurrent additions are both kept
- **WHEN** device A adds initiative X to a program and device B concurrently adds initiative Y to the same program
- **THEN** a pull shows the program's `initiativeIds` containing both X and Y

#### Scenario: Remove then stale add
- **WHEN** initiative X is removed from a program with `wallMs` 2000, and then an add of X with `wallMs` 1000 is pushed
- **THEN** a pull shows the program's `initiativeIds` without X

#### Scenario: Re-add after remove
- **WHEN** initiative X is removed from a program and later added again with a newer clock
- **THEN** a pull shows X in the program's `initiativeIds`

### Requirement: Deletes are tombstones that win
A `delete` SHALL mark the entity as deleted (a tombstone) and SHALL NOT erase its fields, links or history. A tombstoned entity SHALL stay deleted regardless of the clocks of later or concurrent changes. Upserts to a tombstoned entity SHALL be accepted into the history (result `applied`) but SHALL NOT make the entity visible again. A `delete` of an entity that does not exist SHALL create a tombstone. Snapshots of tombstoned entities SHALL have `deleted: true`.

#### Scenario: Delete wins over a newer edit
- **WHEN** a task is deleted, and then an `upsert` with a newer clock changes its title
- **THEN** a pull shows the task with `deleted: true`, and the history contains the edit

#### Scenario: Deleted data is kept
- **WHEN** a task with a title and details is deleted
- **THEN** an export shows the task with `deleted: true` and its last title and details intact

#### Scenario: Delete before create
- **WHEN** a `delete` is pushed for an id that does not exist, and then an `upsert` creating that entity is pushed
- **THEN** both results are `applied` and a pull shows the entity with `deleted: true`

### Requirement: Append-only change history
Every applied change SHALL be recorded in a per-user change history together with its server-assigned `seq` and the server time it was received. Sequence numbers SHALL be unique per user and strictly increasing in the order changes were applied. The API SHALL offer no way to modify or remove history entries.

#### Scenario: History records overwritten values
- **WHEN** a task's title is set to "A" and later to "B"
- **THEN** the export's change history contains both changes with "A" and "B" and increasing `seq`

#### Scenario: Concurrent pushes get distinct sequence numbers
- **WHEN** two push requests for the same user are processed concurrently
- **THEN** every applied change across both responses has a distinct `seq`, and no change is lost

### Requirement: Pull returns entities changed since a cursor
`GET /sync/pull` SHALL accept an optional `since` cursor (an opaque string from an earlier push, pull or export response; omitted means from the beginning) and an optional `limit` (1–500, default 500 entities). It SHALL respond `200` with:
- `entities`: snapshots of the caller's entities changed after the cursor. Each snapshot is `{ entityType, entityId, deleted, data, seq }`. `data` holds the current fields and link arrays. `seq` is the sequence of the last change applied to the entity.
- `cursor`: a cursor to pass as `since` next time.
- `hasMore`: `true` when further pages are available.

Following `cursor` until `hasMore` is `false`, starting from no cursor, SHALL yield every entity of the caller, including tombstones, in its current state. An invalid `since` or `limit` SHALL return `400` with `error` `invalid_request`.

#### Scenario: Initial pull
- **WHEN** a client with stored tasks, persons, initiatives, programs and activity calls `GET /sync/pull` without `since`
- **THEN** it receives snapshots of all of them, and the final page has `hasMore: false`

#### Scenario: Incremental pull
- **WHEN** a client pulls, stores the returned cursor, another device changes one task, and the client pulls again with `since` set to the stored cursor
- **THEN** the second pull returns that task's current snapshot and not the unchanged entities

#### Scenario: Nothing changed
- **WHEN** a client pulls with the latest cursor and nothing has changed since
- **THEN** the response has an empty `entities` list and `hasMore: false`

#### Scenario: Paging
- **WHEN** a client with 3 entities pulls with `limit=2` and follows the returned cursor
- **THEN** the pages together contain all 3 entities and the last page has `hasMore: false`

#### Scenario: Invalid cursor
- **WHEN** a client calls `GET /sync/pull?since=not-a-cursor`
- **THEN** the response is `400` with `error` `invalid_request`

### Requirement: Export of all user data
`GET /export` SHALL respond `200` with a JSON file download (`content-disposition: attachment`). The file SHALL contain:
- `formatVersion`: `1`.
- `exportedAt`: an ISO 8601 date-time.
- `cursor`: the caller's latest cursor.
- `entities`: snapshots of all the caller's entities, including tombstones, in the pull snapshot format.
- `changes`: the caller's full change history in `seq` order. Each entry holds the original change plus `seq` and `receivedAt`.

#### Scenario: Export contains everything
- **WHEN** a client with entities, a deleted entity and several changes calls `GET /export`
- **THEN** the file contains every entity (the deleted one with `deleted: true`) and every applied change in increasing `seq` order

#### Scenario: Export of an empty account
- **WHEN** a signed-in user with no data calls `GET /export`
- **THEN** the response is `200` with empty `entities` and `changes` lists

### Requirement: Data is partitioned per user
Every read and write SHALL be scoped to the authenticated caller's user id, taken only from the caller's identity and never from the request body, query or path. Two users SHALL be able to use the same `entityId` or `changeId` without affecting each other.

#### Scenario: Other user's data is invisible
- **WHEN** user A pushes a task and user B calls `GET /sync/pull` and `GET /export`
- **THEN** user B's responses do not contain user A's task

#### Scenario: Same entity id for two users
- **WHEN** user B pushes an `upsert` for an `entityId` that user A already uses
- **THEN** user B's change creates or updates only user B's entity, and user A's pull is unchanged

#### Scenario: Same change id for two users
- **WHEN** user A and user B each push a change with the same `changeId`
- **THEN** both results are `applied`

### Requirement: Links are stored as pushed
The backend SHALL store link ids exactly as the merge rules produce them. It SHALL NOT remove links on its own when a linked entity is deleted or does not exist, and SHALL NOT validate that link targets or `driId` exist. Consumers SHALL treat a link or `driId` whose target is tombstoned or unknown as absent.

#### Scenario: Link to a deleted initiative is kept in storage
- **WHEN** a program links initiative X and initiative X is then deleted
- **THEN** a pull returns X as a tombstone and the program's `initiativeIds` still contains X

#### Scenario: Link to an unknown id is accepted
- **WHEN** a client adds a link to an id that has never been pushed
- **THEN** the result is `applied`
