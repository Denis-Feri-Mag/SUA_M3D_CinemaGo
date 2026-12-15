// Calls to the movies service (owned by Marija).
// The address comes from the MOVIES_URL env variable, like http://movies:8080 in Docker.
// callService sends our X-Correlation-Id and logs the call and its answer.

const { HttpError } = require('../helpers');
const logger = require('../logger');
const { callService } = require('./call-service');

// Asks the movies service if the movie exists: GET /movies/{id}.
// 200 = exists, 404 = 404 "movie not found" for our client,
// no answer or another status = 503 "movies service unavailable".
async function checkMovieExists(movieId) {
  const url = `${process.env.MOVIES_URL}/movies/${movieId}`;

  let answer;
  try {
    answer = await callService('movies', url);
  } catch {
    // callService already logged why (down or timeout)
    throw new HttpError(503, 'movies service unavailable');
  }

  if (answer.status === 404) {
    logger.warn(`movie ${movieId} not found`);
    throw new HttpError(404, 'movie not found');
  }
  if (!answer.ok) {
    throw new HttpError(503, 'movies service unavailable');
  }
}

module.exports = { checkMovieExists };
