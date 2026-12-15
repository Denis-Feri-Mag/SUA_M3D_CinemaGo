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
  // UNIQUE (movie_id, user_id): one review per user and movie, the database enforces it
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reviews (
      id         SERIAL PRIMARY KEY,
      movie_id   INTEGER NOT NULL,
      user_id    UUID NOT NULL,
      rating     SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 5),
      comment    VARCHAR(1000) NOT NULL DEFAULT '',
      likes      INTEGER NOT NULL DEFAULT 0,
      is_hidden  BOOLEAN NOT NULL DEFAULT false,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      UNIQUE (movie_id, user_id)
    )
  `);
  // We always search by movie, so this index makes those lists and the summary fast
  await pool.query('CREATE INDEX IF NOT EXISTS idx_reviews_movie_id ON reviews (movie_id)');
}

module.exports = { pool, waitForDb, initDb };
