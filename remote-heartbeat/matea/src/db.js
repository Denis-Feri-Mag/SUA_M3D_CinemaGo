// Database connection, table setup and every SQL query of the heartbeat service.
// One shared pool of connections is reused by every request.
//
// In the cloud the database is Neon. Its connection string ends with ?sslmode=require,
// which means: only talk to the database over SSL (TLS).

const { Pool } = require('pg');
const logger = require('./logger');

// sslmode values that mean "use SSL"
const SSL_MODES = ['require', 'verify-ca', 'verify-full', 'prefer'];

// Builds the settings for the pool from DATABASE_URL.
// With sslmode=require we take sslmode out of the url and turn SSL on ourselves,
// so pg does not print a warning about how it reads sslmode.
// rejectUnauthorized: true = also check the certificate of the server (Neon has a normal, valid one).
function poolConfig(databaseUrl) {
  const config = {
    max: 5, // at most 5 open connections to the database
    idleTimeoutMillis: 30000, // close a connection that was not used for 30 s
    connectionTimeoutMillis: 10000, // Neon can need a few seconds to wake up
  };
  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid url');
  }
  const sslMode = url.searchParams.get('sslmode');
  if (sslMode && SSL_MODES.includes(sslMode)) {
    url.searchParams.delete('sslmode');
    // Neon also adds channel_binding=require, pg does not need it in the url
    url.searchParams.delete('channel_binding');
    config.ssl = { rejectUnauthorized: true };
  }
  config.connectionString = url.toString();
  return config;
}

let pool = null;

function createPool(databaseUrl) {
  pool = new Pool(poolConfig(databaseUrl));
  // An idle connection can break (for example Neon goes to sleep).
  // Without this listener the whole service would crash.
  pool.on('error', (error) => {
    logger.error(`database connection error: ${error.message}`);
  });
  return pool;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The database can start slower than this service (docker compose, or Neon waking up),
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

// Simple migration, runs on every start: only creates what is missing
async function createTables() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS heartbeats (
      id               SERIAL PRIMARY KEY,
      service_name     TEXT NOT NULL,
      status           TEXT NOT NULL,
      response_time_ms INTEGER,
      received_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    -- Fast search of the heartbeats of one service, newest first
    CREATE INDEX IF NOT EXISTS heartbeats_service_name ON heartbeats (service_name, received_at);
  `);
  logger.info('tables are ready');
}

async function closePool() {
  if (pool) await pool.end();
}

// Columns of one saved heartbeat
const HEARTBEAT_COLUMNS = 'id, service_name, status, response_time_ms, received_at';

async function insertHeartbeat(serviceName, status, responseTimeMs) {
  const result = await pool.query(
    `INSERT INTO heartbeats (service_name, status, response_time_ms)
     VALUES ($1, $2, $3)
     RETURNING ${HEARTBEAT_COLUMNS}`,
    [serviceName, status, responseTimeMs],
  );
  return result.rows[0];
}

// The newest heartbeat of every service (DISTINCT ON keeps the first row per service),
// with how many heartbeats it sent and how many seconds ago the last one came.
// The seconds are counted by the database, so they use the same clock as received_at.
const LAST_HEARTBEATS = `
  SELECT DISTINCT ON (service_name)
    service_name, status, response_time_ms, received_at,
    COUNT(*) OVER (PARTITION BY service_name)::int AS heartbeat_count,
    FLOOR(EXTRACT(EPOCH FROM (NOW() - received_at)))::int AS seconds_since_last_heartbeat
  FROM heartbeats`;

async function getLastHeartbeats() {
  const result = await pool.query(
    `${LAST_HEARTBEATS} ORDER BY service_name, received_at DESC, id DESC`,
  );
  return result.rows;
}

// null when the service never sent a heartbeat
async function getLastHeartbeat(serviceName) {
  const result = await pool.query(
    `${LAST_HEARTBEATS} WHERE service_name = $1 ORDER BY service_name, received_at DESC, id DESC`,
    [serviceName],
  );
  return result.rows[0] || null;
}

// Newest first, at most "limit" rows
async function getHistory(serviceName, limit) {
  const result = await pool.query(
    `SELECT ${HEARTBEAT_COLUMNS}
     FROM heartbeats
     WHERE service_name = $1
     ORDER BY received_at DESC, id DESC
     LIMIT $2`,
    [serviceName, limit],
  );
  return result.rows;
}

module.exports = {
  poolConfig,
  createPool,
  waitForDatabase,
  createTables,
  closePool,
  insertHeartbeat,
  getLastHeartbeats,
  getLastHeartbeat,
  getHistory,
};
