# Payments

Simulated payments for reservations, no real money is moved.
Written in Node.js 22 with Express 4 and PostgreSQL (`m3d_payments`, `pg` connection pool).

## Endpoints

| Method | Path                                  | What it does                                                         |
|--------|---------------------------------------|----------------------------------------------------------------------|
| GET    | /health                               | Health check, `{ "status": "ok" }`                                   |
| GET    | /payments                             | List, newest first, `?status=&userId=&page=1&pageSize=20`            |
| GET    | /payments/{id}                        | One payment (404 `payment not found`)                                |
| GET    | /payments/reservation/{reservationId} | All payments of a reservation                                        |
| POST   | /payments                             | Create a `pending` payment (201)                                     |
| POST   | /payments/{id}/refund                 | `paid` -> `refunded`, sends a notification                           |
| PUT    | /payments/{id}                        | Change amount and method, only while `pending`                       |
| PUT    | /payments/{id}/pay                    | Pay a `pending` or `failed` payment, sends a notification            |
| DELETE | /payments/{id}                        | Delete a `pending` or `failed` payment (204)                         |
| DELETE | /payments/reservation/{reservationId} | Delete the `pending` and `failed` payments of a reservation          |

Swagger UI is on `/docs`, the spec on `/openapi.json` and `/openapi.yaml` (source: `openapi.yaml` in this folder).
Through Traefik the paths start with `/api`, like `http://localhost:8080/api/payments`, and every route needs a token.

## Who can call what

Traefik checks the token with the users service and sends `X-User-Id` and `X-User-Role` to this service
(it replaces headers with those names sent by the client). Direct calls (dev, tests, other services) set both themselves.

- Every route except `/health` and the docs needs a logged in user, otherwise 401 `authentication required`
- A new payment belongs to the logged in user (`X-User-Id`). A `userId` in the body is ignored
- A user only sees and changes their own payments: 403 `not your payment` for someone else's,
  lists and `/payments/reservation/...` only show (and delete) their own, `?userId=` of someone else is 403
- An admin sees and changes all payments. Only an admin can refund (403 `admin required`)

Example bodies:

```json
POST /payments        { "reservationId": 12, "amount": 17, "method": "card" }
PUT  /payments/7      { "amount": 18.5, "method": "paypal" }
PUT  /payments/7/pay  { "cardNumber": "4111111111111111" }
```

- `amount` is above 0 with at most 2 decimals, `method` is `card` or `paypal`
- Card payments need a 16 digit `cardNumber`, PayPal needs no body. Only the last 4 digits are saved (`cardLast4`)
- A card ending in `0000` is declined: the payment becomes `failed` and the answer is 402 `{ "error": "payment declined", "payment": {...} }`. It can be paid again
- `pay` and `refund` answer the payment plus `notificationSent` (true or false), `pay` also has `reservationPaid`
- A reservation can be paid only once (409 `reservation already paid`)

Errors are JSON like `{ "error": "payment not found" }`:

| Status | When                                                                                          |
|--------|-----------------------------------------------------------------------------------------------|
| 400    | bad id, query or body value, invalid JSON, bad card number                                     |
| 401    | `authentication required` (X-User-Id or X-User-Role missing or invalid)                        |
| 402    | `payment declined`                                                                             |
| 403    | `not your payment`, `you can only list your own payments`, `admin required` (refund)           |
| 404    | `payment not found`, unknown path (`not found`)                                                |
| 409    | `reservation already paid`, `only pending payments can be changed`, `only pending or failed payments can be paid`, `only paid payments can be refunded`, `only pending or failed payments can be deleted` |

## Table

`payments`: id, reservation_id, user_id (UUID), amount, method, status (`pending`, `paid`, `failed`, `refunded`),
card_last4, created_at, paid_at. Indexes on reservation_id and user_id, and a unique index on reservation_id
for `paid` rows only, so even two pay requests at the same moment cannot pay one reservation twice.
Status changes are checked inside the `UPDATE ... WHERE status = ...`, so they are safe at the same time too.

