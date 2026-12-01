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

Lists use `{items,page,pageSize,total}`. Invalid input returns 400 with `{"error":"..."}`. Missing movies return 404. Mutations need the admin role that Traefik passes on in `X-User-Id` and `X-User-Role`.

Gateway: http://localhost:8080/api/movies. Swagger: http://localhost:8080/api/movies/docs/. In Swagger use the Traefik server and authorize with an admin token from `/api/users/login`.

## Run

Run `.\dev.ps1` on Windows or `./dev.sh` on Mac/Linux and choose `1` to start everything. The service is on port 8082 and its database on 5433.

To run it on your machine, choose `2` and pick `movies`, copy `.env.example` to `.env` and run `dotnet run` (.NET 10 SDK). `smoke-test.ps1` checks health and the CRUD calls through the gateway with an admin login.

`Program.cs` has the setup, validation and routes. `MovieRepository.cs` has the SQL (parameterized). `DB_URL` and `PORT` come from environment variables.
