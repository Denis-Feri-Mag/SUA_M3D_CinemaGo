// Calls to the movies service (owned by Marija).
// The address comes from the MOVIES_URL env variable, like http://movies:8080 in Docker.

const { HttpError } = require('../helpers');

// Wait at most 3 seconds for the movies service
const TIMEOUT_MS = 3000;

// Asks the movies service if the movie exists: GET /movies/{id}.
// 200 = exists, 404 = 400 "movie not found" for our client,
// no answer or another status = 503 "movies service unavailable".
async function checkMovieExists(movieId) {
  const url = `${process.env.MOVIES_URL}/movies/${movieId}`;

  let response;
  try {
    // fetch is built into Node 22, AbortSignal.timeout stops the call after 3 s
    response = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    console.warn(`warning: could not reach movies service at ${url}: ${error.message}`);
    throw new HttpError(503, 'movies service unavailable');
  }

  // We do not need the body, but reading it frees the connection
  await response.text().catch(() => '');

  if (response.status === 404) {
    throw new HttpError(400, 'movie not found');
  }
  if (!response.ok) {
    console.warn(`warning: movies service answered ${response.status} for ${url}`);
    throw new HttpError(503, 'movies service unavailable');
  }
}

module.exports = { checkMovieExists };
