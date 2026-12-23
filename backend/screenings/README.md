# Screenings

Showtimes of movies (which movie, which hall, when, what price) and the seats of each screening.
Written in Node.js 22 with Express 4 and PostgreSQL (`m3d_screenings`, `pg` connection pool).

## Endpoints

| Method | Path                                         | What it does                                                    |
|--------|----------------------------------------------|-----------------------------------------------------------------|
| GET    | /health                                      | Health check, `{ "status": "ok" }`                              |
| GET    | /screenings                                  | List ordered by start time, `?movieId=&page=1&pageSize=20`      |
| GET    | /screenings/{id}                             | One screening (404 `screening not found`)                       |
| GET    | /screenings/{id}/seats                       | Every seat of the hall and if it is free                        |
| GET    | /screenings/{id}/bookings/{reservationId}    | Seats of one reservation (404 `booking not found`)              |
| POST   | /screenings                                  | Create, the movie must exist in the movies service (201)        |
| POST   | /screenings/{id}/bookings                    | Book seats for a reservation, all or nothing (201)              |
| PUT    | /screenings/{id}                             | Change movie, hall, start time and price                        |
| PUT    | /screenings/{id}/bookings/{reservationId}    | Replace the seats of a reservation                              |
| DELETE | /screenings/{id}                             | Delete, only without bookings (204, else 409)                   |
| DELETE | /screenings/{id}/bookings/{reservationId}    | Free the seats of a reservation (204)                           |

Swagger UI is on `/docs`, the spec on `/openapi.json` and `/openapi.yaml` (source: `openapi.yaml` in this folder).
Through Traefik the paths start with `/api`, like `http://localhost:8080/api/screenings`. GET is public, the rest needs a token.

## Who can call what

Traefik checks the token with the users service and sends `X-User-Id` and `X-User-Role` to this service
(it replaces headers with those names sent by the client). Direct calls (dev, tests, other services) set both themselves.

- `GET` needs no user
- `POST`, `PUT` and `DELETE /screenings/...` (the screening itself) need an admin: 401 `authentication required`
  without a valid user, 403 `admin required` for a normal user
- Booking, changing and freeing seats (`/screenings/{id}/bookings/...`) needs a logged in user (401 otherwise).
  The reservations service passes the caller's headers on

Example bodies:

```json
POST /screenings               { "movieId": 1, "hall": "Hall 1", "startsAt": "2026-12-20T18:30:00Z", "price": 8.5, "seatRows": 5, "seatsPerRow": 8 }
POST /screenings/7/bookings    { "reservationId": 12, "seats": [{ "row": 1, "number": 1 }, { "row": 1, "number": 2 }] }
PUT  /screenings/7/bookings/12 { "seats": [{ "row": 2, "number": 1 }, { "row": 2, "number": 2 }] }
```

`seatRows` (1 to 26, default 5) and `seatsPerRow` (1 to 50, default 8) are only set on create.
A seat is `{ "row": 1, "number": 2 }`, the same format as the reservations service. Rows go from 1 to `seatRows`,
numbers from 1 to `seatsPerRow` (row 1 seat 1 ... row 5 seat 8 for the default hall). 1 to 10 seats per request.
`GET /screenings/{id}/seats` answers `{ "row": 1, "number": 1, "free": true }` for every seat,
and `takenSeats` in a 409 is a list of `{ row, number }`.

Errors are JSON like `{ "error": "seat already taken" }`:

| Status | When                                                                              |
|--------|-----------------------------------------------------------------------------------|
| 400    | bad id, query or body value, invalid JSON, seat that does not exist               |
| 401    | `authentication required` (X-User-Id or X-User-Role missing or invalid)          |
| 403    | `admin required`                                                                  |
| 404    | `screening not found`, `booking not found`, `movie not found`, unknown path (`not found`) |
| 409    | `seat already taken` (+ `takenSeats`), `reservation already has seats in this screening`, `screening has bookings` |
| 503    | `movies service unavailable`                                                      |

## Tables

- `screenings`: id, movie_id, hall, starts_at, price, seat_rows, seats_per_row, created_at. Index on movie_id.
- `bookings`: id, screening_id (deleted with the screening), reservation_id, seat_row, seat_number.
  `UNIQUE (screening_id, seat_row, seat_number)` so a seat can be booked only once. Index on (screening_id, reservation_id).

