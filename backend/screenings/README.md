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

## Code layout

- `src/server.js` start: wait for the database, create tables, listen, close cleanly on SIGTERM/SIGINT
- `src/app.js` Express setup, docs, 404 and error handler
- `src/routes/screenings.js` all endpoints and input checks
- `src/db.js` connection pool (max 5), table creation, transaction helper
- `src/clients/movies.js` call to the movies service
- `src/helpers.js` error class and id/paging checks
- `tests/api-test.js` tests for every endpoint, plain Node without a test framework
- `tests/mock-services.js` fake movies + notifications service, used by the tests and `docker-compose.matea-test.yml`

## Env variables

| Name       | What it is                                         |
|------------|----------------------------------------------------|
| PORT       | Port to listen on (default 8080, local dev 8083)   |
| DB_URL     | Postgres connection string for m3d_screenings      |
| MOVIES_URL | Base URL of the movies service, no trailing slash  |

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

Against a running service (like `docker-compose.matea-test.yml`): `$env:BASE_URL="http://localhost:8083"; npm test`

## CI

`.github/workflows/screenings.yml` runs on every PR and push to main that changes this folder:
it installs the packages, checks the syntax, starts the service with a PostgreSQL database,
checks `/health`, `/openapi.json` and `/openapi.yaml`, runs `npm test` and builds the Docker image.
