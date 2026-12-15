// Connection to RabbitMQ, only used to send log messages (see logger.js).
// Names and settings are the same in every CinemaGo service, see "Logging" in docs/CONVENTIONS.md.
//
// Rules from the conventions:
// - keep ONE connection and ONE channel for the whole service
// - sending a log must never break or slow down a request
// - if RabbitMQ is down, logs only go to stdout and we try to connect again later

const amqp = require('amqplib');

const EXCHANGE = 'cinemago-logs'; // type direct, durable
const QUEUE = 'cinemago-logs-queue'; // durable, the logs service reads from it
const ROUTING_KEY = 'log';
const RETRY_MS = 5000; // try to connect again every 5 seconds
const CONNECT_TIMEOUT_MS = 5000; // do not wait forever for a stopped container

let connection = null;
let channel = null; // null = not connected, logs only go to stdout
let connecting = false;
let stopped = false;
let retryTimer = null;
let reportedDown = false; // so "RabbitMQ is not reachable" is logged once, not every 5 s
let report = () => {}; // function (level, message) given by logger.js, used for our own status messages

// Connects, then makes sure the exchange, the queue and the binding exist.
// Every service does this, so it does not matter who starts first.
async function connect() {
  if (connecting || channel || stopped) return;
  connecting = true;
  try {
    const newConnection = await amqp.connect(process.env.RABBITMQ_URL, { timeout: CONNECT_TIMEOUT_MS });
    // Without an 'error' listener a broken connection would crash the whole service.
    // The 'close' event comes right after, that is where we clean up.
    newConnection.on('error', () => {});
    newConnection.on('close', () => {
      if (connection === newConnection) {
        connection = null;
        channel = null;
        if (!stopped) report('WARN', 'lost the connection to RabbitMQ, logs only go to stdout until it is back');
      }
    });

    const newChannel = await newConnection.createChannel();
    newChannel.on('error', () => {});
    // If only the channel closes, close the connection too, so the next try starts clean
    newChannel.on('close', () => {
      if (channel === newChannel) {
        channel = null;
        newConnection.close().catch(() => {});
      }
    });

    await newChannel.assertExchange(EXCHANGE, 'direct', { durable: true });
    await newChannel.assertQueue(QUEUE, { durable: true });
    await newChannel.bindQueue(QUEUE, EXCHANGE, ROUTING_KEY);

    connection = newConnection;
    channel = newChannel;
    reportedDown = false;
    report('INFO', `connected to RabbitMQ, logs go to exchange ${EXCHANGE}`);
  } catch (error) {
    if (!reportedDown) {
      reportedDown = true;
      report('WARN', `could not connect to RabbitMQ (${error.message}), trying again every ${RETRY_MS / 1000} s`);
    }
  } finally {
    connecting = false;
  }
}

// Called once by server.js on start. reportStatus(level, message) writes our own status logs.
function startRabbit(reportStatus) {
  report = reportStatus;
  if (!process.env.RABBITMQ_URL) {
    report('WARN', 'RABBITMQ_URL is not set, logs only go to stdout');
    return;
  }
  connect();
  // Try again in the background whenever we are not connected.
  // unref() = this timer alone does not keep Node running.
  retryTimer = setInterval(() => {
    if (!channel) connect();
  }, RETRY_MS);
  retryTimer.unref();
}

// Sends one log (a plain object) as JSON. Returns at once, never throws.
function publishLog(entry) {
  if (!channel) return; // not connected: the log is already on stdout
  try {
    channel.publish(EXCHANGE, ROUTING_KEY, Buffer.from(JSON.stringify(entry)), {
      contentType: 'application/json',
      persistent: true, // RabbitMQ saves the message to disk
    });
  } catch {
    // The connection broke in the meantime: the log is still on stdout
  }
}

// Called on shutdown: closing the channel first sends the logs that are still waiting
async function stopRabbit() {
  stopped = true;
  clearInterval(retryTimer);
  const oldChannel = channel;
  const oldConnection = connection;
  channel = null;
  connection = null;
  try {
    if (oldChannel) await oldChannel.close();
  } catch { /* already closed */ }
  try {
    if (oldConnection) await oldConnection.close();
  } catch { /* already closed */ }
}

module.exports = { startRabbit, publishLog, stopRabbit, EXCHANGE, ROUTING_KEY };