## Calls to other services

Before `POST /payments` creates a payment it calls `GET {RESERVATIONS_URL}/reservations/{reservationId}` with the caller's
X-User-Id and X-User-Role (3 second timeout): 404 there = 400 `reservation not found`, 403 = 403 `not your reservation`,
no answer or another error = 503 `reservations service unavailable`.

After a successful pay or refund: `POST {NOTIFICATIONS_URL}/notifications` with `{ userId, title, message }`
and a 3 second timeout. If it fails, the payment still works: a warning is logged and `notificationSent` is false.

After a successful pay it also calls `POST {RESERVATIONS_URL}/reservations/{reservationId}/pay` with the caller's X-User-Id and X-User-Role. If that fails the payment stays paid, a warning is logged and `reservationPaid` is false.

## Logging

Like the "Logging" section in [docs/CONVENTIONS.md](../../docs/CONVENTIONS.md). Every log is one line on stdout:

```
<timestamp> <LEVEL> <url> Correlation: <id> [payments-service] - <message>
2026-12-15 20:48:30,412 INFO http://localhost:8080/api/payments/7/pay Correlation: test-123 [payments-service] - payment 7 paid with card (card ending in 4242)
```

- Time in UTC with milliseconds after a comma, level `INFO`, `WARN` or `ERROR`. The url is the full url of the request,
  with `/api` put back from Traefik's `X-Forwarded-Prefix`. Logs outside of a request (like startup) use `-` for the url and the id.
- **Correlation id**: read from the `X-Correlation-Id` request header, or a new UUID when it is missing
  (or not made of letters, digits and `. _ : -`, at most 100 characters). It is sent back in the
  `X-Correlation-Id` response header, is in every log line of the request and is sent on every call to reservations and notifications.
- **RabbitMQ**: the same log goes as JSON `{ timestamp, level, url, correlationId, service, message }` to the exchange
  `cinemago-logs` (direct, durable) with routing key `log`, persistent. On connect the service also asserts the queue
  `cinemago-logs-queue` and its binding, the logs service reads it (`POST /api/logs`).
- Every request is logged at the start (`GET /x called`) and at the end (`GET /x 200 in 4 ms`, 4xx `WARN`, 5xx `ERROR`).
  `/health`, `/docs` and `/openapi.*` are not logged. Every call to another service is logged before and after
  (`... answered 200 in 3 ms`, `WARN` for 4xx, `ERROR` for 5xx or no answer).
- Business events: payment created, changed, deleted, paid, declined (`WARN`) and refunded, reservation marked as paid or not, notification sent or not sent (`WARN`), payments refused because of the reservation (`WARN`).
- Never logged: passwords, tokens, the `Authorization` header, whole request bodies, card numbers (only the last 4 digits).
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
- Body: `{ "imeStoritve": "payments-service", "status": "UP", "odzivniCasMs": 3 }`. `odzivniCasMs` is how long `SELECT 1`
  on the payments database took. If the database does not answer, `status` is `DOWN`.
- A monitor that cannot be reached (or answers an error) only gives a `WARN` like
  `could not send heartbeat to https://x.onrender.com/heartbeat: timeout`, the service keeps working.
  The timeout is 60 seconds, because a free Render service can be asleep at first.
- On start it logs `sending heartbeats to N heartbeat service(s)`. On SIGTERM/SIGINT the timer stops before the database pool closes.
- The urls are the base urls without `/heartbeat` and without a slash at the end. In Docker they come from the root `.env`,
  for a local run from `backend/payments/.env`. A monitor running on your machine is `http://host.docker.internal:<port>` from Docker.

## Code layout

