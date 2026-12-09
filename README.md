# CinemaGo

[![users service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/users.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/users.yml)
[![reservations service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/reservations.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/reservations.yml)
[![notifications service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/notifications.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/notifications.yml)
[![reviews service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/reviews.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/reviews.yml)
[![screenings service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/screenings.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/screenings.yml)
[![payments service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/payments.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/payments.yml)
[![movies service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/movies.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/movies.yml)
[![logs service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/logs.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/logs.yml)
[![frontend service](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/frontend.yml/badge.svg?branch=main)](https://github.com/Denis-Feri-Mag/SUA_M3D_CinemaGo/actions/workflows/frontend.yml)

Cinema ticket booking app made of microservices, for the SUA course at FERI.
Users can browse movies, see screenings, book seats, pay (simulated) and leave reviews.

## Run it

1. Run `.\dev.ps1` on Windows or `./dev.sh` on Mac/Linux. It opens a menu, runs the option you pick and exits. It copies `.env.example` to `.env` if needed
2. Choose `1` to start everything in Docker, or `2` to run some services locally (see below)
3. When everything is up, the `info` container prints a table with the gateway, Swagger and direct URL of every service and the database ports. Open the gateway on http://localhost:8080 (the frontend)

To see the table again: `docker compose -f docker-compose.yml -f docker-compose.dev.yml logs --no-log-prefix info`.

Quick commands without the menu: `up`, `down`, `logs [service]`, `reset` (also deletes the databases), `ps`, `pull-logs` (logs in as admin and saves the logs from RabbitMQ to the logs service). For example `.\dev.ps1 logs users`.

## Run one service locally

1. Run the menu and choose `2`, then the number of your service. Everything else starts in Docker, your service gets no container
2. Copy `backend/<service>/.env.example` to `.env` in the same folder and start your service (load the file with `dotenvy` for Rust, `DotNetEnv` for C#, `dotenv` for Node, `python-dotenv` for Python)
3. Use it directly on `http://localhost:<port>/docs` or through Traefik on `http://localhost:8080/api/<service>/...`

Your service reaches the others and its database on `localhost` with their dev ports. The containers reach your service on `host.docker.internal:<port>`, the menu sets this up. See "Running locally" in [docs/CONVENTIONS.md](docs/CONVENTIONS.md).

## Architecture

![CinemaGo architecture](docs/architecture.svg)

All requests go through the Traefik gateway. It checks the token with the users service and then sends the request to the right service. Every service has its own Postgres database.

Every service also sends its logs to RabbitMQ. The logs service pulls them from the queue and saves them, so you can look at them by date (admin only):

- `POST /api/logs` takes all logs from the queue and saves them
- `GET /api/logs/{dateFrom}/{dateTo}` shows the saved logs between two dates, like `/api/logs/2026-12-09/2026-12-09`
- `DELETE /api/logs` deletes the saved logs

All logs of one request have the same correlation id (`X-Correlation-Id` header), also when the request goes through more services. The RabbitMQ UI is on http://localhost:15672 in dev (login from `.env`). Grafana shows the saved logs on http://localhost:3000 in dev with the dashboard "CinemaGo logs" (login `GRAFANA_ADMIN_USER` / `GRAFANA_ADMIN_PASSWORD` in `.env`). Grafana only shows logs that are already in the database, so call `POST /api/logs` as admin first. See "Logging" in [docs/CONVENTIONS.md](docs/CONVENTIONS.md#logging).

## Services

| Service                | Folder                | Framework      | Port | Owner    | Git user      |
|------------------------|-----------------------|----------------|------|----------|---------------|
| users                  | backend/users         | Rust (axum)    | 8081 | Denis    | Default_Denys |
| movies                 | backend/movies        | ASP.NET Core   | 8082 | Marija   | makib00       |
| screenings             | backend/screenings    | Node (Express) | 8083 | Matea    | mbojarovska6  |
| reservations           | backend/reservations  | Rust (axum)    | 8084 | Denis    | Default_Denys |
| payments               | backend/payments      | Node (Express) | 8085 | Matea    | mbojarovska6  |
| reviews                | backend/reviews       | Node (Express) | 8086 | Mila     | mb30942       |
| notifications          | backend/notifications | Node (Express) | 8087 | Mila     | mb30942       |
| logs                   | backend/logs          | Rust (axum)    | 8088 | Denis    | Default_Denys |
| frontend               | frontend              | React (Vite)   | 8080 | Marija   | makib00       |
| rabbitmq               |                       | RabbitMQ 4     | 5672 | everyone | everyone      |
| grafana                | infra/grafana         | Grafana 13     | 3000 | everyone | everyone      |
| gateway, docs, compose |                       | Traefik v3     |      | everyone | everyone      |

More info is in [docs/CONVENTIONS.md](docs/CONVENTIONS.md) and in each service's own README.

## Team

M3D group: Matea, Mila, Marija, Denis
