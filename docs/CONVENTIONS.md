# Conventions

## Git

- Never push straight to main, always make a PR
- Branch names: `feature/movies-crud`, `fix/seat-check`
- Short lowercase commit messages, like `add movie endpoints`
- At least 1 other person reviews the PR before merge
- Each service has its own workflow in `.github/workflows/`. The PR checks for that service need to be green before merge

Tickets and PRs use the same plain style:

- Ticket title: `Movies: CRUD API`
- PR title: `Vaja01: movies crud api`
- Body starts with the tag line `Vaja01`, then one sentence and a few bullets
- PRs end with `closes #N` when they finish a ticket

## Services

- Every service is in its own folder in `backend/` with its own Dockerfile and README
- Every service has its own database, never read another service's database
- Database name and user are `m3d_<service>`, like `m3d_movies`. Only the password goes in `.env`
- Other services' URLs come from env variables, nothing hardcoded
- Every service has `GET /health` that returns 200
- Swagger UI on `/docs`, spec on `/openapi.json`

## API

- JSON everywhere. Names in camelCase in bodies, responses, query and path parameters (`pageSize`, `{screeningId}`), whatever the language
- In the code and the database every language keeps its own style. Tables and columns are snake_case (`user_id`, `created_at`)
- Rust: put `#[serde(rename_all = "camelCase")]` on every request, response and query struct. Other services: check that your framework also gives camelCase
- Ids are integers (`"id": 7`), except user ids: they are UUID strings (`"id": "3f6c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e"`). Every `userId` field, `userId` query value and the `X-User-Id` header holds a user UUID. The users database creates it (`gen_random_uuid()`), other services store it as a `UUID` column without a foreign key
- Times in ISO 8601 UTC, like `2026-11-20T18:30:00Z`
- Fixed values are lowercase strings, like roles `user` and `admin` or status `pending`, `paid` and `cancelled`
- Errors look like `{ "error": "movie not found" }` with the right status code, short lowercase message. Also for bad bodies, bad path or query values and unknown paths
- Lists with pages use `page` (starts at 1) and `pageSize` (default 20, max 100), other values give 400. The answer is `{ "items": [], "page": 1, "pageSize": 20, "total": 0 }`
- Header names keep the normal style: `Authorization: Bearer <token>`, `X-User-Id`, `X-User-Role`

Rust example (`backend/users/src/models/requests.rs`), it reads `{ "oldPassword": "...", "newPassword": "..." }`:

```rust
#[derive(Deserialize, ToSchema, Validate)]
#[serde(rename_all = "camelCase")]
pub struct ChangePasswordRequest {
    pub old_password: String,
    pub new_password: String,
}
```

## Environment

- Names are UPPER_SNAKE_CASE
- Root `.env` is for compose: one `<SERVICE>_DB_PASSWORD` per service (like `MOVIES_DB_PASSWORD`) and the users settings (`JWT_SECRET`, `ADMIN_EMAIL`, ...)
- `backend/<service>/.env` is for running that service locally. Every service reads `PORT` and `DB_URL`
- Other services are `<SERVICE>_URL` without a trailing slash, like `SCREENINGS_URL`. In Docker it is `http://screenings:8080` (default in `docker-compose.yml`), from a local run `http://localhost:8083`, see the table in "Running locally"
- The DB password in your local `DB_URL` must match `<SERVICE>_DB_PASSWORD` in the root `.env`
- A new variable goes into the right `.env.example` (and `docker-compose.yml` if Docker needs it) in the same PR, with a placeholder value and a short comment
- `.env.example` only has placeholders like `changeme`. Never commit `.env`, it is in `.gitignore`
- `dev.ps1` / `dev.sh` copy the root `.env.example` to `.env` if it is missing. For services you pick to run locally they set `<SERVICE>_URL` to `http://host.docker.internal:<dev port>` and `LOCAL_SERVICES` for that start only, you don't put these in `.env`
- Rust services also read `backend/<service>/.env` on start (`dotenvy`), variables that are already set win

## Running

