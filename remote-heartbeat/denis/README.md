# Heartbeat service

Heartbeat / status monitor for the CinemaGo services (Naloga 5). The services send a heartbeat on start and every 30 seconds, this service saves them in PostgreSQL and shows which services are up. Written in Rust with Axum, sqlx and utoipa, same as the logs service. It runs in the cloud on Render with a Neon database.

## Endpoints

| Method | Path | What it does |
|--------|------|--------------|
| POST   | /heartbeat | Save a heartbeat from a service |
| GET    | /status | Current status of all services |
| GET    | /status/{serviceName} | Details and time of the last heartbeat of one service |
| GET    | /status/{serviceName}/history?limit=100 | Received heartbeats of one service, newest first |
| GET    | / | Status page frontend |
| GET    | /health | Health check |

Swagger is on `/docs`, the spec on `/openapi.json`.

The body of `POST /heartbeat` uses the names from the assignment:

```json
{
  "imeStoritve": "users-service",
  "status": "UP",
  "odzivniCasMs": 42
}
```

`odzivniCasMs` can be left out. `status` must be `UP` or `DOWN`, otherwise the answer is 400.

A service is UP when its last heartbeat is not older than `HEARTBEAT_TIMEOUT_SECONDS` (default 60) and said UP. If the last heartbeat is older, or it said DOWN, the service is DOWN. A service only shows up after its first heartbeat. An unknown service gives 404.

Example answer of `GET /status`:

```json
[
  {
    "serviceName": "users-service",
    "status": "UP",
    "reportedStatus": "UP",
    "lastHeartbeat": "2026-12-16T10:15:30.123Z",
    "secondsSinceLastHeartbeat": 12,
    "responseTimeMs": 3,
    "heartbeatCount": 120
  }
]
```

## Sending heartbeats

users, reservations and logs send `POST <url>/heartbeat` to every `HEARTBEAT_URL_*` that is set in the root `.env` (`HEARTBEAT_URL_DENIS`, `HEARTBEAT_URL_MATEA`, `HEARTBEAT_URL_MILA`, `HEARTBEAT_URL_MARIJA`). They send on start and then every 30 seconds. Before sending they run `SELECT 1` on their database and send the time it took as `odzivniCasMs`, and `DOWN` if the database does not answer. If a heartbeat service cannot be reached they only log a warning.

The urls are the base urls, without `/heartbeat` and without a slash at the end, for example `https://cinemago-heartbeat.onrender.com`.

The backend network in docker-compose.yml has no internet, but in dev the services are also on the `dev` network, so they can reach the cloud from there.

## Env variables

| Name | What it is |
|------|------------|
| PORT | Port the service listens on (default 8080, Render sets it) |
| DATABASE_URL | Postgres connection string (required). Neon needs `?sslmode=require` at the end |
| HEARTBEAT_TIMEOUT_SECONDS | After this many seconds without a heartbeat a service is DOWN (default 60) |

## Run locally

With docker, from this folder:

```powershell
docker compose up --build
```

The status page is then on http://localhost:8090 and Swagger on http://localhost:8090/docs.

Or with cargo, start only the database and run the service:

```powershell
docker compose up -d heartbeat-db
Copy-Item .env.example .env
cargo run
```

The table is created on startup.

Try it:

```powershell
Invoke-RestMethod -Method Post http://localhost:8090/heartbeat -ContentType "application/json" -Body '{"imeStoritve":"users-service","status":"UP","odzivniCasMs":42}'
Invoke-RestMethod http://localhost:8090/status
Invoke-RestMethod http://localhost:8090/status/users-service
Invoke-RestMethod http://localhost:8090/status/users-service/history
```

## Deploy to Render with Neon

1. On https://neon.tech create a project and copy the connection string. It looks like `postgresql://user:password@ep-xxx.eu-central-1.aws.neon.tech/neondb?sslmode=require`.
2. On https://render.com create a new Web Service and connect this GitHub repo.
3. Settings:
   - Language: Docker
   - Root Directory: `remote-heartbeat/denis`
   - Dockerfile Path: `remote-heartbeat/denis/Dockerfile`
   - Instance type: Free
4. Under Environment add `DATABASE_URL` with the Neon connection string. `HEARTBEAT_TIMEOUT_SECONDS` is optional. Render sets `PORT` itself.
5. Health Check Path: `/health`
6. After the deploy, the status page is on `https://<name>.onrender.com` and Swagger is on `https://<name>.onrender.com/docs`. Put `https://<name>.onrender.com` into `HEARTBEAT_URL_DENIS` in the root `.env` and restart the stack with the dev menu.

The free Render service goes to sleep after some time without requests. The heartbeats every 30 seconds keep it awake while the stack runs, but the first heartbeat after a sleep can take a while.

## Tests

```powershell
cargo test
```

The endpoint tests call the router directly and don't need a database.
