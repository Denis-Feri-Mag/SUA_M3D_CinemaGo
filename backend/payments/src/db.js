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

// Creates the table and indexes only if they do not exist yet.
// After changing a table run ".\dev.ps1 reset" (it deletes the databases).
async function createTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS payments (
      id             SERIAL PRIMARY KEY,
      reservation_id INT NOT NULL,
      user_id        UUID NOT NULL, -- user ids are UUIDs from the users service (no foreign key)
      amount         NUMERIC(8, 2) NOT NULL CHECK (amount > 0),
      method         VARCHAR(10) NOT NULL CHECK (method IN ('card', 'paypal')),
      status         VARCHAR(10) NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'paid', 'failed', 'refunded')),
      card_last4     VARCHAR(4), -- we never store the whole card number
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
      paid_at        TIMESTAMPTZ
    );

    -- Fast search by reservation and by user
    CREATE INDEX IF NOT EXISTS payments_reservation_id_idx ON payments (reservation_id);
    CREATE INDEX IF NOT EXISTS payments_user_id_idx ON payments (user_id);

    -- A reservation can be paid only once: at most one 'paid' row per reservation.
    -- Even two "pay" requests at the same moment cannot both succeed.
    CREATE UNIQUE INDEX IF NOT EXISTS payments_one_paid_per_reservation
      ON payments (reservation_id) WHERE status = 'paid';
  `);
  logger.info('tables are ready');
}

module.exports = { pool, waitForDatabase, createTables };