- Run `.\dev.ps1` (Windows) or `./dev.sh` (Mac/Linux) from the repo root for the menu: start all, start with some services local, stop, logs (Ctrl+C to quit), status, reset. It runs one option and exits
- Quick commands without the menu: `up`, `down`, `logs [service]`, `reset`, `ps`
- Tables are created on start only if they are missing, so after a changed table run `.\dev.ps1 reset` (or `./dev.sh reset`), it deletes all databases
- After a start the `info` container prints the running services with their URLs and ports, then stops. The table is in `infra/info/print-info.sh`

## Running locally (dev only)

Every call to another service uses an env variable like `USERS_URL`, never a fixed address.

| Service       | URL variable      | In Docker (default)         | From a local service     | Dev port | DB port |
|---------------|-------------------|-----------------------------|--------------------------|----------|---------|
| users         | USERS_URL         | http://users:8080           | http://localhost:8081    | 8081     | 5432    |
| movies        | MOVIES_URL        | http://movies:8080          | http://localhost:8082    | 8082     | 5433    |
| screenings    | SCREENINGS_URL    | http://screenings:8080      | http://localhost:8083    | 8083     | 5434    |
| reservations  | RESERVATIONS_URL  | http://reservations:8080    | http://localhost:8084    | 8084     | 5435    |
| payments      | PAYMENTS_URL      | http://payments:8080        | http://localhost:8085    | 8085     | 5436    |
| reviews       | REVIEWS_URL       | http://reviews:8080         | http://localhost:8086    | 8086     | 5437    |
| notifications | NOTIFICATIONS_URL | http://notifications:8080   | http://localhost:8087    | 8087     | 5438    |

- In Docker the defaults are set in `docker-compose.yml`, like `${MOVIES_URL:-http://movies:8080}`
- users also has a Valkey cache `users-cache`: `redis://users-cache:6379` in Docker, `redis://localhost:6379` from a local run (dev port 6379)
- Your `backend/<service>/.env.example` is for running locally: `PORT` is your dev port, `DB_URL` uses `localhost:<your DB port>`, other services use the "From a local service" column
- A Docker service calling a locally running one needs `http://host.docker.internal:<port>`. When you pick local services in the menu, it sets their URL variables to that for all containers
- `host.docker.internal` works on Linux because of `extra_hosts` in `docker-compose.dev.yml`, Docker Desktop has it built in
- The menu also writes `traefik/local.yml` so Traefik routes `/api/<service>` to your local service. If users runs locally, the `auth` middleware calls it there too

## Networks

- `public`: only Traefik, it is the only container with a published port (8080)
- `backend` (internal): Traefik and all services, services call each other here
- `<service>-db-net` (internal): one service and its database (and cache), no other service can reach them
- Internal networks have no internet. If your service calls an outside API, also add it to `public`
- In dev every service and database also joins the `dev` network so their ports can be published

## Adding your service

- Uncomment your service, database, network and volume blocks in `docker-compose.yml`
- Uncomment your blocks in `docker-compose.dev.yml` to get your host ports (see the README table)
- Use `auth@file` and `strip-api@file` in your labels, they are defined in `traefik/dynamic.yml`
- Routes are protected by default. The movies, screenings and reviews blocks show a public GET router
- Uncomment your line in `infra/info/print-info.sh` and your `depends_on` entry under `info` in `docker-compose.yml`, so the start table shows your service. If your service has a healthcheck, use `condition: service_healthy` there

## Gateway (Traefik)

- The browser only talks to Traefik on http://localhost:8080, every service is under `/api/<service>`
- Traefik removes `/api`, so `/api/movies/1` reaches your service as `/movies/1`
- Routes use the `auth` middleware by default. It asks the users service if the token is valid
- After that your service gets `X-User-Id` and `X-User-Role` headers, read them instead of checking the JWT yourself
- Only trust these headers on routes with `auth`. Public routes need their own router without `auth`
- Calls between services go directly (like `http://users:8080`), not through Traefik
- Dashboard (dev only): http://localhost:8090

## Ports

Dev host ports and owners are in the services table in the [README](../README.md#services). Databases use host ports 5432 to 5438 in the same order, the users cache uses 6379. Inside docker every service listens on 8080.
