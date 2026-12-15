// Starts the payments service: connects to RabbitMQ for the logs, waits for the database,
// creates the tables, then listens.

const { createApp } = require('./app');
const { pool, waitForDatabase, createTables } = require('./db');
const logger = require('./logger');
const { startRabbit, stopRabbit } = require('./rabbit');

// In Docker every service listens on 8080, locally .env sets 8085
const PORT = Number(process.env.PORT) || 8080;

async function start() {
  // RabbitMQ first, so the startup logs reach it too once it is connected.
  // It connects in the background: the service also starts (and keeps working) without RabbitMQ.
  startRabbit(logger.log);

  if (!process.env.DB_URL) {
    throw new Error('DB_URL is not set');
  }
  if (!process.env.NOTIFICATIONS_URL) {
    throw new Error('NOTIFICATIONS_URL is not set');
  }

  await waitForDatabase();
  await createTables();

  const server = createApp().listen(PORT, () => {
    logger.info(`payments service listening on port ${PORT}`);
  });

  // Docker sends SIGTERM on "docker compose down", Ctrl+C sends SIGINT.
  // We stop taking new requests, finish the open ones, then close the database pool
  // and the RabbitMQ connection (this also sends the last logs).
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`${signal} received, shutting down`);
    server.close(async () => {
      await pool.end();
      await stopRabbit();
      process.exit(0);
    });
    // If something hangs, stop anyway after 10 s
    setTimeout(() => process.exit(1), 10000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch(async (error) => {
  logger.error(`could not start: ${error.message}`);
  await stopRabbit();
  process.exit(1);
});
