// Helpers for the logging tests in api-test.js (Naloga 4). Plain Node + amqplib.
//
// - collectLines: keeps the stdout lines of the service we started
// - startLogListener: a temporary queue bound to the exchange cinemago-logs with routing key log,
//   so we get a copy of every log the services send (the real cinemago-logs-queue of the
//   logs service is not touched, a direct exchange gives each bound queue its own copy)
// - checkLine / checkEntry: the format from "Logging" in docs/CONVENTIONS.md

const assert = require('node:assert/strict');

const EXCHANGE = 'cinemago-logs';
const ROUTING_KEY = 'log';

// <timestamp> <LEVEL> <url> Correlation: <id> [<service>] - <message>
// 2026-12-09 10:30:00,123 INFO http://localhost:8080/api/users/me Correlation: 4f1c... [users-service] - GET /users/me 200 in 12 ms
const LINE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}) (INFO|WARN|ERROR) (\S+) Correlation: (\S+) \[([a-z]+-service)\] - (.+)$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Copies the stream to our stdout and keeps every full line in "lines"
function collectLines(stream, lines) {
  let rest = '';
  stream.on('data', (chunk) => {
    process.stdout.write(chunk);
    const parts = (rest + chunk.toString()).split('\n');
    rest = parts.pop();
    lines.push(...parts.map((line) => line.replace(/\r$/, '')));
  });
}

// Waits until check() returns something truthy (checked every 100 ms), returns it
async function waitFor(check, what, timeoutMs = 10000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const result = await check();
    if (result) return result;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

// Binds a temporary queue (deleted when we disconnect) and collects every log message
async function startLogListener(url) {
  const amqp = require('amqplib');
  const connection = await amqp.connect(url);
  const channel = await connection.createChannel();
  await channel.assertExchange(EXCHANGE, 'direct', { durable: true });
  const { queue } = await channel.assertQueue('', { exclusive: true, autoDelete: true });
  await channel.bindQueue(queue, EXCHANGE, ROUTING_KEY);

  const messages = [];
  await channel.consume(queue, (message) => {
    if (!message) return;
    messages.push({ entry: JSON.parse(message.content.toString()), properties: message.properties });
  }, { noAck: true });

  return {
    messages,
    // the log entries (the JSON objects) of one correlation id
    entriesFor: (correlationId) => messages.filter((m) => m.entry.correlationId === correlationId),
    close: () => connection.close(),
  };
}

// One stdout line: right format, service, and (if given) correlation id
function checkLine(line, service, correlationId) {
  const match = LINE.exec(line);
  assert.ok(match, `log line has the wrong format: ${line}`);
  assert.equal(match[5], service);
  if (correlationId) assert.equal(match[4], correlationId);
  return { level: match[2], url: match[3], message: match[6] };
}

// One RabbitMQ message: exactly the JSON fields of the conventions, persistent, application/json
function checkEntry({ entry, properties }, service, correlationId) {
  assert.deepEqual(Object.keys(entry).sort(), ['correlationId', 'level', 'message', 'service', 'timestamp', 'url']);
  assert.match(entry.timestamp, ISO_TIME);
  assert.ok(['INFO', 'WARN', 'ERROR'].includes(entry.level), `level ${entry.level}`);
  assert.match(entry.url, /^https?:\/\/\S+$/);
  assert.equal(entry.service, service);
  assert.equal(entry.correlationId, correlationId);
  assert.equal(properties.contentType, 'application/json');
  assert.equal(properties.deliveryMode, 2, 'persistent message');
  // The same log as a stdout line must match the line format too
  const time = entry.timestamp.replace('T', ' ').replace('Z', '').replace('.', ',');
  checkLine(`${time} ${entry.level} ${entry.url} Correlation: ${entry.correlationId} [${entry.service}] - ${entry.message}`, service, correlationId);
}

module.exports = { collectLines, waitFor, startLogListener, checkLine, checkEntry, UUID, sleep };
