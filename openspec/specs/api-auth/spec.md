# api-auth Specification

## Purpose

Defines how the backend authenticates callers of its data endpoints, including the development-only sign-in stub and the guards that make it impossible to enable outside local development.

## Requirements

### Requirement: Data endpoints require an authenticated identity
Every data endpoint (`POST /sync/push`, `GET /sync/pull`, `GET /export`) SHALL require an authenticated identity. A request without valid credentials SHALL get `401` with body `{"error":"unauthorized"}` and SHALL NOT read or write any data. `GET /health` SHALL remain available without sign-in. When no authenticator is configured, every data endpoint SHALL respond `401`.

#### Scenario: Missing credentials
- **WHEN** a client calls `GET /sync/pull` without an `authorization` header
- **THEN** the response is `401` with `error` `unauthorized`

#### Scenario: Invalid credentials do not write
- **WHEN** a client calls `POST /sync/push` with valid changes and an invalid `authorization` header
- **THEN** the response is `401` and no change is stored

#### Scenario: No authenticator configured
- **WHEN** the backend runs without `AUTH_MODE` set and a client calls any data endpoint with any `authorization` header
- **THEN** the response is `401`

#### Scenario: Health needs no sign-in
- **WHEN** a client calls `GET /health` without an `authorization` header
- **THEN** the response is not `401`

### Requirement: Development sign-in stub
When `AUTH_MODE` is `dev`, the backend SHALL accept `authorization: Bearer dev:<userId>`, where `<userId>` is 1–64 characters drawn from letters, digits, `-` and `_`, and SHALL treat the request as signed in as that user. Any other `authorization` value SHALL be rejected with `401`.

#### Scenario: Valid dev token
- **WHEN** the backend runs with `AUTH_MODE=dev` and a client calls `GET /sync/pull` with `authorization: Bearer dev:alice`
- **THEN** the response is `200` and contains only user `alice`'s data

#### Scenario: Malformed dev token
- **WHEN** the backend runs with `AUTH_MODE=dev` and a client sends `authorization: Bearer dev:` or `authorization: Bearer dev:a b`
- **THEN** the response is `401`

### Requirement: Dev sign-in stub cannot be enabled outside local development
The backend SHALL refuse to start, exiting non-zero with a message naming the reason, when `AUTH_MODE` is `dev` and any of the following holds:
- `NODE_ENV` is `production`.
- No local data store endpoint is configured.
- The data store endpoint's host is not a loopback address (`localhost`, `127.0.0.1` or `::1`).

It SHALL also refuse to start when `AUTH_MODE` has any value other than unset or `dev`. The dev authenticator SHALL be loadable only by the local Node entry point. Importing it from any other backend module SHALL fail `npm run lint`.

#### Scenario: Production environment
- **WHEN** the backend starts with `AUTH_MODE=dev` and `NODE_ENV=production`
- **THEN** it exits non-zero with a message saying dev sign-in is not allowed in production

#### Scenario: Real AWS data store
- **WHEN** the backend starts with `AUTH_MODE=dev` and no `DYNAMODB_ENDPOINT`
- **THEN** it exits non-zero with a message saying dev sign-in requires a local data store

#### Scenario: Non-loopback endpoint
- **WHEN** the backend starts with `AUTH_MODE=dev` and `DYNAMODB_ENDPOINT=https://dynamodb.eu-north-1.amazonaws.com`
- **THEN** it exits non-zero

#### Scenario: Unknown auth mode
- **WHEN** the backend starts with `AUTH_MODE=cognito`
- **THEN** it exits non-zero with a message naming the unsupported mode

#### Scenario: Import from another module
- **WHEN** a backend module other than the local Node entry point imports the dev authenticator
- **THEN** `npm run lint` fails
