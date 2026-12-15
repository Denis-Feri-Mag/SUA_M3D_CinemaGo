// Client for the movies service. We only ask one thing: does this movie exist?
const { ApiError } = require('../helpers');
const logger = require('../logger');

const MOVIES_URL = (process.env.MOVIES_URL || 'http://movies:8080').replace(/\/+$/, '');
const TIMEOUT_MS = 3000; // a slow movies service must not make our requests hang

// Resolves when the movie exists. Otherwise throws:
//   404 "movie does not exist"  when movies answers 404
//   503 "movies service unavailable"  when it is down, too slow or answers with an error
// The correlation id of the running request is sent on, so movies logs the same id.
async function assertMovieExists(movieId) {
  const url = `${MOVIES_URL}/movies/${movieId}`;
  let response;
  try {
    response = await fetch(url, {
      headers: { 'X-Correlation-Id': logger.correlationId() },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    logger.error(`GET ${url} failed: ${error.message}`);
    throw new ApiError(503, 'movies service unavailable');
  }
  if (response.status === 404) {
    logger.warn(`GET ${url} answered 404`);
    throw new ApiError(404, 'movie does not exist');
  }
  if (!response.ok) {
    logger.error(`GET ${url} answered ${response.status}`);
    throw new ApiError(503, 'movies service unavailable');
  }
  logger.info(`GET ${url} answered ${response.status}`);
}

module.exports = { assertMovieExists };
