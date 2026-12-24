// Logging, the same as in reviews and notifications (see "Logging" in docs/CONVENTIONS.md).
// Every line goes to stdout. With RABBITMQ_URL set it also goes to RabbitMQ. In the cloud (Render)
// there is no RabbitMQ, so RABBITMQ_URL is left empty and Render shows the lines under "Logs".
//   - nothing here is awaited by the routes
//   - if RabbitMQ is down the line is only printed and kept in a small buffer, sent when it is back
const amqp = require('amqplib');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');

const SERVICE = 'heartbeat-service';
const EXCHANGE = 'cinemago-logs';
const QUEUE = 'cinemago-logs-queue';
const ROUTING_KEY = 'log';
const RECONNECT_MS = 5000;
const CONNECT_TIMEOUT_MS = 3000; // amqplib has no timeout of its own
const MAX_BUFFER = 500; // the oldest line is dropped when full

// correlationId and url of the request that is running right now
const requestStore = new AsyncLocalStorage();
let connection = null;
let channel = null;
let connecting = false;
let stopped = false;
let timer = null;
const buffer = []; // lines that could not be sent yet

// Prints one line on stdout only (used for RabbitMQ problems, to not loop)
function printLine(entry) {
  const time = entry.timestamp.replace('T', ' ').replace('Z', '').replace('.', ',');
  console.log(`${time} ${entry.level} ${entry.url} Correlation: ${entry.correlationId} [${SERVICE}] - ${entry.message}`);
}

function lostConnection() {
  channel = null;
  connection = null;
}

// Connects, makes sure the exchange, queue and binding exist, then sends what is in the buffer.
async function connect() {
  if (connecting || stopped || channel) return;
  connecting = true;
  try {
    const pending = amqp.connect(process.env.RABBITMQ_URL);
    let timeout;
    const newConnection = await Promise.race([
      pending,
      new Promise((resolve, reject) => { timeout = setTimeout(() => reject(new Error('connection timed out')), CONNECT_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timeout));
    // A late connection after a timeout would be a leak, so it is closed
    pending.then((late) => { if (late !== newConnection) late.close().catch(() => {}); }, () => {});

    newConnection.on('error', () => {}); // 'close' follows and handles it
    newConnection.on('close', () => { if (connection === newConnection) { lostConnection(); if (!stopped) warnStdout('lost connection to RabbitMQ, will try again'); } });
    const newChannel = await newConnection.createChannel();
    newChannel.on('error', () => {});
    newChannel.on('close', () => { if (channel === newChannel) channel = null; });
    await newChannel.assertExchange(EXCHANGE, 'direct', { durable: true });
    await newChannel.assertQueue(QUEUE, { durable: true });
    await newChannel.bindQueue(QUEUE, EXCHANGE, ROUTING_KEY);
    connection = newConnection;
    channel = newChannel;
    log('INFO', 'connected to RabbitMQ', { correlationId: '-', url: '-' });
    flush();
  } catch (error) {
    warnStdout(`could not connect to RabbitMQ: ${error.message}`);
  } finally {
    connecting = false;
  }
}

function warnStdout(message) {
  printLine({ timestamp: new Date().toISOString(), level: 'WARN', url: '-', correlationId: '-', message });
}

// Tries to publish one entry. Returns false when it could not be sent.
function publish(entry) {
  if (!channel) return false;
  try {
    channel.publish(EXCHANGE, ROUTING_KEY, Buffer.from(JSON.stringify(entry)), { contentType: 'application/json', persistent: true });
    return true;
  } catch {
    return false;
  }
}

function flush() {
  while (buffer.length > 0) {
    if (!publish(buffer[0])) return;
    buffer.shift();
  }
}

function log(level, message, context = requestStore.getStore()) {
  try {
    const { correlationId, url } = context || { correlationId: '-', url: '-' };
    const entry = { timestamp: new Date().toISOString(), level, url, correlationId, service: SERVICE, message };
    printLine(entry);
    if (!process.env.RABBITMQ_URL) return;
    flush(); // older lines first
    if (buffer.length > 0 || !publish(entry)) {
      buffer.push(entry);
      if (buffer.length > MAX_BUFFER) buffer.shift();
    }
  } catch {
    // logging must never throw
  }
}

// Starts the connection and the reconnect timer. Called once from server.js.
function start() {
  if (!process.env.RABBITMQ_URL) {
    warnStdout('RABBITMQ_URL is not set, logs only go to stdout');
    return;
  }
  connect();
  timer = setInterval(() => { if (!channel) connect(); }, RECONNECT_MS);
  timer.unref(); // does not keep the process alive
}

// Sends what is left and closes the connection (on shutdown)
async function stop() {
  stopped = true;
  clearInterval(timer);
  try {
    flush();
    if (connection) await connection.close();
  } catch {
    // already closed
  }
}

// An id from the caller is used only if it looks harmless (it ends up in every log line)
function readCorrelationId(req) {
  const value = (req.get('X-Correlation-Id') || '').trim();
  return /^[A-Za-z0-9._:-]{1,100}$/.test(value) ? value : crypto.randomUUID();
}

// app.use(requestLogger) before everything else: takes or makes the correlation id,
// returns it in the response header and logs the request when it is finished.
function requestLogger(req, res, next) {
  const correlationId = readCorrelationId(req);
  req.correlationId = correlationId;
  // Traefik removes /api but sends X-Forwarded-Prefix, so the url looks like the one the browser called
  const url = `${req.get('X-Forwarded-Proto') || req.protocol}://${req.get('host')}${req.get('X-Forwarded-Prefix') || ''}${req.originalUrl}`;
  const started = Date.now();
  // /health is called every few seconds, the status page and the docs are only for people.
  // Read now, because the path changes inside mounted routes like /docs
  const { path } = req;
  const quiet = path === '/health' || path === '/' || path.startsWith('/docs') || path.startsWith('/openapi.');
  res.set('X-Correlation-Id', correlationId);
  res.on('finish', () => {
    if (quiet) return;
    const level = res.statusCode >= 500 ? 'ERROR' : res.statusCode >= 400 ? 'WARN' : 'INFO';
    log(level, `${req.method} ${path} ${res.statusCode} in ${Date.now() - started} ms`, { correlationId, url });
  });
  requestStore.run({ correlationId, url }, next);
}

// For calls to other services: fetch(url, { headers: { 'X-Correlation-Id': correlationId() } })
function correlationId() {
  return requestStore.getStore()?.correlationId || crypto.randomUUID();
}

module.exports = {
  info: (message) => log('INFO', message),
  warn: (message) => log('WARN', message),
  error: (message) => log('ERROR', message),
  requestLogger,
  correlationId,
  start,
  stop,
  SERVICE,
};
