// Client for the users service. We only ask one thing: does this user exist?
const { ApiError } = require('../helpers');
const logger = require('../logger');

const USERS_URL = (process.env.USERS_URL || 'http://users:8080').replace(/\/+$/, '');
const TIMEOUT_MS = 3000; // a slow users service must not make our requests hang

// Resolves when the user exists. Otherwise throws:
//   404 "user does not exist"  when users answers 404
//   503 "users service unavailable"  when it is down, too slow or answers with an error
// The correlation id of the running request is sent on, so users logs the same id.
async function assertUserExists(userId) {
  const url = `${USERS_URL}/users/${userId}`;
  let response;
  try {
    response = await fetch(url, {
      headers: { 'X-Correlation-Id': logger.correlationId() },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    logger.error(`GET ${url} failed: ${error.message}`);
    throw new ApiError(503, 'users service unavailable');
  }
  if (response.status === 404) {
    logger.warn(`GET ${url} answered 404`);
    throw new ApiError(404, 'user does not exist');
  }
  if (!response.ok) {
    logger.error(`GET ${url} answered ${response.status}`);
    throw new ApiError(503, 'users service unavailable');
  }
  logger.info(`GET ${url} answered ${response.status}`);
}

module.exports = { assertUserExists };
