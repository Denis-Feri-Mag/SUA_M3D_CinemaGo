// Client for the users service. We only ask one thing: does this user exist?
const { ApiError } = require('../helpers');

const USERS_URL = (process.env.USERS_URL || 'http://users:8080').replace(/\/+$/, '');
const TIMEOUT_MS = 3000; // a slow users service must not make our requests hang

// Resolves when the user exists. Otherwise throws:
//   404 "user does not exist"  when users answers 404
//   503 "users service unavailable"  when it is down, too slow or answers with an error
async function assertUserExists(userId) {
  let response;
  try {
    response = await fetch(`${USERS_URL}/users/${userId}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    console.error(`could not reach users service: ${error.message}`);
    throw new ApiError(503, 'users service unavailable');
  }
  if (response.status === 404) throw new ApiError(404, 'user does not exist');
  if (!response.ok) {
    console.error(`users service answered ${response.status}`);
    throw new ApiError(503, 'users service unavailable');
  }
}

module.exports = { assertUserExists };
