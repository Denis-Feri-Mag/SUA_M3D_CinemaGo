// The logger of the heartbeat service, the same line format as "Logging" in docs/CONVENTIONS.md:
//   <timestamp> <LEVEL> <url> Correlation: <id> [heartbeat-service] - <message>
//   2026-12-23 10:30:00,123 INFO https://xxx.onrender.com/heartbeat Correlation: 4f1c2b1e-... [heartbeat-service] - POST /heartbeat 201 in 4 ms
//
// This service runs in the cloud (Render), so it does NOT send logs to our local RabbitMQ.
// The logs are only on stdout, Render shows them under "Logs".
//
// requestLogger runs every request inside requestContext.run({ correlationId, url }, ...).
// AsyncLocalStorage then gives back that object anywhere in the same request, also after "await".
// Outside a request (like startup) the url and the id are "-".

const crypto = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');

const SERVICE = 'heartbeat-service';
const HEADER = 'X-Correlation-Id';
const NO_CONTEXT = { correlationId: '-', url: '-' };

// Letters, digits and . _ : - only, at most 100 characters, so nobody can break our log lines
const VALID_ID = /^[A-Za-z0-9._:-]{1,100}$/;

const requestContext = new AsyncLocalStorage();

// 2026-12-23T10:30:00.123Z -> 2026-12-23 10:30:00,123 (UTC, milliseconds after a comma)
function formatTime(date) {
  return date.toISOString().replace('T', ' ').replace('Z', '').replace('.', ',');
}

function log(level, message, context = requestContext.getStore() || NO_CONTEXT) {
  const { correlationId, url } = context;
  console.log(`${formatTime(new Date())} ${level} ${url} Correlation: ${correlationId} [${SERVICE}] - ${message}`);
}

// /health is called by Render every few seconds and /docs, /openapi.* and the status page
// are only for people, logging them would only fill the logs (they still get a correlation id)
function isQuietPath(path) {
  return path === '/health' || path === '/' || path.startsWith('/docs') || path.startsWith('/openapi.');
}

// Express middleware: correlation id + one log line per request ("POST /heartbeat 201 in 4 ms").
// 5xx = ERROR, 4xx = WARN, the rest INFO.
function requestLogger(req, res, next) {
  const incoming = (req.get(HEADER) || '').trim();
  const correlationId = VALID_ID.test(incoming) ? incoming : crypto.randomUUID();
  // Render is a proxy in front of us, it tells us the real protocol in X-Forwarded-Proto
  const protocol = req.get('X-Forwarded-Proto') || req.protocol;
  const url = `${protocol}://${req.get('host')}${req.originalUrl}`;
  const context = { correlationId, url };
  const { method, path } = req;
  const started = Date.now();

  res.set(HEADER, correlationId);
  res.on('finish', () => {
    if (isQuietPath(path)) return;
    const status = res.statusCode;
    const level = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO';
    log(level, `${method} ${path} ${status} in ${Date.now() - started} ms`, context);
  });

  requestContext.run(context, next);
}

module.exports = {
  info: (message) => log('INFO', message),
  warn: (message) => log('WARN', message),
  error: (message) => log('ERROR', message),
  requestLogger,
  SERVICE,
};
