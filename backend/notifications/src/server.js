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

const port = Number(process.env.PORT) || 8080;

async function main() {
  logger.start();
  await waitForDb();
  logger.info('connected to the database');
  await initDb();
  const server = app.listen(port, () => logger.info(`notifications listening on port ${port}`));

  // docker stop sends SIGTERM: finish open requests, close the database connections
  process.on('SIGTERM', () => server.close(() => pool.end().then(() => logger.stop()).then(() => process.exit(0))));
}

main().catch((error) => {
  logger.error(`could not start: ${error.message}`);
  logger.stop().finally(() => process.exit(1));
});
