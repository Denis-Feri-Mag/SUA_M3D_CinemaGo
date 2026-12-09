# Logs

Collects the logs of all CinemaGo services. Every service sends its logs to RabbitMQ, this service pulls them from the queue and saves them in PostgreSQL (`m3d_logs`). Written in Rust with Axum, sqlx and lapin (RabbitMQ client).

## Run with docker

From the repo root:

```powershell
Copy-Item .env.example .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build logs logs-db rabbitmq
```

The service is on http://localhost:8088 and Swagger is on http://localhost:8088/docs.
The RabbitMQ UI is on http://localhost:15672, log in with `RABBITMQ_USER` and `RABBITMQ_PASSWORD` from the root `.env`.

## Run locally

Start the database and RabbitMQ with compose, then:

```powershell
cd backend/logs
Copy-Item .env.example .env
cargo run
```

The table is created on startup.

## How it works

- Exchange `cinemago-logs` (direct), queue `cinemago-logs-queue` (durable), routing key `log`. The services and this service create them when they connect, so it does not matter who starts first
- Every message is one log as JSON: `{ timestamp, level, url, correlationId, service, message }`, see "Logging" in [docs/CONVENTIONS.md](../../docs/CONVENTIONS.md#logging)
- `POST /logs` connects to RabbitMQ and takes messages with `basic_get` until the queue is empty. Every message is saved first and acked after, so a message is not lost when the insert fails
- A message that is not our JSON (for example a plain text line) is still saved. Missing fields get `-` or `unknown`, the time is when it was pulled. A line in our stdout format is split into its parts
- This service also logs its own requests, they show up after the next `POST /logs`
- On start it also creates the read-only database user `grafana_reader` if `GRAFANA_DB_PASSWORD` is set. Grafana uses it to read the logs table

## Code layout

- `src/controllers/` read the request and return the HTTP status and JSON. The Swagger docs are on these functions
- `src/services/log_service.rs` pulling from the queue, reading the messages, the date range and the admin check
- `src/db/` table creation and the SQL queries (`log_repository.rs`)
- `src/models/` database row and responses
- `src/auth/` reads the logged in user from the headers Traefik sets (`CurrentUser`)
- `src/logging/` logs to stdout and RabbitMQ and the correlation id, same code as in users and reservations
- `src/main.rs` starts the service, `src/config.rs` env variables, `src/state.rs` shared state
- `src/routes.rs` router, `src/openapi.rs` Swagger spec, `src/errors.rs` JSON errors
- `src/endpoint_tests.rs` endpoint tests

## Env variables

| Name              | What it is                                                         |
|-------------------|--------------------------------------------------------------------|
| PORT              | Port the service listens on (default 8080)                         |
| DB_URL            | Postgres connection string for m3d_logs (required)                 |
| RABBITMQ_URL      | RabbitMQ, like `amqp://cinemago:changeme@localhost:5672` (required) |
| GRAFANA_DB_PASSWORD | Password of the read-only user grafana_reader for Grafana (empty = not created) |
| RUST_LOG          | Log level for libraries like sqlx (default `info,sqlx=warn,lapin=off`) |
| TEST_DB_URL       | Only for the ignored test, see Tests                               |
| TEST_RABBITMQ_URL | Only for the ignored test, see Tests                               |

## Table

`logs`: id, log_timestamp (when it happened in the other service), level, url, correlation_id, service, message, saved_at (when it was pulled from RabbitMQ). There is an index on log_timestamp.

## Endpoints

| Method | Path                          | Token | What it does                                              |
|--------|-------------------------------|-------|-----------------------------------------------------------|
| GET    | /health                       | no    | Health check                                              |
| POST   | /logs                         | admin | Take all logs from the queue and save them, `{ "saved": 12 }` |
| GET    | /logs/{dateFrom}/{dateTo}     | admin | Saved logs between the two dates, sorted by time          |
| DELETE | /logs                         | admin | Delete all saved logs, `{ "deleted": 12 }`                |

Through Traefik the paths start with `/api`, for example `POST http://localhost:8080/api/logs` with an admin token.
Without a user the answer is 401, for a normal user 403. If RabbitMQ is down `POST /logs` answers 503.

The dates are checked against the log's own timestamp (`log_timestamp`), not the time it was saved. Use dates like `2026-12-09` (UTC days, `dateTo` includes the whole day) or full times like `2026-12-09T10:30:00Z`. A bad date or `dateFrom` after `dateTo` gives 400.

Example answer of `GET /logs/2026-12-09/2026-12-09`:

```json
[
  {
    "id": 7,
    "timestamp": "2026-12-09T09:57:15.239Z",
    "level": "INFO",
    "url": "http://localhost:8080/api/reservations",
    "correlationId": "4f1c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e",
    "service": "reservations-service",
    "message": "reservation 1 created for screening 1",
    "savedAt": "2026-12-09T09:57:38.386Z"
  }
]
```

## Tests

```powershell
cargo test
```

Unit tests cover reading the messages and the dates. Endpoint tests in `src/endpoint_tests.rs` call the router directly and do not need a database.
The test marked `#[ignore]` needs the dev database and RabbitMQ (start them with the dev menu first). It sends two messages, pulls them, reads them and deletes them:

```powershell
$env:TEST_DB_URL = "postgres://m3d_logs:changeme@localhost:5439/m3d_logs"
$env:TEST_RABBITMQ_URL = "amqp://cinemago:changeme@localhost:5672"
cargo test -- --ignored
```

It empties the queue and deletes all saved logs, so only run it on the dev setup.

## OpenAPI

The spec is served on `/openapi.json`. The same spec is saved in `openapi.json` in this folder.
After changing endpoints, update it with:

```powershell
Invoke-WebRequest http://localhost:8088/openapi.json -OutFile openapi.json
```
