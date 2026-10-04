# backend-api Specification

## Purpose

Defines the cross-cutting HTTP behavior of the Exec Dashboard backend: health reporting, request correlation, structured logging and safe error responses that every endpoint inherits.

## Requirements

### Requirement: Health endpoint reports data store reachability
The backend SHALL expose `GET /health`, which needs no sign-in, returns a JSON body and never returns user data. When the backend can reach its data store and the data table exists, it SHALL respond `200` with `{"status":"ok","version":"<backend version>"}`. When the data store cannot be reached or the table is missing, it SHALL respond `503` with `{"status":"unavailable","version":"<backend version>"}` within 3 seconds rather than hanging.

#### Scenario: Data store reachable
- **WHEN** a client calls `GET /health` and the data store is running with the table present
- **THEN** the response is `200` with `status` `ok` and the backend's version

#### Scenario: Data store unreachable
- **WHEN** a client calls `GET /health` and the data store is stopped or unreachable
- **THEN** the response is `503` with `status` `unavailable` within 3 seconds

#### Scenario: Table missing
- **WHEN** a client calls `GET /health` and the data store is reachable but the table does not exist
- **THEN** the response is `503` with `status` `unavailable`

### Requirement: Every request carries a correlation id
The backend SHALL attach a correlation id to every request. If the request has an `x-correlation-id` header with a value of 1–128 characters drawn from letters, digits, `-` and `_`, the backend SHALL use it. Otherwise it SHALL generate a new random id. The backend SHALL return the id in the `x-correlation-id` response header, including on error responses.

#### Scenario: Client supplies a valid correlation id
- **WHEN** a request arrives with `x-correlation-id: abc-123`
- **THEN** the response has `x-correlation-id: abc-123`

#### Scenario: Client supplies no correlation id
- **WHEN** a request arrives without an `x-correlation-id` header
- **THEN** the response has an `x-correlation-id` header with a newly generated non-empty id, different for each request

#### Scenario: Client supplies an invalid correlation id
- **WHEN** a request arrives with an `x-correlation-id` longer than 128 characters or with characters outside the allowed set
- **THEN** the backend ignores it and returns a newly generated id

### Requirement: Structured request and error logging
The backend SHALL write one JSON log line per completed request with at least the following:
- level, timestamp, component and backend version.
- correlation id.
- HTTP method.
- `route`: the matched route pattern, or `unmatched` when no route matched. Never the concrete request path or query string.
- status code and duration in milliseconds.
- For authenticated requests, the caller's user id.

Unhandled errors SHALL be logged at error level with the correlation id and error details. Logs SHALL NOT contain request or response bodies, entity field values, authorization headers or credentials.

#### Scenario: Request is logged
- **WHEN** a client calls `GET /health`
- **THEN** exactly one JSON log line for that request is written containing the correlation id returned to the client, method `GET`, route `/health`, the status code and a duration

#### Scenario: Unmatched path is not logged verbatim
- **WHEN** a client calls `GET /does-not-exist/abc123`
- **THEN** the request's log line has route `unmatched` and no log line contains `abc123`

#### Scenario: Query string is not logged
- **WHEN** a signed-in client calls `GET /sync/pull?since=<cursor>`
- **THEN** the request's log line has route `/sync/pull`, contains the caller's user id, and does not contain the cursor value

#### Scenario: Sensitive headers are not logged
- **WHEN** a request carries an `authorization` header
- **THEN** no log line contains the header's value

### Requirement: Safe error responses
For unknown routes the backend SHALL respond `404` with a JSON body `{"error":"not_found"}`. For any unhandled error it SHALL respond `500` with a JSON body `{"error":"internal_error","correlationId":"<id>"}`. Error responses SHALL NOT include stack traces, internal file paths or error messages from dependencies.

#### Scenario: Unknown route
- **WHEN** a client calls `GET /does-not-exist`
- **THEN** the response is `404` with body `{"error":"not_found"}` and an `x-correlation-id` header

#### Scenario: Unhandled error
- **WHEN** a handler throws an unexpected error
- **THEN** the response is `500` with `error` `internal_error` and the request's correlation id, the body has no stack trace or file path, and the error is logged at error level with the same correlation id
