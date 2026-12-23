# Heartbeat service (Matea)

Heartbeat / status monitor for the CinemaGo services (Naloga 5). The services send a heartbeat on start and every 30 seconds, this service saves them in PostgreSQL and shows which services are up.
Written in Node.js 22 with Express 4 and `pg`, the same way as screenings and payments. It runs in the cloud on Render with a Neon database.

The API is exactly the same as the one of Denis's heartbeat service (`remote-heartbeat/denis`): same paths, body fields, answers and status codes. So every service sends the same heartbeat to every monitor, and the status page works with each of them.

## Endpoints

| Method | Path | What it does |
|--------|------|--------------|
| POST   | /heartbeat | Save a heartbeat from a service (201) |
| GET    | /status | Current status of all services |
| GET    | /status/{serviceName} | Details and time of the last heartbeat of one service (404 `service not found`) |
| GET    | /status/{serviceName}/history?limit=100 | Received heartbeats of one service, newest first, `limit` 1 to 1000 (default 100) |
| GET    | / | Status page (a copy of Denis's page, `static/index.html`) |
| GET    | /health | Health check, `{ "status": "ok" }` |

Swagger UI is on `/docs`, the spec on `/openapi.json` and `/openapi.yaml` (source: `openapi.yaml` in this folder).

The body of `POST /heartbeat` uses the names from the assignment:

```json
{
  "imeStoritve": "screenings-service",
  "status": "UP",
  "odzivniCasMs": 42
}
```

`odzivniCasMs` can be left out. `status` must be `UP` or `DOWN` (it is trimmed and saved in upper case), otherwise the answer is 400.

A service is UP when its last heartbeat is not older than `HEARTBEAT_TIMEOUT_SECONDS` (default 60) and said UP. If the last heartbeat is older, or it said DOWN, the service is DOWN. A service only shows up after its first heartbeat.

Example answer of `GET /status`:

```json
[
  {
    "serviceName": "screenings-service",
    "status": "UP",
    "reportedStatus": "UP",
    "lastHeartbeat": "2026-12-23T10:15:30.123Z",
    "secondsSinceLastHeartbeat": 12,
    "responseTimeMs": 3,
    "heartbeatCount": 120
  }
]
```

Errors are JSON like `{ "error": "service not found" }`:

| Status | When |
|--------|------|
| 400 | `imeStoritve is required`, `status must be UP or DOWN`, `odzivniCasMs cannot be negative`, `invalid request body` (bad JSON, missing field, wrong type, over 16 kB), `limit must be between 1 and 1000`, `invalid query value` |
| 404 | `service not found`, unknown path (`not found`) |
| 405 | `method not allowed` (like `GET /heartbeat`) |
| 500 | `database error` |

## Table

`heartbeats`: id, service_name, status, response_time_ms, received_at (set by the database). Index on (service_name, received_at).
The table is created on start if it is missing, the same as in Denis's service.

## Who sends heartbeats

Every CinemaGo service that has the heartbeat code (users, reservations, logs, screenings, payments) sends `POST <url>/heartbeat` to every `HEARTBEAT_URL_*` that is set in the root `.env` (`HEARTBEAT_URL_DENIS`, `HEARTBEAT_URL_MATEA`, `HEARTBEAT_URL_MILA`, `HEARTBEAT_URL_MARIJA`). They send on start and then every 30 seconds. Before sending they run `SELECT 1` on their database and send the time it took as `odzivniCasMs`, and `DOWN` if the database does not answer. If a heartbeat service cannot be reached they only log a warning.

The urls are the base urls, without `/heartbeat` and without a slash at the end, for example `https://cinemago-heartbeat-matea.onrender.com`.

## Env variables

| Name | What it is |
|------|------------|
| PORT | Port the service listens on (default 8080, Render sets it) |
| DATABASE_URL | Postgres connection string (required). Neon needs `?sslmode=require` at the end, then the service connects with SSL and checks the certificate |
| HEARTBEAT_TIMEOUT_SECONDS | After this many seconds without a heartbeat a service is DOWN (default 60) |

Never put the real Neon connection string in a file that goes to git. It only goes into `.env` (ignored by git) or the Render dashboard.

## Logging

One line per request on stdout, in the format of docs/CONVENTIONS.md:

```
2026-12-23 12:58:02,611 INFO http://localhost:8091/heartbeat Correlation: 4f1c2b1e-... [heartbeat-service] - POST /heartbeat 201 in 4 ms
```

4xx is `WARN`, 5xx is `ERROR`. `/health`, `/`, `/docs` and `/openapi.*` are not logged. `X-Correlation-Id` is read from the request (or a new UUID) and sent back in the answer.
This service runs in the cloud, so it does not send its logs to our local RabbitMQ (like Denis's). Render shows them under "Logs".

## Run locally

With docker, from this folder:

```powershell
docker compose up --build
```

The status page is then on http://localhost:8091 and Swagger on http://localhost:8091/docs (ports 8091 and 5441, so it can run next to Denis's on 8090 and 5440). To see a service become DOWN quickly: `$env:HEARTBEAT_TIMEOUT_SECONDS=10; docker compose up --build`.

Or with node, start only the database and run the service:

```powershell
docker compose up -d heartbeat-db
Copy-Item .env.example .env
npm install
npm run dev        # node --env-file=.env src/server.js
```

Try it:

```powershell
Invoke-RestMethod -Method Post http://localhost:8091/heartbeat -ContentType "application/json" -Body '{"imeStoritve":"screenings-service","status":"UP","odzivniCasMs":42}'
Invoke-RestMethod http://localhost:8091/status
Invoke-RestMethod http://localhost:8091/status/screenings-service
Invoke-RestMethod http://localhost:8091/status/screenings-service/history
```

To let the whole CinemaGo stack send to this local monitor, put `HEARTBEAT_URL_MATEA=http://host.docker.internal:8091` in the root `.env` and restart the stack.

## Deploy to Render with Neon

1. On https://neon.tech create a project (region Europe, like Frankfurt). On the project dashboard click **Connect**, choose the branch `main` and the database `neondb`, and copy the connection string. It looks like `postgresql://<user>:<password>@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`. Keep it secret, it has the password in it.
2. On https://render.com click **New** > **Web Service** and connect the GitHub repo.
3. Settings:
   - Branch: `main` (or your feature branch to try it before the merge)
   - Language: Docker
   - Root Directory: `remote-heartbeat/matea`
   - Dockerfile Path: `./Dockerfile` (Render reads it from the root directory)
   - Instance type: Free
4. Under **Environment** add `DATABASE_URL` with the Neon connection string. `HEARTBEAT_TIMEOUT_SECONDS` is optional (default 60). Render sets `PORT` itself.
5. Under **Advanced** set the Health Check Path to `/health`.
6. Click **Deploy**. In the **Logs** tab you should see `database is ready`, `tables are ready` and `heartbeat service listening on port ...`.
7. The status page is on `https://<name>.onrender.com` and Swagger on `https://<name>.onrender.com/docs`. Put `https://<name>.onrender.com` (no slash at the end) into `HEARTBEAT_URL_MATEA` in the root `.env` and restart the stack with the dev menu. Tell the team the url, they put it into their `.env` too.

The free Render service goes to sleep after some time without requests. The heartbeats every 30 seconds keep it awake while the stack runs, but the first heartbeat after a sleep can take a while (the services wait up to 60 seconds for an answer). Neon also sleeps when it is not used, the service tries the database 15 times on start and reconnects by itself later.

## Tests

`npm test` starts the service itself on port 18091 with `HEARTBEAT_TIMEOUT_SECONDS=2` and calls every endpoint: 201, 400 for every kind of wrong body, UP, DOWN after the timeout and UP again, details, history (newest first, limit), 404, 405, the docs, the status page, the log line format and the SSL settings for a Neon url. It needs the database from `docker compose up -d heartbeat-db` (or `TEST_DATABASE_URL`).

```powershell
docker compose up -d heartbeat-db
npm test
```

Against a running service (docker compose or Render): `$env:BASE_URL="http://localhost:8091"; npm test` (the timeout test is then skipped).

CI: `.github/workflows/heartbeat-matea.yml` checks the syntax, runs the tests with a PostgreSQL database and builds the Docker image on every PR that changes this folder.

## Code layout

- `src/server.js` start: read the settings, wait for the database, create the table, listen, close cleanly on SIGTERM/SIGINT
- `src/app.js` Express setup, request logs, status page, docs, 404 and error handler
- `src/routes.js` the 4 calls and the input checks
- `src/db.js` connection pool (max 5, SSL for Neon), table creation and all SQL
- `src/logger.js` log lines and the correlation id
- `static/index.html` status page (copied from Denis's service)
- `tests/api-test.js` tests, plain Node without a test framework
