// The logger of the screenings service, see "Logging" in docs/CONVENTIONS.md.
//
// Every log is written to stdout as one line:
//   <timestamp> <LEVEL> <url> Correlation: <id> [screenings-service] - <message>
//   2026-12-09 10:30:00,123 INFO http://localhost:8080/api/screenings/3 Correlation: 4f1c2b1e-... [screenings-service] - GET /screenings/3 200 in 4 ms
// and the same log is sent to RabbitMQ as JSON (see rabbit.js).
//
// How does the logger know the url and correlation id of the request?
// correlation.js runs every request inside requestContext.run({ correlationId, url }, ...).
// AsyncLocalStorage then gives back that object anywhere in the same request,
// also after "await", so we do not have to pass req to every function.
// Outside a request (like startup) the url and the id are "-".

const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { publishLog } = require('./rabbit');

const SERVICE = 'screenings-service';
const LEVELS = ['INFO', 'WARN', 'ERROR'];
const NO_CONTEXT = { correlationId: '-', url: '-' };

const requestContext = new AsyncLocalStorage();

// 2026-12-09T10:30:00.123Z -> 2026-12-09 10:30:00,123 (UTC, milliseconds after a comma)
function formatTime(date) {
  return date.toISOString().replace('T', ' ').replace('Z', '').replace('.', ',');
}

// Writes one log. context is only given when we are not inside the request any more
// (the "request finished" log in correlation.js), otherwise it comes from requestContext.
function log(level, message, context = requestContext.getStore() || NO_CONTEXT) {
  if (!LEVELS.includes(level)) level = 'INFO';
  const now = new Date();
  const { correlationId, url } = context;

  // 1. stdout, one line
  console.log(`${formatTime(now)} ${level} ${url} Correlation: ${correlationId} [${SERVICE}] - ${message}`);

  // 2. RabbitMQ, the same log as JSON (sent in the background, never throws)
  publishLog({ timestamp: now.toISOString(), level, url, correlationId, service: SERVICE, message });
}

// The correlation id of the current request, sent on every call to another service.
// Outside a request we make a new one, so the other service still gets an id.
function currentCorrelationId() {
  const context = requestContext.getStore();
  return context ? context.correlationId : crypto.randomUUID();
}

module.exports = {
  info: (message) => log('INFO', message),
  warn: (message) => log('WARN', message),
  error: (message) => log('ERROR', message),
  log,
  requestContext,
  currentCorrelationId,
  SERVICE,
};
