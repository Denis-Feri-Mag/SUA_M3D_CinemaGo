// Start of the service: wait for the database, create the tables, listen.
// Locally the settings come from backend/notifications/.env (inside Docker compose sets them).
try {
  process.loadEnvFile();
} catch {
  // no .env file, the variables are already set
}

const app = require('./app');
const { pool, waitForDb, initDb } = require('./db');

const port = Number(process.env.PORT) || 8080;

async function main() {
  await waitForDb();
  await initDb();
  const server = app.listen(port, () => console.log(`notifications listening on port ${port}`));

  // docker stop sends SIGTERM: finish open requests, close the database connections
  process.on('SIGTERM', () => server.close(() => pool.end().then(() => process.exit(0))));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
