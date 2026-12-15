// Express middleware for the correlation id and the request logs, see "Logging" in docs/CONVENTIONS.md.
//
// For every request it:
// 1. reads the X-Correlation-Id header, or makes a new UUID if it is missing (or looks wrong)
// 2. keeps it on req.correlationId and sends it back in the X-Correlation-Id response header
// 3. runs the rest of the request inside logger.requestContext, so every log line
//    of this request (and every call to another service) has the same id
// 4. logs "GET /screenings/3 called" at the start and "GET /screenings/3 200 in 4 ms" at the end
//    (5xx = ERROR, 4xx = WARN, the rest INFO)

const crypto = require('node:crypto');
const logger = require('./logger');

const HEADER = 'X-Correlation-Id';

// Letters, digits and . _ : - only, at most 100 characters, so nobody can break our log lines
const VALID_ID = /^[A-Za-z0-9._:-]{1,100}$/;

// /health is called by Docker every few seconds and /docs and /openapi.* are only the API docs,
// logging them would only fill the logs (they still get a correlation id)
function isQuietPath(path) {
  return path === '/health' || path.startsWith('/docs') || path.startsWith('/openapi.');
}

function correlationMiddleware(req, res, next) {
  const incoming = (req.get(HEADER) || '').trim();
  const correlationId = VALID_ID.test(incoming) ? incoming : crypto.randomUUID();

  // The full url like the caller sees it. Traefik removes /api from the path,
  // but tells us in X-Forwarded-Prefix, so we put it back.
  const protocol = req.get('X-Forwarded-Proto') || req.protocol;
  const prefix = req.get('X-Forwarded-Prefix') || '';
  const url = `${protocol}://${req.get('host')}${prefix}${req.originalUrl}`;

  req.correlationId = correlationId;
  res.set(HEADER, correlationId);

  const context = { correlationId, url };
  // Remember method and path now: inside a router Express shortens req.path
  // ("/screenings/3" becomes "/3"), and the answer is sent from there
  const { method, path } = req;
  const quiet = isQuietPath(path);
  const started = Date.now();

  // 'finish' = the answer was sent. This callback runs outside of the request context,
  // so we give the context to logger.log ourselves.
  res.on('finish', () => {
    if (quiet) return;
    const status = res.statusCode;
    const level = status >= 500 ? 'ERROR' : status >= 400 ? 'WARN' : 'INFO';
    logger.log(level, `${method} ${path} ${status} in ${Date.now() - started} ms`, context);
  });

  // Everything after this (body parsing, routes, error handler) runs inside the context
  logger.requestContext.run(context, () => {
    if (!quiet) logger.info(`${method} ${path} called`);
    next();
  });
}

module.exports = { correlationMiddleware, HEADER };