Tables are only created when they are missing. A database from before the `{ row, number }` seats still has the old
`seat` column, run `.\dev.ps1 reset` (or `./dev.sh reset`) once.

Booking and changing seats run in a transaction that locks the screening row (`SELECT ... FOR UPDATE`),
so two requests at the same time cannot take the same seat, and a failed change keeps the old seats.

## Calls to other services

`POST /screenings` and `PUT /screenings/{id}` (only when movieId changes) call `GET {MOVIES_URL}/movies/{id}`
with a 3 second timeout: 200 = ok, 404 = 404 `movie not found`, no answer = 503 `movies service unavailable`.

The reservations service calls `GET /screenings/{id}` to check that a screening exists.

## Logging

Like the "Logging" section in [docs/CONVENTIONS.md](../../docs/CONVENTIONS.md). Every log is one line on stdout:

```
<timestamp> <LEVEL> <url> Correlation: <id> [screenings-service] - <message>
2026-12-15 20:47:24,671 INFO http://localhost:8080/api/screenings Correlation: test-123 [screenings-service] - GET http://movies:8080/movies/4 answered 200 in 2 ms
```

- Time in UTC with milliseconds after a comma, level `INFO`, `WARN` or `ERROR`. The url is the full url of the request,
  with `/api` put back from Traefik's `X-Forwarded-Prefix`. Logs outside of a request (like startup) use `-` for the url and the id.
- **Correlation id**: read from the `X-Correlation-Id` request header, or a new UUID when it is missing
  (or not made of letters, digits and `. _ : -`, at most 100 characters). It is sent back in the
  `X-Correlation-Id` response header, is in every log line of the request and is sent on every call to movies.
- **RabbitMQ**: the same log goes as JSON `{ timestamp, level, url, correlationId, service, message }` to the exchange
  `cinemago-logs` (direct, durable) with routing key `log`, persistent. On connect the service also asserts the queue
  `cinemago-logs-queue` and its binding, the logs service reads it (`POST /api/logs`).
- Every request is logged at the start (`GET /x called`) and at the end (`GET /x 200 in 4 ms`, 4xx `WARN`, 5xx `ERROR`).
  `/health`, `/docs` and `/openapi.*` are not logged. Every call to another service is logged before and after
  (`... answered 200 in 3 ms`, `WARN` for 4xx, `ERROR` for 5xx or no answer).
- Business events: screening created, changed and deleted (or not deleted because it has bookings), seats booked, changed and freed, `seat already taken` conflicts (`WARN`) and `movie N not found` (`WARN`).
- Never logged: passwords, tokens, the `Authorization` header, whole request bodies.
  A 500 is logged as `ERROR` with the error message only, the client gets `{ "error": "internal error" }`.
- If RabbitMQ is down the service still works: logs only go to stdout and it connects again every 5 seconds.
  On SIGTERM/SIGINT it closes the RabbitMQ channel and connection together with the database pool.

Code: `src/logger.js` (log line + JSON), `src/rabbit.js` (connection, reconnect), `src/correlation.js` (middleware),
`src/clients/call-service.js` (calls to other services with the id and their logs).

## Heartbeat

For the heartbeat / status monitors in the cloud (Naloga 5), the same way as users, reservations and logs (`src/heartbeat.js`):

- On start and then every 30 seconds the service sends `POST <url>/heartbeat` to every `HEARTBEAT_URL_*` that is set
  (`HEARTBEAT_URL_DENIS`, `HEARTBEAT_URL_MATEA`, `HEARTBEAT_URL_MILA`, `HEARTBEAT_URL_MARIJA`). Empty ones are skipped,
  with none set it sends nothing.
- Body: `{ "imeStoritve": "screenings-service", "status": "UP", "odzivniCasMs": 3 }`. `odzivniCasMs` is how long `SELECT 1`
  on the screenings database took. If the database does not answer, `status` is `DOWN`.
- A monitor that cannot be reached (or answers an error) only gives a `WARN` like
  `could not send heartbeat to https://x.onrender.com/heartbeat: timeout`, the service keeps working.
  The timeout is 60 seconds, because a free Render service can be asleep at first.
