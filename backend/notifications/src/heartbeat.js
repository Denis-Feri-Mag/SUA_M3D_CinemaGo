// Sends heartbeats to the heartbeat services in the cloud (Naloga 5).
// Works the same way as in payments and screenings (Matea) and in the Rust services (Denis):
// - every HEARTBEAT_URL_* that is set gets a POST <url>/heartbeat on start and then every 30 seconds
// - the body is { imeStoritve, status, odzivniCasMs }: odzivniCasMs is how long "SELECT 1" on our
//   own database took, status is DOWN when the database does not answer
// - a heartbeat service that is down or answers an error only gives a WARN, this service keeps running

const { pool } = require('./db');
const logger = require('./logger');

const HEARTBEAT_URL_VARIABLES = [
  'HEARTBEAT_URL_DENIS',
  'HEARTBEAT_URL_MATEA',
  'HEARTBEAT_URL_MILA',
  'HEARTBEAT_URL_MARIJA',
];

const SEND_EVERY_MS = 30000;
// Long timeout like Denis's: a free cloud service can be asleep and needs some time to wake up
const TIMEOUT_MS = 60000;

let timer = null;
let stopped = false;
// Stops a heartbeat call that is still waiting when the service shuts down
const shutdownController = new AbortController();

// The urls that are set, without empty ones and without a slash at the end
function readHeartbeatUrls() {
  return HEARTBEAT_URL_VARIABLES
    .map((name) => (process.env[name] || '').trim().replace(/\/+$/, ''))
    .filter((url) => url !== '');
}

async function sendHeartbeat(heartbeatUrls) {
  // Simple self check: ask the database, the time it takes is the response time
  const started = performance.now();
  let databaseAnswers = true;
  try {
    await pool.query('SELECT 1');
  } catch {
    databaseAnswers = false;
  }
  const body = JSON.stringify({
    imeStoritve: logger.SERVICE,
    status: databaseAnswers ? 'UP' : 'DOWN',
    odzivniCasMs: Math.round(performance.now() - started),
  });

  // One after the other, like Denis's services
  for (const heartbeatUrl of heartbeatUrls) {
    if (stopped) return;
    const url = `${heartbeatUrl}/heartbeat`;
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.any([shutdownController.signal, AbortSignal.timeout(TIMEOUT_MS)]),
      });
      await response.text().catch(() => ''); // reading the body frees the connection
      if (!response.ok) {
        logger.warn(`heartbeat to ${url} answered ${response.status}`);
      }
    } catch (error) {
      if (stopped) return;
      // TimeoutError = no answer in time, anything else = could not connect
      const reason = error.name === 'TimeoutError' ? 'timeout' : error.cause?.code || error.cause?.message || error.message;
      logger.warn(`could not send heartbeat to ${url}: ${reason}`);
    }
  }
}

// Starts sending in the background. Does nothing when no HEARTBEAT_URL_* is set.
function startHeartbeat() {
  const heartbeatUrls = readHeartbeatUrls();
  if (heartbeatUrls.length === 0) return;
  logger.info(`sending heartbeats to ${heartbeatUrls.length} heartbeat service(s)`);

  // Send, then wait 30 s, then send again (like Denis's loop), so two sends never overlap
  async function loop() {
    await sendHeartbeat(heartbeatUrls);
    if (stopped) return;
    timer = setTimeout(loop, SEND_EVERY_MS);
    timer.unref(); // this timer alone does not keep Node running
  }
  loop();
}

// Called on shutdown, together with closing the database pool and RabbitMQ
function stopHeartbeat() {
  stopped = true;
  clearTimeout(timer);
  shutdownController.abort();
}

module.exports = { startHeartbeat, stopHeartbeat, readHeartbeatUrls };
