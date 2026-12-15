// One place for every call to another service, so all of them:
// - send X-Correlation-Id with the id of the current request (the other service logs the same id)
// - stop after a timeout
// - are logged before ("Calling notifications POST http://notifications:8080/notifications") and after
//   ("POST http://notifications:8080/notifications answered 201 in 12 ms"), see "What to log" in docs/CONVENTIONS.md
//
// Levels of the "after" log: 2xx/3xx INFO, 4xx WARN, 5xx and no answer at all ERROR.

const logger = require('../logger');
const { HEADER } = require('../correlation');

const DEFAULT_TIMEOUT_MS = 3000;

// serviceName: only for the log, like "notifications"
// options: method, headers, body (a JS object, sent as JSON), timeoutMs
// Returns { status, ok, text }. Throws the fetch error if there was no answer (down or timeout).
async function callService(serviceName, url, options = {}) {
  const method = options.method || 'GET';
  const headers = { ...options.headers, [HEADER]: logger.currentCorrelationId() };
  let body;
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  logger.info(`Calling ${serviceName} ${method} ${url}`);
  const started = Date.now();
  try {
    // fetch is built into Node 22, AbortSignal.timeout stops the call after the timeout
    const response = await fetch(url, {
      method,
      headers,
      body,
      signal: AbortSignal.timeout(options.timeoutMs || DEFAULT_TIMEOUT_MS),
    });
    // Reading the body also frees the connection
    const text = await response.text().catch(() => '');
    const level = response.status >= 500 ? 'ERROR' : response.status >= 400 ? 'WARN' : 'INFO';
    logger.log(level, `${method} ${url} answered ${response.status} in ${Date.now() - started} ms`);
    return { status: response.status, ok: response.ok, text };
  } catch (error) {
    // TimeoutError = no answer in time, anything else = could not connect
    const reason = error.name === 'TimeoutError' ? 'timeout' : error.cause?.code || error.message;
    logger.error(`${method} ${url} failed after ${Date.now() - started} ms: ${reason}`);
    throw error;
  }
}

module.exports = { callService };
