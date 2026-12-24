// Builds the Express app: request logs, status page, docs, the 4 calls and error handling.
// server.js starts it, the tests call it over HTTP.

const fs = require('fs');
const path = require('path');
const express = require('express');
const yaml = require('js-yaml');
const swaggerUi = require('swagger-ui-express');
const { createRouter, HttpError } = require('./routes');
const logger = require('./logger');

// The OpenAPI spec is written once in openapi.yaml and also served as JSON,
// so /openapi.yaml and /openapi.json always say the same thing.
const openapiYaml = fs.readFileSync(path.join(__dirname, '..', 'openapi.yaml'), 'utf8');
const openapiSpec = yaml.load(openapiYaml);

// Status page, a copy of Denis's page (remote-heartbeat/denis/static/index.html), like in Matea's service.
// It only calls /status and /status/{serviceName}/history on the same server.
const statusPagePath = path.join(__dirname, '..', 'static', 'index.html');

function createApp({ timeoutSeconds }) {
  const app = express();

  // Do not tell everyone that we use Express
  app.disable('x-powered-by');

  // First of all: correlation id and request logs, so every request below has them
  app.use(logger.requestLogger);

  // Heartbeats are small, at most 16 kB like in Denis's service
  app.use(express.json({ limit: '16kb' }));

  app.get('/', (req, res) => res.sendFile(statusPagePath));
  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  // API docs
  app.get('/openapi.json', (req, res) => res.json(openapiSpec));
  app.get('/openapi.yaml', (req, res) => res.type('application/yaml').send(openapiYaml));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec));

  app.use(createRouter(timeoutSeconds));

  // No route matched
  app.use((req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  // Every error ends here. Express knows this is the error handler because it has 4 parameters.
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (error instanceof HttpError) {
      return res.status(error.status).json({ error: error.message });
    }
    // Errors from express.json(): bad JSON, a body over 16 kB, unknown charset... Denis's service answers 400.
    if (typeof error.type === 'string' && error.status >= 400 && error.status < 500) {
      logger.warn('rejected: 400 invalid request body');
      return res.status(400).json({ error: 'invalid request body' });
    }
    // Express itself: a path with broken %-encoding
    if (error.status === 400) {
      return res.status(400).json({ error: 'invalid request' });
    }
    // Anything else is a database problem or a bug: log only the message, show no details
    logger.error(`unexpected error in ${req.method} ${req.path}: ${error.message}`);
    return res.status(500).json({ error: 'database error' });
  });

  return app;
}

module.exports = { createApp };
