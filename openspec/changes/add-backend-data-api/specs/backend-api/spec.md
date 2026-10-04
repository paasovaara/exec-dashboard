# Spec Delta

## MODIFIED Requirements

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
