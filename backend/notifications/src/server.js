// Start of the service: wait for the database, create the tables, listen.
// Locally the settings come from backend/notifications/.env (inside Docker compose sets them).
try {
  process.loadEnvFile();
} catch {
  // no .env file, the variables are already set
}

const app = require('./app');
const logger = require('./logger');
const { pool, waitForDb, initDb } = require('./db');
const { startHeartbeat, stopHeartbeat } = require('./heartbeat');

const port = Number(process.env.PORT) || 8080;

async function main() {
  logger.start();
  await waitForDb();
  logger.info('connected to the database');
  await initDb();
  // Heartbeats to the heartbeat services in the cloud (Naloga 5), on start and every 30 s.
  // Only to the HEARTBEAT_URL_* that are set, a monitor that is down only gives a WARN.
  startHeartbeat();
  const server = app.listen(port, () => logger.info(`notifications listening on port ${port}`));

  // docker stop sends SIGTERM: finish open requests, close the database connections
  process.on('SIGTERM', () => {
    stopHeartbeat();
    server.close(() => pool.end().then(() => logger.stop()).then(() => process.exit(0)));
  });
}

main().catch((error) => {
  logger.error(`could not start: ${error.message}`);
  logger.stop().finally(() => process.exit(1));
});
