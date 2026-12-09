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
- Ids are integers (`"id": 7`), except user ids: they are UUID strings (`"id": "3f6c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e"`). Every `userId` field, `userId` query value and the `X-User-Id` header holds a user UUID. The users service creates it, other services only store it, without a foreign key
- Times in ISO 8601 UTC, like `2026-11-20T18:30:00Z`
- Fixed values are lowercase strings, like roles `user` and `admin` or status `pending`, `paid` and `cancelled`
- Errors look like `{ "error": "movie not found" }` with the right status code, short lowercase message. Also for bad bodies, bad path or query values and unknown paths
- Lists with pages use `page` (starts at 1) and `pageSize` (default 20, max 100), other values give 400. The answer is `{ "items": [], "page": 1, "pageSize": 20, "total": 0 }`
- Header names keep the normal style: `Authorization: Bearer <token>`, `X-User-Id`, `X-User-Role`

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
| logs          | LOGS_URL          | http://logs:8080            | http://localhost:8088    | 8088     | 5439    |

- In Docker the defaults are set in `docker-compose.yml`, like `${MOVIES_URL:-http://movies:8080}`
- users also has a Valkey cache `users-cache`: `redis://users-cache:6379` in Docker, `redis://localhost:6379` from a local run (dev port 6379)
- RabbitMQ always runs in Docker: `RABBITMQ_URL` is `amqp://<user>:<password>@rabbitmq:5672` in Docker and `amqp://cinemago:changeme@localhost:5672` from a local run (dev port 5672, UI on 15672)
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

Dev host ports and owners are in the services table in the [README](../README.md#services). Databases use host ports 5432 to 5439 in the same order (logs-db is 5439), the users cache uses 6379, RabbitMQ uses 5672 and 15672 (UI), Grafana uses 3000. Inside docker every service listens on 8080.

## Logging

Every service logs to stdout and also sends every log to RabbitMQ. The logs service pulls them from RabbitMQ and saves them (`POST /api/logs`, `GET /api/logs/{dateFrom}/{dateTo}`, `DELETE /api/logs`, admin only). users, reservations and logs already do this, the code is in their `src/logging/` folder.

### Grafana

- Grafana is on http://localhost:3000 in dev, login `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` from the root `.env`
- It reads logs-db with the read-only user `grafana_reader` (password `GRAFANA_DB_PASSWORD`). The logs service creates this user and gives it only SELECT on the logs table
- The datasource `logs-db` and the dashboard "CinemaGo logs" are loaded from `infra/grafana/provisioning`, so they are there right after `docker compose up`
- The dashboard has filters for service, level and correlation id, a table of logs (newest first, only the Grafana time range), logs per service over time and errors and warnings per service
- Grafana only sees logs that are already in the database. Call `POST /api/logs` as admin first so new logs are pulled from RabbitMQ

### Correlation id

- Header `X-Correlation-Id`
- Read it from the incoming request. If it is missing, make a new UUID
- Put it in every log line of that request
- Send it on every call to another service, so the other service logs the same id
- Return it in the response header
- Traefik copies the id from the token check (users `/auth/verify`) to your service, so on protected routes you already get one

### Log line on stdout

```
<timestamp> <LEVEL> <url> Correlation: <id> [<service>-service] - <message>
2026-12-09 10:30:00,123 INFO http://localhost:8080/api/users/me Correlation: 4f1c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e [users-service] - GET /users/me 200 in 12 ms
```

- Time in UTC with milliseconds after a comma
- Level is `INFO`, `WARN` or `ERROR`
- The url is the full url of the request. Traefik removes `/api` but sends `X-Forwarded-Prefix: /api`, put it back so the url looks like the one the browser called
- Logs outside of a request (like startup) use `-` for the url and the id

### Message to RabbitMQ

The same log as JSON:

```json
{
  "timestamp": "2026-12-09T10:30:00.123Z",
  "level": "INFO",
  "url": "http://localhost:8080/api/users/me",
  "correlationId": "4f1c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e",
  "service": "users-service",
  "message": "GET /users/me 200 in 12 ms"
}
```

- Exchange `cinemago-logs` (type direct, durable)
- Queue `cinemago-logs-queue` (durable), bound to the exchange with routing key `log`
- Publish to the exchange with routing key `log`
- Assert the exchange, the queue and the binding when you connect, then it does not matter who starts first
- The URL comes from the env variable `RABBITMQ_URL`. In `docker-compose.yml` add `RABBITMQ_URL: ${RABBITMQ_URL:-amqp://${RABBITMQ_USER}:${RABBITMQ_PASSWORD}@rabbitmq:5672}` to your service and `rabbitmq: condition: service_healthy` to its `depends_on`. For local runs put `RABBITMQ_URL=amqp://cinemago:changeme@localhost:5672` in your `backend/<service>/.env.example`
- Sending a log must never break or slow down a request. Keep one connection, send in the background, and if RabbitMQ is down only write to stdout and try to connect again later

### What to log

- Every request: method, path, status and time in ms (`GET /movies/3 200 in 4 ms`). 5xx is `ERROR`, 4xx is `WARN`, the rest `INFO`. Skip `/health`, Docker calls it every few seconds
- Every call to another service and its answer (`GET http://movies:8080/movies/3 answered 200`), `WARN` or `ERROR` when it fails
- Errors and warnings, like database errors
- A few business events, like `reservation 12 created`, `user <id> registered`
- Never log passwords, tokens, the `Authorization` header or whole request bodies

### Node (Express) example

`npm install amqplib`, then a small `logger.js`:

```js
const amqp = require('amqplib');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const SERVICE = 'movies-service'; // your service name
const EXCHANGE = 'cinemago-logs';
const QUEUE = 'cinemago-logs-queue';
const ROUTING_KEY = 'log';
const requestStore = new AsyncLocalStorage();
let channel = null;

async function connect() {
  try {
    const connection = await amqp.connect(process.env.RABBITMQ_URL);
    connection.on('error', () => {});
    connection.on('close', () => { channel = null; });
    const newChannel = await connection.createChannel();
    await newChannel.assertExchange(EXCHANGE, 'direct', { durable: true });
    await newChannel.assertQueue(QUEUE, { durable: true });
    await newChannel.bindQueue(QUEUE, EXCHANGE, ROUTING_KEY);
    channel = newChannel;
  } catch (error) {
    console.log(`warning: could not connect to RabbitMQ: ${error.message}`);
  }
}

if (process.env.RABBITMQ_URL) {
  connect();
  // try again every 5 seconds when the connection is gone
  setInterval(() => { if (!channel) connect(); }, 5000);
}

function log(level, message, context = requestStore.getStore()) {
  const { correlationId, url } = context || { correlationId: '-', url: '-' };
  const now = new Date();
  const entry = { timestamp: now.toISOString(), level, url, correlationId, service: SERVICE, message };
  const time = now.toISOString().replace('T', ' ').replace('Z', '').replace('.', ',');
  console.log(`${time} ${level} ${url} Correlation: ${correlationId} [${SERVICE}] - ${message}`);
  if (channel) {
    try {
      channel.publish(EXCHANGE, ROUTING_KEY, Buffer.from(JSON.stringify(entry)), { contentType: 'application/json', persistent: true });
    } catch (error) {
      // only stdout then
    }
  }
}

// app.use(requestLogger) before your routes
function requestLogger(req, res, next) {
  const correlationId = req.get('X-Correlation-Id') || crypto.randomUUID();
  const url = `${req.protocol}://${req.get('host')}${req.get('X-Forwarded-Prefix') || ''}${req.originalUrl}`;
  const started = Date.now();
  res.set('X-Correlation-Id', correlationId);
  res.on('finish', () => {
    if (req.path === '/health') return;
    const level = res.statusCode >= 500 ? 'ERROR' : res.statusCode >= 400 ? 'WARN' : 'INFO';
    log(level, `${req.method} ${req.path} ${res.statusCode} in ${Date.now() - started} ms`, { correlationId, url });
  });
  requestStore.run({ correlationId, url }, next);
}

