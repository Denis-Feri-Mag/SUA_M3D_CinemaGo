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

After a successful pay or refund: `POST {NOTIFICATIONS_URL}/notifications` with `{ userId, title, message }`
and a 3 second timeout. If it fails, the payment still works: a warning is logged and `notificationSent` is false.

After a successful pay it also calls `POST {RESERVATIONS_URL}/reservations/{reservationId}/pay` with the caller's X-User-Id and X-User-Role. If that fails the payment stays paid, a warning is logged and `reservationPaid` is false.

## Code layout

- `src/server.js` start: wait for the database, create tables, listen, close cleanly on SIGTERM/SIGINT
- `src/app.js` Express setup, docs, 404 and error handler
- `src/routes/payments.js` all endpoints and input checks (`/reservation/...` routes come before `/:id`)
- `src/db.js` connection pool (max 5) and table creation
- `src/clients/notifications.js` call to the notifications service
- `src/clients/reservations.js` call to the reservations service
- `src/helpers.js` error class and id/paging checks
- `tests/api-test.js` tests for every endpoint, `tests/mock-services.js` a fake notifications service for them

## Env variables

| Name              | What it is                                              |
|-------------------|---------------------------------------------------------|
| PORT              | Port to listen on (default 8080, local dev 8085)        |
| DB_URL            | Postgres connection string for m3d_payments             |
| NOTIFICATIONS_URL | Base URL of the notifications service, no trailing slash |
| RESERVATIONS_URL  | Base URL of the reservations service (default http://reservations:8080) |

## Run

With everything else, from the repo root: `.\dev.ps1` (or `./dev.sh`) and choose `1`.

Locally (database from the dev menu, option `2`):

```powershell
cd backend/payments
Copy-Item .env.example .env
npm install
npm run dev        # node --env-file=.env src/server.js
```

Alone, without the notifications service (a mock from `backend/screenings/tests/mock-services.js`
saves them, see them on http://localhost:8099/notifications), from the repo root:

```powershell
docker compose -f docker-compose.matea-test.yml up --build -d --wait
# try it on http://localhost:8085/docs
docker compose -f docker-compose.matea-test.yml down -v
```

## Tests

`npm test` starts a fake notifications service (`tests/mock-services.js`) and the service itself
on port 18085, then calls every endpoint (200, 201, 204, 400, 402, 404, 409), including a declined card,
a failing notifications service and a stopped one. It needs a database:
`TEST_DB_URL` (or `DB_URL`), default is the dev database on `localhost:5436` (dev menu, option `2`).

```powershell
cd backend/payments
npm test
```

## CI

`.github/workflows/payments.yml` runs on every PR and push to main that changes this folder:
it installs the packages, checks the syntax, starts the service with a PostgreSQL database,
checks `/health`, `/openapi.json` and `/openapi.yaml`, runs `npm test` and builds the Docker image.
