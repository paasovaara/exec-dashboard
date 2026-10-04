# local-dev-environment Specification

## Purpose

Defines how developers and agents run and test the full Exec Dashboard stack on one machine with no cloud account: local data store, one-command start and backend tests in the standard check.

## Requirements

### Requirement: Local data store with idempotent setup
The repository SHALL provide a local data store that runs in a container and needs no AWS account or credentials. A setup command SHALL create the backend's table if it is missing and SHALL succeed without changes if the table already exists. Local data SHALL be disposable: a reset command SHALL wipe it.

#### Scenario: First-time setup
- **WHEN** the local data store is running with no table and the setup command runs
- **THEN** the table exists and the command exits 0

#### Scenario: Re-running setup
- **WHEN** the setup command runs again with the table already present
- **THEN** it exits 0 and the table and its contents are unchanged

#### Scenario: No cloud credentials needed
- **WHEN** the local stack is started on a machine with no AWS credentials configured
- **THEN** the data store, setup command and backend all work

### Requirement: One command starts the full local stack
A single root command SHALL start the local data store, run the table setup, start the backend and start the frontend dev server, and SHALL stop all of them when it is interrupted. If any part fails to start, the command SHALL exit non-zero with output saying which part failed. The existing frontend-only `npm run dev` SHALL keep working unchanged.

#### Scenario: Full stack starts
- **WHEN** a developer runs the one-command start on a machine with Docker running
- **THEN** within 60 seconds `GET /health` on the local backend returns `200` and the frontend dev server serves the app

#### Scenario: Docker not running
- **WHEN** the one-command start runs while Docker is not available
- **THEN** it exits non-zero and the output says the local data store could not be started

### Requirement: Backend integration tests run in the standard check
Backend integration tests SHALL run against the local data store as part of `npm test` (and so `npm run check`), headless and with machine-readable output available through a reporter flag. Each test run SHALL use isolated data so runs can repeat and do not depend on each other. If the local data store is not reachable, the tests SHALL fail with a message saying how to start it, rather than being skipped.

#### Scenario: Tests pass with data store running
- **WHEN** the local data store is running and `npm test` runs
- **THEN** the backend integration tests run and pass, including the health scenarios against a real data store

#### Scenario: Data store not running
- **WHEN** the local data store is not running and `npm test` runs
- **THEN** the backend tests fail (non-zero exit) with a message naming the command that starts the data store

#### Scenario: Repeated runs are independent
- **WHEN** `npm test` runs twice in a row
- **THEN** both runs pass and neither depends on data left by the other
