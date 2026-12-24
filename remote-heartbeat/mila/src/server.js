// Starts the heartbeat service: reads the settings, waits for the database,
// creates the table, then listens.

const { createApp } = require('./app');
const db = require('./db');
const logger = require('./logger');

// Locally the settings can come from .env in the service folder (Render and compose set them)
try {
  process.loadEnvFile();
} catch {
  // no .env file, the variables are already set
}

// Render sets PORT itself, locally .env sets 8092
const PORT = Number(process.env.PORT) || 8080;

// A service is DOWN when its last heartbeat is older than this (default 60 s)
function readTimeoutSeconds() {
  const value = process.env.HEARTBEAT_TIMEOUT_SECONDS;
  if (value === undefined || value.trim() === '') return 60;
  if (!/^[0-9]+$/.test(value.trim())) {
    throw new Error('HEARTBEAT_TIMEOUT_SECONDS must be a number');
  }
  return Number(value);
}

async function start() {
  logger.start(); // RabbitMQ only when RABBITMQ_URL is set
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is not set');
  }
  const timeoutSeconds = readTimeoutSeconds();

  db.createPool(process.env.DATABASE_URL);
  await db.waitForDatabase();
  await db.createTables();

  const server = createApp({ timeoutSeconds }).listen(PORT, () => {
    logger.info(`heartbeat service listening on port ${PORT}, timeout ${timeoutSeconds} s`);
  });

  // Render and Docker send SIGTERM on a stop or a new deploy, Ctrl+C sends SIGINT.
  // We stop taking new requests, finish the open ones, then close the database pool.
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received, shutting down`);
    server.close(async () => {
      await db.closePool();
      await logger.stop();
      process.exit(0);
    });
    // If something hangs, stop anyway after 10 s
    setTimeout(() => process.exit(1), 10000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((error) => {
  logger.error(`could not start: ${error.message}`);
  logger.stop().finally(() => process.exit(1));
});
