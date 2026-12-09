# Reservations

Lets users book seats for a screening. Written in Rust with Axum, sqlx and PostgreSQL (`m3d_reservations`).

## Run with docker

From the repo root:

```powershell
Copy-Item .env.example .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build reservations reservations-db
```

The service is on http://localhost:8084 and Swagger is on http://localhost:8084/docs.

## Run locally

Start only the database with compose, then:

```powershell
cd backend/reservations
Copy-Item .env.example .env
cargo run
```

The tables are created on startup.

## Code layout

The code is split in layers, a bit like NestJS: controller -> service -> repository.

- `src/controllers/` read the request (path, query, body, logged in user), call the service and return the HTTP status and JSON. The Swagger docs are on these functions.
- `src/services/reservation_service.rs` business rules: who can see or change a reservation, page limits, pending only, last seat, the screenings check and cancel. Changes run in one transaction.
- `src/db/` data layer: table creation and the SQL queries (`reservation_repository.rs`), no rules here
- `src/models/` database rows and status values, requests (with validation rules, also the seat rules) and responses
- `src/auth/` reads the logged in user from the headers Traefik sets (`CurrentUser`)
- `src/clients/` calls to other services (screenings)
- `src/main.rs` starts the service, `src/config.rs` env variables, `src/state.rs` shared state
- `src/routes.rs` router, `src/openapi.rs` Swagger spec
- `src/logging/` logs to stdout and RabbitMQ, correlation id (see Logs)
- `src/errors.rs` JSON errors, `src/extractors.rs` JSON errors for bad bodies and paths
- `src/endpoint_tests.rs` endpoint tests

Paid or cancelled reservations cannot be changed. The check is done in the same SQL update that locks the reservation,
so two requests at the same time cannot both change it (for example remove the last two seats).

## Env variables

| Name           | What it is                                                 |
|----------------|------------------------------------------------------------|
| PORT           | Port the service listens on (default 8080)                 |
| DB_URL         | Postgres connection string for m3d_reservations (required) |
| SCREENINGS_URL | Base URL of the screenings service                         |
| NOTIFICATIONS_URL | Base URL of the notifications service                   |
| RABBITMQ_URL   | RabbitMQ for the logs, like `amqp://cinemago:changeme@localhost:5672` (empty = only stdout) |
| RUST_LOG       | Log level for libraries like sqlx (default `info,sqlx=warn,lapin=off`) |
| TEST_DB_URL    | Only for the ignored database tests, see Tests             |

## Tables

- `reservations`: id, user_id (UUID from the users service), screening_id, status (`pending`, `paid`, `cancelled`), created_at, updated_at
- `reservation_seats`: id, reservation_id, screening_id, seat_row, seat_number, cancelled_at

A unique index on (screening_id, seat_row, seat_number) for seats that are not cancelled makes sure a seat can only be booked once.
Two people booking the same seat at the same time get 409 `{ "error": "seat already taken" }`.

## Endpoints

| Method | Path                                         | Token          | What it does                                  |
|--------|----------------------------------------------|----------------|-----------------------------------------------|
| GET    | /health                                      | no             | Health check                                  |
| GET    | /reservations                                | any user       | Your reservations, `?page=1&pageSize=20`      |
| GET    | /reservations/{id}                           | owner or admin | One reservation with its seats                |
| GET    | /reservations/screenings/{screeningId}/seats | no             | Seats that are already taken                  |
| POST   | /reservations                                | any user       | Book seats, starts as `pending` (201)         |
| POST   | /reservations/{id}/pay                       | owner or admin | Set a pending reservation to `paid`           |
| PUT    | /reservations/{id}                           | owner or admin | Change the seats of a pending reservation     |
| PUT    | /reservations/{id}/status                    | admin          | Set status to `pending`, `paid` or `cancelled` |
| DELETE | /reservations/{id}                           | owner or admin | Cancel, the seats are free again (204)        |
| DELETE | /reservations/{id}/seats/{seatId}            | owner or admin | Remove one seat from a pending reservation    |

Through Traefik the paths start with `/api`, for example `/api/reservations`.
Traefik checks the token with the users service and sends `X-User-Id` and `X-User-Role` to this service.
Without them the service returns 401, for a reservation of someone else 403. Admins can see and change all reservations.
When calling the service directly on port 8084 you can set the two headers yourself.

`GET /reservations` returns `{ items, page, pageSize, total }`, pageSize is 1 to 100. Admins see all reservations and can use `?userId=<user uuid>`.

Example body for `POST /reservations`:

```json
{ "screeningId": 3, "seats": [{ "row": 5, "number": 12 }, { "row": 5, "number": 13 }] }
```

`PUT /reservations/{id}` takes `{ "seats": [...] }` and replaces all seats.
A paid or cancelled reservation cannot be changed (409), and the last seat cannot be removed (cancel the reservation instead).
All errors are JSON like `{ "error": "reservation not found" }`.

## Validation

- screeningId: at least 1
- seats: 1 to 10 seats, row and number 1 to 50, the same seat only once (the real hall size is checked by screenings)

A bad value returns 400, for example `{ "error": "seats: must have 1 to 10 seats" }`.

## Calls to other services

The seats are also booked in the screenings service with the caller's X-User-Id and X-User-Role: `POST {SCREENINGS_URL}/screenings/{id}/bookings` on create, `PUT .../bookings/{reservationId}` when seats change or one is removed, and `DELETE .../bookings/{reservationId}` on cancel. Screenings checks the hall size (400), the screening (404) and free seats (409), we pass its error on. If screenings is not running the answer is 503 and nothing is saved.

After a reservation is created, paid or cancelled the service calls `POST {NOTIFICATIONS_URL}/notifications` with `{ userId, type, message }`.
The type is `reservation_created`, `reservation_paid` or `reservation_cancelled`.
If notifications is not running, it only logs a warning and the request still works.

## Logs

Every log line goes to stdout and is also sent to RabbitMQ (exchange `cinemago-logs`, routing key `log`), the logs service saves them later.
The format and the `X-Correlation-Id` header are explained in "Logging" in [docs/CONVENTIONS.md](../../docs/CONVENTIONS.md#logging).
The code is in `src/logging/`: `logger.rs` writes the line, `rabbitmq.rs` sends it in the background and `middleware.rs` reads the correlation id and logs every request.
If RabbitMQ is down the requests still work, the logs are then only on stdout.

## Tests

```powershell
cargo test
```

Unit tests cover the seat rules, the user headers and the access rules in the service. Endpoint tests in `src/endpoint_tests.rs` call the router directly and do not need a database.
The tests marked `#[ignore]` need the dev database (start it with the dev menu first). They start a small fake screenings service by themselves:

```powershell
$env:TEST_DB_URL = "postgres://m3d_reservations:changeme@localhost:5435/m3d_reservations"
cargo test -- --ignored
```

## OpenAPI

The spec is served on `/openapi.json`. The same spec is saved in `openapi.json` in this folder.
After changing endpoints, update it with:

```powershell
Invoke-WebRequest http://localhost:8084/openapi.json -OutFile openapi.json
```