// for calls to other services: fetch(url, { headers: { 'X-Correlation-Id': correlationId() } })
function correlationId() {
  return requestStore.getStore()?.correlationId || crypto.randomUUID();
}

module.exports = {
  info: (message) => log('INFO', message),
  warn: (message) => log('WARN', message),
  error: (message) => log('ERROR', message),
  requestLogger,
  correlationId,
};
```

### .NET example

`dotnet add package RabbitMQ.Client` (version 7), connect once on startup and keep the channel:

```csharp
var factory = new ConnectionFactory { Uri = new Uri(builder.Configuration["RABBITMQ_URL"]!) };
var connection = await factory.CreateConnectionAsync();
var channel = await connection.CreateChannelAsync();
await channel.ExchangeDeclareAsync("cinemago-logs", ExchangeType.Direct, durable: true);
await channel.QueueDeclareAsync("cinemago-logs-queue", durable: true, exclusive: false, autoDelete: false);
await channel.QueueBindAsync("cinemago-logs-queue", "cinemago-logs", "log");

// one log
var log = new { timestamp = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ"), level = "INFO", url, correlationId, service = "movies-service", message };
await channel.BasicPublishAsync("cinemago-logs", "log", JsonSerializer.SerializeToUtf8Bytes(log));
```

Correlation id middleware, before `app.MapControllers()`:

```csharp
app.Use(async (context, next) =>
{
    var correlationId = context.Request.Headers["X-Correlation-Id"].FirstOrDefault() ?? Guid.NewGuid().ToString();
    context.Items["CorrelationId"] = correlationId;
    context.Response.Headers["X-Correlation-Id"] = correlationId;
    var started = Stopwatch.StartNew();
    await next();
    // write the request log here: method, path, status code and started.ElapsedMilliseconds
});
```

Wrap the publish in a try/catch so a broken connection never fails the request, and send `X-Correlation-Id` on calls to other services with `HttpClient`.
