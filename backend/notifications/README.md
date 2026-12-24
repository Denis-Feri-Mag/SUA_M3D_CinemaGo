# Notifications

Sends booking confirmations and other notices to users. Written in JavaScript with Node.js 22, Express and PostgreSQL (`m3d_notifications`).
Packages: `express`, `pg`, `js-yaml`, `swagger-ui-express`, `amqplib`.

## Run with docker

From the repo root (Windows CMD):

```cmd
copy .env.example .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build notifications notifications-db
```

The service is on http://localhost:8087 and Swagger is on http://localhost:8087/docs.
Through Traefik it is on http://localhost:8080/api/notifications/docs/.

## Run locally

Start only the database with compose, then (Windows CMD):

```cmd
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d notifications-db
cd backend\notifications
copy .env.example .env
npm install
npm start
```

The `.env` file is read by Node itself (`process.loadEnvFile`), no extra package. The table is created on startup.
`USERS_URL` must point to a users service (http://localhost:8081), or to the fake one, see Tests.

## Code layout

- `src/server.js` starts the service: waits for the database, creates the table, listens on `PORT`
- `src/app.js` Express setup: JSON body, `/health`, `/docs`, `/openapi.json`, 404 and error answers
- `src/routes/notifications.js` the endpoints and their input checks
- `src/db.js` the connection pool (max 5), `CREATE TABLE IF NOT EXISTS` and the index
- `src/clients/users.js` the call to the users service
- `src/logger.js` logging: stdout line, RabbitMQ publisher, correlation id middleware
- `src/helpers.js` `ApiError`, id and uuid checks, pagination, text checks
- `openapi.yaml` the API description. It is served as JSON on `/openapi.json` and shown in Swagger UI
- `tests/api-test.js` tests for every endpoint, `tests/mock-services.js` a fake users service

## Env variables

| Name      | What it is                                                    |
|-----------|---------------------------------------------------------------|
| PORT      | Port the service listens on (default 8080)                    |
| DB_URL    | Postgres connection string for m3d_notifications (required)   |
| USERS_URL | Base URL of the users service, no trailing slash              |
| RABBITMQ_URL | RabbitMQ for the logs, like `amqp://cinemago:changeme@localhost:5672`. Empty = logs only go to stdout |
| TEST_DB_URL | Only for `npm test`, database to test with (default the dev database on localhost:5438) |

## Table

`notifications`: id, user_id (UUID from the users service, no foreign key), title (max 100), message (max 1000), type (default `info`), is_read, created_at.
There is an index on `user_id`, because we always search by user.

## Endpoints

| Method | Path                                                    | What it does                                              |
|--------|---------------------------------------------------------|-----------------------------------------------------------|
| GET    | /health                                                 | Health check                                              |
| GET    | /notifications/{id}                                     | One notification                                          |
| GET    | /notifications/user/{userId}?unreadOnly=true&page=1&pageSize=20 | Notifications of a user, newest first               |
| POST   | /notifications                                          | Create one for a user (201). Checks the user exists       |
| POST   | /notifications/broadcast                                | Same notification for 1 to 100 users (201)                |
| PUT    | /notifications/{id}                                     | Change title and message (both required)                  |
| PUT    | /notifications/{id}/read                                | Mark as read                                              |
| DELETE | /notifications/{id}                                     | Delete one (204)                                          |
| DELETE | /notifications/user/{userId}                            | Delete all of a user, answers `{ "deleted": 3 }`          |

Through Traefik the paths start with `/api`, for example `/api/notifications/user/{userId}`.
All routes need a token, except `/api/notifications/health`, `/docs` and `/openapi.json`.

### Who may do what

The service reads `X-User-Id` and `X-User-Role` (set by the gateway after the token check) and does not trust anything else.

- A `user` can only read, mark, change and delete their own notifications, and create one for themselves. An `admin` can do all of it for every user.
- Missing or invalid headers: 401 `missing user headers` / `invalid user headers`. Someone else's notification or user id: 403 `forbidden`.
- `POST /notifications/broadcast` is admin only (403 for a `user`).
- `POST /notifications` and `/broadcast` without any `X-User-*` headers are treated as calls from another service (users sends the welcome message, payments the payment notice, directly inside Docker, no headers). Every other route answers 401 without the headers. The gateway always sets the headers for a person, and the service is not published outside the internal network.

`POST /notifications` body: `userId` (required), `message` (required, 1 to 1000), `title` (optional, 1 to 100), `type` (optional, lowercase letters and `_`, default `info`).
If `title` is missing the type is used (`welcome` becomes `Welcome`), because the users service sends a welcome message without a title:

```json
{ "userId": "3f6c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e", "type": "welcome", "message": "Welcome to CinemaGo, Mila!" }
```

Errors are `{ "error": "..." }`: 400 bad input, 401/403 see above, 404 not found (or `user does not exist`), 503 `users service unavailable`.

## How it calls the users service

`POST /notifications` and `POST /notifications/broadcast` call `GET {USERS_URL}/users/{id}` (`src/clients/users.js`) before they save anything.

- users answers 200: the notification is saved
- users answers 404: we answer 404 `user does not exist`, nothing is saved
- users is down, slower than 3 seconds or answers 5xx: we answer 503 `users service unavailable`

The call has a 3 second timeout, so a slow users service cannot make our requests hang.
In the other direction, the users service calls `POST /notifications` after a register (welcome message). If this service is down, register still works.

## Logging

Every log line goes to stdout and to RabbitMQ (exchange `cinemago-logs`, routing key `log`). The format is in [docs/CONVENTIONS.md](../../docs/CONVENTIONS.md#logging). The code is in `src/logger.js`.

```
<timestamp> <LEVEL> <url> Correlation: <id> [notifications-service] - <message>
2026-12-15 10:30:00,123 INFO http://localhost:8080/api/notifications/... Correlation: 4f1c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e [notifications-service] - GET /... 200 in 12 ms
```

- Levels: 5xx `ERROR`, 4xx `WARN`, the rest `INFO`. `/health` is not logged
- Logged: every request (method, path, status, ms), every call to the users service and its answer, rejected requests (validation errors, as `WARN`), unexpected errors (`ERROR`), startup and the database and RabbitMQ connection. Never passwords, tokens or request bodies
- The same line is sent to RabbitMQ as JSON: `timestamp`, `level`, `url`, `correlationId`, `service`, `message`
- **Correlation id:** the header `X-Correlation-Id` is read from the request (Traefik adds it on protected routes), or a new UUID is made. It is in every log line of the request, in the response header and in the call to the users service, so both services log the same id. Search for it with `docker compose logs notifications users | grep <id>`
- **If RabbitMQ is down** the service keeps working: lines are printed on stdout and the last 500 are kept in memory. The service connects again every 5 seconds and sends them
- **See the logs in RabbitMQ:** open http://localhost:15672 (login from `.env`), Queues, `cinemago-logs-queue`, Get messages. The logs service saves them with `POST /api/logs` (admin) and you read them with `GET /api/logs/{dateFrom}/{dateTo}`

## Heartbeats

On start and then every 30 seconds the service sends `POST <url>/heartbeat` to every `HEARTBEAT_URL_DENIS`, `HEARTBEAT_URL_MATEA`, `HEARTBEAT_URL_MILA` and `HEARTBEAT_URL_MARIJA` that is set (`src/heartbeat.js`):

```json
{ "imeStoritve": "notifications-service", "status": "UP", "odzivniCasMs": 3 }
```

`odzivniCasMs` is the time of a `SELECT 1` on our database, `status` is `DOWN` when the database does not answer. A monitor that is down or slow only gives a `WARN`, requests are not affected. The URLs are base URLs without `/heartbeat`. No URL set = nothing is sent.

## Tests

`npm test` starts a fake users service (`tests/mock-services.js`) and the service itself, then calls every endpoint (200, 201, 204, 400, 404, 503). It needs a database:

```cmd
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d notifications-db
cd backend\notifications
npm install
npm test
```

Against the Docker stack (the containers reach the fake service on the host, like the dev menu does):

```cmd
set USERS_URL=http://host.docker.internal:9101
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build -d
cd backend\notifications
set BASE_URL=http://localhost:8087
node tests\api-test.js
set BASE_URL=http://localhost:8080/api
set GATEWAY=true
node tests\api-test.js
```

`USERS_URL` is also what Traefik uses to check tokens, the fake service answers that too. After the test run `set USERS_URL=` and start again to use the real users service.
