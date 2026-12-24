# Heartbeat service (Mila)

Heartbeat / status monitor for the CinemaGo services (Naloga 5). The services send a heartbeat on start and every 30 seconds, this service saves them in PostgreSQL and shows which services are up.
Written in Node.js 22 with Express 5 and `pg`. It runs in the cloud on Render with a Neon database.

**Cloud URL:** not deployed yet (put `https://<name>.onrender.com` here)

The API is the same as in the heartbeat services of Denis and Matea (`remote-heartbeat/denis`, `remote-heartbeat/matea`): same paths, body fields, answers and status codes. So every service sends the same heartbeat to every monitor.

## Endpoints

| Method | Path | What it does |
|--------|------|--------------|
| POST   | /heartbeat | Save a heartbeat from a service (201) |
| GET    | /status | Current status of all services, UP or DOWN |
| GET    | /status/{serviceName} | Details and time of the last heartbeat of one service |
| GET    | /status/{serviceName}/history?limit=100 | Received heartbeats and response times, newest first, `limit` 1 to 1000 (default 100) |
| GET    | / | Status page (a copy of Denis's page, `static/index.html`) |
| GET    | /health | Health check, `{ "status": "ok" }` |

Swagger UI is on `/docs`, the spec on `/openapi.json` and `/openapi.yaml` (source: `openapi.yaml`).

## Example requests

`POST /heartbeat`:

```json
{ "imeStoritve": "reviews-service", "status": "UP", "odzivniCasMs": 42 }
```

Answer (201):

```json
{ "id": 7, "serviceName": "reviews-service", "status": "UP", "responseTimeMs": 42, "receivedAt": "2026-12-24T10:39:53.284Z" }
```

`GET /status/reviews-service`:

```json
{
  "serviceName": "reviews-service",
  "status": "UP",
  "reportedStatus": "UP",
  "lastHeartbeat": "2026-12-24T10:39:53.284Z",
  "secondsSinceLastHeartbeat": 12,
  "responseTimeMs": 42,
  "heartbeatCount": 120
}
```

`GET /status` answers a list of these objects.

`odzivniCasMs` can be left out. `status` must be `UP` or `DOWN` (trimmed, saved in upper case). `imeStoritve` is at most 100 characters.

Errors are JSON like `{ "error": "service not found" }`:

| Status | When |
|--------|------|
| 400 | `imeStoritve is required`, `imeStoritve is not valid`, `status must be UP or DOWN`, `odzivniCasMs cannot be negative`, `invalid request body`, `limit must be between 1 and 1000`, `invalid query value` |
| 404 | `service not found`, unknown path (`not found`) |
| 405 | `method not allowed` (like `GET /heartbeat`) |
| 500 | `database error` |

## How UP and DOWN work

A service is **UP** when its last heartbeat said `UP` **and** is not older than `HEARTBEAT_TIMEOUT_SECONDS` (default 60). Otherwise it is **DOWN**. Services send every 30 seconds, so one lost heartbeat does not make them DOWN. A service only shows up after its first heartbeat.

## Table

`heartbeats`: id, service_name, status, response_time_ms, received_at (set by the database). Index on (service_name, received_at). Created on start if it is missing.

## Env variables

| Name | What it is |
|------|------------|
| PORT | Port the service listens on (default 8080, Render sets it) |
| DATABASE_URL | Postgres connection string (required). Neon needs `?sslmode=require`, then the service uses SSL and checks the certificate |
| HEARTBEAT_TIMEOUT_SECONDS | Seconds without a heartbeat until a service is DOWN (default 60) |
| RABBITMQ_URL | Optional, for local runs. Empty (in the cloud) = logs only go to stdout |

Never put the real Neon connection string in a file that goes to git. Only into `.env` (ignored by git) or the Render dashboard.

## Logging

The same logger as in reviews and notifications (`src/logger.js`), with the correlation id from `X-Correlation-Id`, format from docs/CONVENTIONS.md, service name `heartbeat-service`. `/health`, `/`, `/docs` and `/openapi.*` are not logged. In the cloud there is no RabbitMQ, Render shows stdout under "Logs".

## Run locally

From this folder (ports 8092 and 5442):

```powershell
docker compose up --build
```

Status page on http://localhost:8092, Swagger on http://localhost:8092/docs. To see DOWN quickly: `$env:HEARTBEAT_TIMEOUT_SECONDS=10; docker compose up --build`.

Or with Node (`.env` can also have the Neon string):

```powershell
docker compose up -d heartbeat-db
Copy-Item .env.example .env
npm install
npm run dev
```

To let the CinemaGo stack send to this local monitor, put `HEARTBEAT_URL_MILA=http://host.docker.internal:8092` in the root `.env` and start with the dev menu.

## Deploy to Render with Neon

1. https://neon.tech: create a project (region Frankfurt). Click **Connect** and copy the connection string (`postgresql://...neon.tech/neondb?sslmode=require`). It has the password in it.
2. https://render.com: **New** > **Web Service**, connect the GitHub repo.
3. Settings: Branch `main`, Language **Docker**, Root Directory `remote-heartbeat/mila`, Dockerfile Path `./Dockerfile`, Instance type **Free**.
4. **Environment**: add `DATABASE_URL` with the Neon string.
5. **Advanced**: Health Check Path `/health`.
6. **Deploy**. The logs show `database is ready`, `tables are ready`, `heartbeat service listening on port ...`.
7. Put `https://<name>.onrender.com` (no slash at the end) into `HEARTBEAT_URL_MILA` in the root `.env`, tell the team, and restart the stack.

The free Render service and the Neon database go to sleep when they are not used. The first request after that can take about a minute.

## Tests

```powershell
docker compose up -d heartbeat-db
npm install
npm test
```

`npm test` starts the service on port 18092 with a 2 second timeout and calls every endpoint. Against a running service: `$env:BASE_URL="http://localhost:8092"; npm test`. CI: `.github/workflows/heartbeat-mila.yml`.