- `src/server.js` start: wait for the database, create tables, listen, close cleanly on SIGTERM/SIGINT
- `src/app.js` Express setup, correlation middleware, docs, 404 and error handler
- `src/routes/payments.js` all endpoints and input checks (`/reservation/...` routes come before `/:id`)
- `src/db.js` connection pool (max 5) and table creation
- `src/clients/notifications.js` call to the notifications service
- `src/clients/reservations.js` calls to the reservations service (check a reservation, mark it as paid)
- `src/logger.js`, `src/rabbit.js`, `src/correlation.js`, `src/clients/call-service.js` logging, see "Logging"
- `src/helpers.js` error class and id/paging checks
- `src/heartbeat.js` heartbeats to the monitors in the cloud, see "Heartbeat"
- `tests/api-test.js` tests for every endpoint, `tests/mock-services.js` a fake notifications and reservations service for them
  (`GET /calls` shows every call it got with its X-Correlation-Id, `POST /heartbeat` is a fake heartbeat service),
  `tests/log-checks.js` helpers for the logging tests

## Env variables

| Name              | What it is                                              |
|-------------------|---------------------------------------------------------|
| PORT              | Port to listen on (default 8080, local dev 8085)        |
| DB_URL            | Postgres connection string for m3d_payments             |
| NOTIFICATIONS_URL | Base URL of the notifications service, no trailing slash |
| RESERVATIONS_URL  | Base URL of the reservations service (default http://reservations:8080) |
| RABBITMQ_URL      | RabbitMQ for the logs, like `amqp://cinemago:changeme@localhost:5672`. Not set = logs only on stdout |
| HEARTBEAT_URL_DENIS, _MATEA, _MILA, _MARIJA | Base URLs of the heartbeat services, like `https://x.onrender.com`. Empty = no heartbeats to that one |

## Run

With everything else, from the repo root: `.\dev.ps1` (or `./dev.sh`) and choose `1`.

Locally (database from the dev menu, option `2`):

```powershell
cd backend/payments
Copy-Item .env.example .env
npm install
npm run dev        # node --env-file=.env src/server.js
```

Alone, without the notifications and reservations services (the mock `tests/mock-services.js`
answers for both, see the notifications on http://localhost:8098/notifications), from the repo root:

```powershell
docker compose -f docker-compose.matea-test.yml up --build -d --wait
# try it on http://localhost:8085/docs
docker compose -f docker-compose.matea-test.yml down -v
```

## Tests

`npm test` starts a fake notifications and reservations service (`tests/mock-services.js`) and the service itself
on port 18085, then calls every endpoint (200, 201, 204, 400, 402, 403, 404, 409, 503), including a declined card,
an unknown reservation, a failing notifications service and stopped ones. It needs a database:
`TEST_DB_URL` (or `DB_URL`), default is the dev database on `localhost:5436` (dev menu, option `2`).

```powershell
cd backend/payments
npm test
```

The logging tests check that a request without `X-Correlation-Id` gets a new id back, that `test-123` comes back
the same, that the id reaches the (fake) reservations and notifications services, the log line format on stdout
and that no full card number is ever logged. With `TEST_RABBITMQ_URL` they also bind a temporary queue to
`cinemago-logs` (routing key `log`) and check the JSON logs that arrive. Without it (like in CI) that test is skipped.

```powershell
docker compose -f docker-compose.matea-test.yml up -d --wait rabbitmq payments-db   # from the repo root
$env:TEST_DB_URL="postgres://m3d_payments:testpassword@localhost:5436/m3d_payments"
$env:TEST_RABBITMQ_URL="amqp://cinemago:testpassword@localhost:5672"
npm test
```

Against the running container only the logging tests run:
`$env:BASE_URL="http://localhost:8085"; $env:MOCK_URL="http://localhost:8098"; npm test`

## CI

`.github/workflows/payments.yml` runs on every PR and push to main that changes this folder:
it installs the packages, checks the syntax, starts the service with a PostgreSQL database,
checks `/health`, `/openapi.json` and `/openapi.yaml`, runs `npm test` and builds the Docker image.
