// Client for the movies service. We only ask one thing: does this movie exist?
const { ApiError } = require('../helpers');

const MOVIES_URL = (process.env.MOVIES_URL || 'http://movies:8080').replace(/\/+$/, '');
const TIMEOUT_MS = 3000; // a slow movies service must not make our requests hang

// Resolves when the movie exists. Otherwise throws:
//   404 "movie does not exist"  when movies answers 404
//   503 "movies service unavailable"  when it is down, too slow or answers with an error
async function assertMovieExists(movieId) {
  let response;
  try {
    response = await fetch(`${MOVIES_URL}/movies/${movieId}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    console.error(`could not reach movies service: ${error.message}`);
    throw new ApiError(503, 'movies service unavailable');
  }
  if (response.status === 404) throw new ApiError(404, 'movie does not exist');
  if (!response.ok) {
    console.error(`movies service answered ${response.status}`);
    throw new ApiError(503, 'movies service unavailable');
  }
}

module.exports = { assertMovieExists };
