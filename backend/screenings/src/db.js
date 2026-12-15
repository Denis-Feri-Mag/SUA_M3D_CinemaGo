// Database connection and table setup.
// One shared pool of connections is reused by every request, so we do not
// open a new connection to PostgreSQL for each request.

const { Pool } = require('pg');
const logger = require('./logger');

const pool = new Pool({
  connectionString: process.env.DB_URL,
  max: 5, // at most 5 open connections to the database
  idleTimeoutMillis: 30000, // close a connection that was not used for 30 s
  connectionTimeoutMillis: 5000, // give up if no connection is free after 5 s
});

// An idle connection can break (for example the database restarts).
// Without this listener the whole service would crash.
pool.on('error', (error) => {
  logger.error(`database connection error: ${error.message}`);
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// In Docker the database can start slower than this service,
// so we try "SELECT 1" up to 15 times, every 2 seconds.
async function waitForDatabase() {
  for (let attempt = 1; attempt <= 15; attempt++) {
    try {
      await pool.query('SELECT 1');
      logger.info('database is ready');
      return;
    } catch (error) {
      logger.warn(`database not ready (attempt ${attempt}/15): ${error.message}`);
      await sleep(2000);
    }
  }
  throw new Error('database is not reachable');
}

// Creates the tables and indexes only if they do not exist yet.
// After changing a table run ".\dev.ps1 reset" (it deletes the databases).
async function createTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS screenings (
      id            SERIAL PRIMARY KEY,
      movie_id      INT NOT NULL,
      hall          VARCHAR(50) NOT NULL,
      starts_at     TIMESTAMPTZ NOT NULL,
      price         NUMERIC(6, 2) NOT NULL CHECK (price >= 0),
      seat_rows     INT NOT NULL CHECK (seat_rows BETWEEN 1 AND 26),
      seats_per_row INT NOT NULL CHECK (seats_per_row BETWEEN 1 AND 50),
      created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
    );

    -- Fast search of the screenings of one movie (GET /screenings?movieId=)
    CREATE INDEX IF NOT EXISTS screenings_movie_id_idx ON screenings (movie_id);

    CREATE TABLE IF NOT EXISTS bookings (
      id             SERIAL PRIMARY KEY,
      screening_id   INT NOT NULL REFERENCES screenings (id) ON DELETE CASCADE,
      reservation_id INT NOT NULL,
      seat_row       INT NOT NULL CHECK (seat_row >= 1),
      seat_number    INT NOT NULL CHECK (seat_number >= 1),
      -- The database itself makes sure one seat is booked only once per screening
      UNIQUE (screening_id, seat_row, seat_number)
    );

    -- Fast search of the seats of one reservation in one screening
    CREATE INDEX IF NOT EXISTS bookings_screening_reservation_idx
      ON bookings (screening_id, reservation_id);
  `);
  logger.info('tables are ready');
}

// Runs work() inside a transaction: either all its queries are saved or none.
// work() gets its own connection (client), all queries of the transaction must use it.
async function withTransaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release(); // give the connection back to the pool
  }
}

module.exports = { pool, waitForDatabase, createTables, withTransaction };
