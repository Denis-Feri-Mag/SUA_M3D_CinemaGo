// Starts the payments service: waits for the database, creates the tables, then listens.

const { createApp } = require('./app');
const { pool, waitForDatabase, createTables } = require('./db');

// In Docker every service listens on 8080, locally .env sets 8085
const PORT = Number(process.env.PORT) || 8080;

async function start() {
  if (!process.env.DB_URL) {
    throw new Error('DB_URL is not set');
  }
  if (!process.env.NOTIFICATIONS_URL) {
    throw new Error('NOTIFICATIONS_URL is not set');
  }

  await waitForDatabase();
  await createTables();

  const server = createApp().listen(PORT, () => {
    console.log(`payments service listening on port ${PORT}`);
  });

  // Docker sends SIGTERM on "docker compose down", Ctrl+C sends SIGINT.
  // We stop taking new requests, finish the open ones, then close the database pool.
  function shutdown(signal) {
    console.log(`${signal} received, shutting down`);
    server.close(async () => {
      await pool.end();
      process.exit(0);
    });
    // If something hangs, stop anyway after 10 s
    setTimeout(() => process.exit(1), 10000).unref();
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

start().catch((error) => {
  console.error('could not start:', error.message);
  process.exit(1);
});
