// Builds the Express app: middleware, docs, routes and error handling.
// server.js starts it, the tests call it over HTTP.

const fs = require('fs');
const path = require('path');
const express = require('express');
const yaml = require('js-yaml');
const swaggerUi = require('swagger-ui-express');
const paymentsRouter = require('./routes/payments');
const { HttpError } = require('./helpers');
const logger = require('./logger');
const { correlationMiddleware } = require('./correlation');

// The OpenAPI spec is written once in openapi.yaml and also served as JSON,
// so /openapi.yaml and /openapi.json always say the same thing.
const openapiYaml = fs.readFileSync(path.join(__dirname, '..', 'openapi.yaml'), 'utf8');
const openapiSpec = yaml.load(openapiYaml);

function createApp() {
  const app = express();

  // Do not tell everyone that we use Express
  app.disable('x-powered-by');

  // First of all: correlation id and request logs, so every request below has them
  // (also bad JSON bodies and unknown paths)
  app.use(correlationMiddleware);

  // Read JSON bodies, at most 10 kB
  app.use(express.json({ limit: '10kb' }));

  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  // API docs
  app.get('/openapi.json', (req, res) => res.json(openapiSpec));
  app.get('/openapi.yaml', (req, res) => res.type('application/yaml').send(openapiYaml));
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(openapiSpec));

  app.use('/payments', paymentsRouter);

  // No route matched
  app.use((req, res) => {
    res.status(404).json({ error: 'not found' });
  });

  // Every error ends here. Express knows this is the error handler because it has 4 parameters.
  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (error instanceof HttpError) {
      return res.status(error.status).json({ error: error.message, ...error.extra });
    }
    // Errors from express.json()
    if (error.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'invalid json' });
    }
    if (error.type === 'entity.too.large') {
      return res.status(413).json({ error: 'body is too large' });
    }
    // 23505 = PostgreSQL "unique violation", the only unique rule is one paid payment per reservation
    if (error.code === '23505') {
      logger.warn('reservation already paid (caught by the database unique rule)');
      return res.status(409).json({ error: 'reservation already paid' });
    }
    // Anything else is a bug or a database problem: log only the message as ERROR
    // (no stack trace, no request body) and do not show any details to the client
    logger.error(`unexpected error in ${req.method} ${req.path}: ${error.message}`);
    return res.status(500).json({ error: 'internal error' });
  });

  return app;
}

module.exports = { createApp };
