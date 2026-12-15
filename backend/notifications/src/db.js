// Database: the connection pool and the table setup.
const { Pool } = require('pg');
const logger = require('./logger');

// One pool for the whole service. It keeps at most 5 open connections and
// reuses them, so we do not open a new connection for every request.
const pool = new Pool({
  connectionString: process.env.DB_URL,
  max: 5,
});

// The database container can start slower than this service, so we retry.
async function waitForDb(tries = 30) {
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (error) {
      logger.warn(`waiting for the database (${attempt}/${tries}): ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
  throw new Error('database is not reachable');
}

// Tables and indexes are only created when they are missing.
// After a changed table run `.\dev.ps1 reset` (see docs/CONVENTIONS.md).
async function initDb() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS notifications (
      id         SERIAL PRIMARY KEY,
      user_id    UUID NOT NULL,
      title      VARCHAR(100) NOT NULL,
      message    VARCHAR(1000) NOT NULL,
      type       VARCHAR(30) NOT NULL DEFAULT 'info',
      is_read    BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
  // We always search by user, so this index makes those lists fast
  await pool.query('CREATE INDEX IF NOT EXISTS idx_notifications_user_id ON notifications (user_id)');
}

module.exports = { pool, waitForDb, initDb };
