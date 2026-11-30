# Reviews

Lets users leave and read reviews for movies. Written in JavaScript with Node.js 22, Express and PostgreSQL (`m3d_reviews`).
Packages: `express`, `pg`, `js-yaml`, `swagger-ui-express`.

## Run with docker

From the repo root (Windows CMD):

```cmd
copy .env.example .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build reviews reviews-db
```

The service is on http://localhost:8086 and Swagger is on http://localhost:8086/docs.
Through Traefik it is on http://localhost:8080/api/reviews/docs/.

## Run locally

Start only the database with compose, then (Windows CMD):

```cmd
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d reviews-db
cd backend\reviews
copy .env.example .env
npm install
npm start
```

The `.env` file is read by Node itself (`process.loadEnvFile`), no extra package. The table is created on startup.
`MOVIES_URL` must point to a movies service (http://localhost:8082), or to the fake one, see Tests.

## Code layout

- `src/server.js` starts the service: waits for the database, creates the table, listens on `PORT`
- `src/app.js` Express setup: JSON body, `/health`, `/docs`, `/openapi.json`, 404 and error answers
- `src/routes/reviews.js` the endpoints and their input checks
- `src/db.js` the connection pool (max 5), `CREATE TABLE IF NOT EXISTS` and the index
- `src/clients/movies.js` the call to the movies service
- `src/helpers.js` `ApiError`, id and uuid checks, pagination, text and number checks
- `openapi.yaml` the API description. It is served as JSON on `/openapi.json` and shown in Swagger UI
- `tests/api-test.js` tests for every endpoint, `tests/mock-services.js` a fake movies service

## Env variables

| Name        | What it is                                                  |
|-------------|-------------------------------------------------------------|
| PORT        | Port the service listens on (default 8080)                  |
| DB_URL      | Postgres connection string for m3d_reviews (required)       |
| MOVIES_URL  | Base URL of the movies service, no trailing slash           |
| TEST_DB_URL | Only for `npm test`, database to test with (default the dev database on localhost:5437) |

## Table

`reviews`: id, movie_id, user_id (UUID from the users service, no foreign key), rating (1 to 5), comment (max 1000), likes, is_hidden, created_at, updated_at.
`UNIQUE (movie_id, user_id)` allows one review per user and movie. There is an index on `movie_id`, because we always search by movie.

## Endpoints

| Method | Path                                                  | Who                | What it does                                           |
|--------|-------------------------------------------------------|--------------------|--------------------------------------------------------|
| GET    | /health                                               | no token           | Health check                                           |
| GET    | /reviews/{id}                                         | no token           | One review                                             |
| GET    | /reviews/movie/{movieId}?includeHidden=true&page=1&pageSize=20 | no token  | Reviews of a movie, newest first, hidden ones left out |
| GET    | /reviews/movie/{movieId}/summary                      | no token           | `{ movieId, count, averageRating }`, computed in SQL   |
| POST   | /reviews                                              | any user           | Write a review (201). 409 if you already reviewed it   |
| POST   | /reviews/{id}/like                                    | any user           | One more like (`likes = likes + 1` in the database)    |
| PUT    | /reviews/{id}                                         | author or admin    | Change rating and comment                              |
| PUT    | /reviews/{id}/visibility                              | admin              | Hide or show: `{ "isHidden": true }`                   |
| DELETE | /reviews/{id}                                         | author or admin    | Delete one (204)                                       |
| DELETE | /reviews/movie/{movieId}                              | admin              | Delete all reviews of a movie, answers `{ "deleted": 4 }` |

Through Traefik the paths start with `/api`, for example `/api/reviews/movie/3/summary`.
GET routes are public, everything else needs a token. Traefik checks the token with the users service and sends `X-User-Id` and `X-User-Role`.
The reviewer is `X-User-Id`. Direct calls without the headers are not restricted, and then `userId` must be in the body of `POST /reviews` (dev and tests only).

`POST /reviews` body: `movieId` (required), `rating` (required, whole number 1 to 5), `comment` (optional, up to 1000 characters).

The `averageRating` is rounded to 2 decimals and is `null` when the movie has no reviews. Hidden reviews are not counted.
The movies service can use the summary to show the rating of a movie.

Errors are `{ "error": "..." }`: 400 bad input, 403 not your review or not an admin, 404 not found (or `movie does not exist`), 409 `you already reviewed this movie`, 503 `movies service unavailable`.

## How it calls the movies service

`POST /reviews` calls `GET {MOVIES_URL}/movies/{id}` (`src/clients/movies.js`) before it saves the review.

- movies answers 200: the review is saved
- movies answers 404: we answer 404 `movie does not exist`, nothing is saved
- movies is down, slower than 3 seconds or answers 5xx: we answer 503 `movies service unavailable`

The call has a 3 second timeout, so a slow movies service cannot make our requests hang.
Only creating a review needs the movies service. Reading, liking, changing and deleting work without it.

## Tests

`npm test` starts a fake movies service (`tests/mock-services.js`) and the service itself, then calls every endpoint (200, 201, 204, 400, 403, 404, 409, 503). It needs a database:

```cmd
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d reviews-db
cd backend\reviews
npm install
npm test
```

Against the Docker stack (the containers reach the fake service on the host, like the dev menu does):

```cmd
set USERS_URL=http://host.docker.internal:9102
set MOVIES_URL=http://host.docker.internal:9102
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build -d
cd backend\reviews
set MOCK_PORT=9102
set BASE_URL=http://localhost:8086
node tests\api-test.js
set BASE_URL=http://localhost:8080/api
set GATEWAY=true
node tests\api-test.js
```

`USERS_URL` is what Traefik uses to check tokens, the fake service answers that too (tokens like `user-<uuid>` and `admin-<uuid>`).
After the test run `set USERS_URL=` and `set MOVIES_URL=` and start again to use the real services.