- On start it logs `sending heartbeats to N heartbeat service(s)`. On SIGTERM/SIGINT the timer stops before the database pool closes.
- The urls are the base urls without `/heartbeat` and without a slash at the end. In Docker they come from the root `.env`,
  for a local run from `backend/screenings/.env`. A monitor running on your machine is `http://host.docker.internal:<port>` from Docker.

## Code layout

- `src/server.js` start: wait for the database, create tables, listen, close cleanly on SIGTERM/SIGINT
- `src/app.js` Express setup, correlation middleware, docs, 404 and error handler
- `src/routes/screenings.js` all endpoints and input checks
- `src/db.js` connection pool (max 5), table creation, transaction helper
- `src/clients/movies.js` call to the movies service
- `src/logger.js`, `src/rabbit.js`, `src/correlation.js`, `src/clients/call-service.js` logging, see "Logging"
- `src/helpers.js` error class and id/paging checks
- `src/heartbeat.js` heartbeats to the monitors in the cloud, see "Heartbeat"
- `tests/api-test.js` tests for every endpoint, plain Node without a test framework
- `tests/mock-services.js` fake movies + notifications service, used by the tests and `docker-compose.matea-test.yml`.
  `GET /calls` shows every call it got with its X-Correlation-Id, `POST /heartbeat` is a fake heartbeat service
- `tests/log-checks.js` helpers for the logging tests (log line format, temporary RabbitMQ queue)

## Env variables

| Name       | What it is                                         |
|------------|----------------------------------------------------|
| PORT       | Port to listen on (default 8080, local dev 8083)   |
| DB_URL     | Postgres connection string for m3d_screenings      |
| MOVIES_URL | Base URL of the movies service, no trailing slash  |
| RABBITMQ_URL | RabbitMQ for the logs, like `amqp://cinemago:changeme@localhost:5672`. Not set = logs only on stdout |
| HEARTBEAT_URL_DENIS, _MATEA, _MILA, _MARIJA | Base URLs of the heartbeat services, like `https://x.onrender.com`. Empty = no heartbeats to that one |

## Run

With everything else, from the repo root: `.\dev.ps1` (or `./dev.sh`) and choose `1`.

Locally (database from the dev menu, option `2`):

```powershell
cd backend/screenings
Copy-Item .env.example .env
npm install
npm run dev        # node --env-file=.env src/server.js
```

Alone, without the movies service (a mock answers movies 1 to 5), from the repo root:

```powershell
docker compose -f docker-compose.matea-test.yml up --build -d --wait
# try it on http://localhost:8083/docs
docker compose -f docker-compose.matea-test.yml down -v
```

## Tests

`npm test` starts a fake movies service (`tests/mock-services.js`, movies 1 to 5 exist, 6 answers 500)
and the service itself on port 18083, then calls every endpoint (200, 201, 204, 400, 404, 409, 503),
including two bookings for the same seat at the same time. It needs a database:
`TEST_DB_URL` (or `DB_URL`), default is the dev database on `localhost:5434` (dev menu, option `2`).

```powershell
cd backend/screenings
npm test
```

Against a running service (like `docker-compose.matea-test.yml`): `$env:BASE_URL="http://localhost:8083"; $env:MOCK_URL="http://localhost:8099"; npm test`

The logging tests check that a request without `X-Correlation-Id` gets a new id back, that `test-123` comes back
the same, that the id reaches the (fake) movies service and the log line format on stdout. With
`TEST_RABBITMQ_URL` they also bind a temporary queue to `cinemago-logs` (routing key `log`) and check the
JSON logs that arrive, with the right correlation id. Without it (like in CI) that test is skipped.

```powershell
docker compose -f docker-compose.matea-test.yml up -d --wait rabbitmq screenings-db   # from the repo root
$env:TEST_DB_URL="postgres://m3d_screenings:testpassword@localhost:5434/m3d_screenings"
$env:TEST_RABBITMQ_URL="amqp://cinemago:testpassword@localhost:5672"
npm test
```

## CI

`.github/workflows/screenings.yml` runs on every PR and push to main that changes this folder:
it installs the packages, checks the syntax, starts the service with a PostgreSQL database,
checks `/health`, `/openapi.json` and `/openapi.yaml`, runs `npm test` and builds the Docker image.
