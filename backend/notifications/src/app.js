// Express setup: JSON body, /health, Swagger, the routes and the error answers.
const fs = require('fs');
const path = require('path');
const express = require('express');
const yaml = require('js-yaml');
const swaggerUi = require('swagger-ui-express');
const notificationRoutes = require('./routes/notifications');
const { ApiError } = require('./helpers');
const logger = require('./logger');

const app = express();
app.disable('x-powered-by');
// First of all: correlation id and the request log line
app.use(logger.requestLogger);
app.use(express.json({ limit: '20kb' }));

// openapi.yaml is the one place where the API is described.
// We read it once and serve it as JSON and in Swagger UI.
const spec = yaml.load(fs.readFileSync(path.join(__dirname, '..', 'openapi.yaml'), 'utf8'));

// Used by the Docker healthcheck
app.get('/health', (req, res) => res.json({ status: 'ok' }));

app.get('/openapi.json', (req, res) => res.json(spec));
// The spec is passed in directly, so Swagger UI needs no extra request and works behind /api/notifications
app.use('/docs', swaggerUi.serve, swaggerUi.setup(spec));

app.use(notificationRoutes);

// Unknown path
app.use((req, res) => res.status(404).json({ error: 'not found' }));

// All errors end here and become { "error": "..." }
app.use((error, req, res, next) => {
  if (error instanceof ApiError) {
    // 4xx: the caller sent something wrong (validation, not found, forbidden). 5xx from a failed call to another service.
    (error.status >= 500 ? logger.error : logger.warn)(`rejected: ${error.status} ${error.message}`);
    return res.status(error.status).json({ error: error.message });
  }
  if (error.type === 'entity.parse.failed') {
    logger.warn('rejected: body is not valid json');
    return res.status(400).json({ error: 'body is not valid json' });
  }
  if (error.type === 'entity.too.large') {
    logger.warn('rejected: body is too large');
    return res.status(413).json({ error: 'body is too large' });
  }
  logger.error(`unexpected error: ${error.stack || error}`.replace(/\s*\n\s*/g, ' | ')); // details only in the log, never to the client
  res.status(500).json({ error: 'internal error' });
});

module.exports = app;
