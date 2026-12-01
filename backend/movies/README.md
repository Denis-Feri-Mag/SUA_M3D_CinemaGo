# Movies

ASP.NET Core Web API (C# / .NET 10), Npgsql and PostgreSQL. Movies are stored in the separate `m3d_movies` database. The table is created on startup.

| Method | Path | Access |
|---|---|---|
| GET | /health | Public |
| GET | /movies?page=1&pageSize=20 | Public |
| GET | /movies/{id} | Public |
| POST | /movies | Admin |
| PUT | /movies/{id} | Admin |
| DELETE | /movies/{id} | Admin |

Example POST/PUT body:

```json
{"title":"Interstellar","genre":"Science fiction","duration":169,"description":"A journey beyond Earth.","posterUrl":null}
```

Lists use `{items,page,pageSize,total}`. Invalid input returns 400 with `{"error":"..."}`. Missing movies return 404. Mutations require the admin role passed by Traefik (`X-User-Id`, `X-User-Role`); use the gateway in normal operation. Direct access is for trusted local development only. No other service database is accessed.

Gateway: http://localhost:8080/api/movies. Swagger: http://localhost:8080/api/movies/docs/. Use the Traefik server in Swagger and authorize with an admin JWT from `/api/users/login`.

Run from the root with `docker compose -f docker-compose.yml -f docker-compose.dev.yml -f docker-compose.marija.yml up -d --build` (see frontend README). Locally copy `.env.example` to `.env`, start the movies database and run `dotnet run` with .NET 10 SDK. The supplied development overlay publishes the service on loopback port 8082 and the database on loopback port 5433. For a local process, start only movies-db and then run dotnet run (do not simultaneously run the movies container on the same port). Do not expose direct service ports outside trusted development.

`Program.cs` configures HTTP, Swagger, validation and routes. `MovieRepository.cs` implements the parameterized SQL CRUD operations. `DB_URL` and `PORT` come from environment variables. `REVIEWS_URL` is reserved for optional rating enrichment; reviews are fetched directly by the frontend.
