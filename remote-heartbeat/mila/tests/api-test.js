// API test for the heartbeat service. No test framework, only Node itself.
//
// Run:  npm test
//   Starts the service itself on port 18092 with HEARTBEAT_TIMEOUT_SECONDS=2, then calls every endpoint.
//   Needs a database: TEST_DATABASE_URL (or DATABASE_URL), default is the postgres of
//   docker-compose.yml in this folder on localhost:5442 (docker compose up -d heartbeat-db).
//
// Against a running service (like the docker compose one, or Render):
//   $env:BASE_URL="http://localhost:8092"; npm test
//   The "UP becomes DOWN" test then waits for that service's HEARTBEAT_TIMEOUT_SECONDS,
//   so it only runs when this script starts the service itself.

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { poolConfig } = require('../src/db');

const SERVICE_PORT = 18092;
const TIMEOUT_SECONDS = 2;
let baseUrl = process.env.BASE_URL;
let child;
const serviceLines = []; // stdout lines of the service, only when we start it ourselves

// A new service name for every run, so old heartbeats in the database do not matter
const RUN = randomUUID().slice(0, 8);
const SERVICE = `test-service-${RUN}`;
const OTHER = `test-other-${RUN}`;

async function call(method, urlPath, body, headers = {}) {
  const options = { method, headers: { ...headers } };
  if (body !== undefined) {
    options.headers['Content-Type'] = options.headers['Content-Type'] || 'application/json';
    options.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const response = await fetch(baseUrl + urlPath, options);
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, body: json, text, headers: response.headers };
}

function expectStatus(result, status) {
  assert.equal(result.status, status, `expected ${status}, got ${result.status}: ${result.text}`);
}

function expectError(result, status, message) {
  expectStatus(result, status);
  assert.deepEqual(result.body, { error: message });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function startService() {
  const databaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL
    || 'postgres://heartbeat:changeme@localhost:5442/heartbeat';
  child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(SERVICE_PORT),
      DATABASE_URL: databaseUrl,
      HEARTBEAT_TIMEOUT_SECONDS: String(TIMEOUT_SECONDS),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  let rest = '';
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    const lines = (rest + chunk).split('\n');
    rest = lines.pop();
    serviceLines.push(...lines);
  });
  baseUrl = `http://127.0.0.1:${SERVICE_PORT}`;
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  throw new Error('service did not start');
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

test('the database url: sslmode=require turns SSL on', () => {
  const neon = poolConfig('postgresql://user:secret@ep-test.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require');
  assert.deepEqual(neon.ssl, { rejectUnauthorized: true });
  assert.ok(!neon.connectionString.includes('sslmode'), 'sslmode is taken out of the url');
  assert.ok(!neon.connectionString.includes('channel_binding'));
  assert.equal(neon.max, 5);
  const local = poolConfig('postgres://heartbeat:changeme@localhost:5442/heartbeat');
  assert.equal(local.ssl, undefined, 'no SSL for the local postgres');
  assert.throws(() => poolConfig('not a url'), /not a valid url/);
});

test('GET /health, the docs and the status page', async () => {
  const health = await call('GET', '/health');
  expectStatus(health, 200);
  assert.deepEqual(health.body, { status: 'ok' });
  const spec = await call('GET', '/openapi.json');
  expectStatus(spec, 200);
  for (const specPath of ['/heartbeat', '/status', '/status/{serviceName}', '/status/{serviceName}/history']) {
    assert.ok(spec.body.paths[specPath], `spec has ${specPath}`);
  }
  expectStatus(await call('GET', '/openapi.yaml'), 200);
  expectStatus(await call('GET', '/docs/'), 200);
  const page = await call('GET', '/');
  expectStatus(page, 200);
  assert.ok(page.text.includes('CinemaGo Status'));
});

test('POST /heartbeat saves a heartbeat (201)', async () => {
  const result = await call('POST', '/heartbeat', { imeStoritve: SERVICE, status: 'UP', odzivniCasMs: 42 });
  expectStatus(result, 201);
  assert.deepEqual(Object.keys(result.body).sort(), ['id', 'receivedAt', 'responseTimeMs', 'serviceName', 'status']);
  assert.ok(Number.isInteger(result.body.id));
  assert.equal(result.body.serviceName, SERVICE);
  assert.equal(result.body.status, 'UP');
  assert.equal(result.body.responseTimeMs, 42);
  assert.ok(Math.abs(new Date(result.body.receivedAt) - Date.now()) < 60000, 'receivedAt is now');
});

test('POST /heartbeat trims, upper-cases and allows no odzivniCasMs', async () => {
  const result = await call('POST', '/heartbeat', { imeStoritve: `  ${OTHER} `, status: ' down ' });
  expectStatus(result, 201);
  assert.equal(result.body.serviceName, OTHER);
  assert.equal(result.body.status, 'DOWN');
  assert.equal(result.body.responseTimeMs, null);
  expectStatus(await call('POST', '/heartbeat', { imeStoritve: OTHER, status: 'DOWN', odzivniCasMs: null }), 201);
});

test('POST /heartbeat checks the body (400)', async () => {
  expectError(await call('POST', '/heartbeat', { imeStoritve: '  ', status: 'UP' }), 400, 'imeStoritve is required');
  expectError(await call('POST', '/heartbeat', { imeStoritve: SERVICE, status: 'RUNNING' }), 400, 'status must be UP or DOWN');
  expectError(await call('POST', '/heartbeat', { imeStoritve: SERVICE, status: 'UP', odzivniCasMs: -1 }), 400, 'odzivniCasMs cannot be negative');
  const invalid = [
    '{"imeStoritve": "x", ',
    [],
    'null',
    { status: 'UP' },
    { imeStoritve: SERVICE },
    { imeStoritve: 7, status: 'UP' },
    { imeStoritve: SERVICE, status: true },
    { imeStoritve: SERVICE, status: 'UP', odzivniCasMs: 4.5 },
    { imeStoritve: SERVICE, status: 'UP', odzivniCasMs: '42' },
    { imeStoritve: SERVICE, status: 'UP', odzivniCasMs: 3000000000 },
    { imeStoritve: 'x'.repeat(20000), status: 'UP' },
  ];
  for (const body of invalid) {
    expectError(await call('POST', '/heartbeat', body), 400, 'invalid request body');
  }
  // Too long, or with the zero character that Postgres cannot store
  for (const imeStoritve of ['x'.repeat(101), 'a\u0000b']) {
    expectError(await call('POST', '/heartbeat', { imeStoritve, status: 'UP' }), 400, 'imeStoritve is not valid');
  }
  expectError(await call('GET', '/status/a%00b'), 404, 'service not found');
  // Not JSON at all
  expectError(await call('POST', '/heartbeat', 'imeStoritve=x', { 'Content-Type': 'text/plain' }), 400, 'invalid request body');
});

test('GET /status lists every service, sorted by name, with the right fields', async () => {
  const result = await call('GET', '/status');
  expectStatus(result, 200);
  assert.ok(Array.isArray(result.body));
  const names = result.body.map((service) => service.serviceName);
  assert.deepEqual(names, [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), 'sorted by name');
  const mine = result.body.find((service) => service.serviceName === SERVICE);
  assert.ok(mine, 'the test service is in the list');
  assert.deepEqual(Object.keys(mine).sort(), [
    'heartbeatCount', 'lastHeartbeat', 'reportedStatus', 'responseTimeMs',
    'secondsSinceLastHeartbeat', 'serviceName', 'status',
  ]);
  assert.equal(mine.status, 'UP');
  assert.equal(mine.reportedStatus, 'UP');
  assert.equal(mine.responseTimeMs, 42);
  assert.equal(mine.heartbeatCount, 1);
  assert.ok(Number.isInteger(mine.secondsSinceLastHeartbeat));
  // It said DOWN itself, so it is DOWN even with a fresh heartbeat
  const other = result.body.find((service) => service.serviceName === OTHER);
  assert.equal(other.status, 'DOWN');
  assert.equal(other.reportedStatus, 'DOWN');
  assert.equal(other.heartbeatCount, 2);
});

test('GET /status/{serviceName} shows the last heartbeat, 404 for an unknown one', async () => {
  expectStatus(await call('POST', '/heartbeat', { imeStoritve: SERVICE, status: 'UP', odzivniCasMs: 7 }), 201);
  const result = await call('GET', `/status/${SERVICE}`);
  expectStatus(result, 200);
  assert.equal(result.body.serviceName, SERVICE);
  assert.equal(result.body.status, 'UP');
  assert.equal(result.body.responseTimeMs, 7, 'the newest heartbeat');
  assert.equal(result.body.heartbeatCount, 2);
  expectError(await call('GET', `/status/unknown-${RUN}`), 404, 'service not found');
});

test('GET /status/{serviceName}/history: newest first, limit, 400 and 404', async () => {
  const result = await call('GET', `/status/${SERVICE}/history`);
  expectStatus(result, 200);
  assert.deepEqual(result.body.map((heartbeat) => heartbeat.responseTimeMs), [7, 42], 'newest first');
  assert.deepEqual(Object.keys(result.body[0]).sort(), ['id', 'receivedAt', 'responseTimeMs', 'serviceName', 'status']);
  const one = await call('GET', `/status/${SERVICE}/history?limit=1`);
  expectStatus(one, 200);
  assert.equal(one.body.length, 1);
  assert.equal(one.body[0].responseTimeMs, 7);
  for (const limit of ['0', '1001', '-5']) {
    expectError(await call('GET', `/status/${SERVICE}/history?limit=${limit}`), 400, 'limit must be between 1 and 1000');
  }
  for (const limit of ['abc', '1.5', '']) {
    expectError(await call('GET', `/status/${SERVICE}/history?limit=${limit}`), 400, 'invalid query value');
  }
  expectError(await call('GET', `/status/unknown-${RUN}/history`), 404, 'service not found');
  // The limit is checked before the service, like in Denis's service
  expectError(await call('GET', `/status/unknown-${RUN}/history?limit=0`), 400, 'limit must be between 1 and 1000');
});

test('a service becomes DOWN when its last heartbeat is older than the timeout', async () => {
  if (!child) return console.log('   (skipped, only when the test starts the service itself)');
  const name = `test-timeout-${RUN}`;
  expectStatus(await call('POST', '/heartbeat', { imeStoritve: name, status: 'UP', odzivniCasMs: 1 }), 201);
  assert.equal((await call('GET', `/status/${name}`)).body.status, 'UP');
  await sleep((TIMEOUT_SECONDS + 1.5) * 1000);
  const late = await call('GET', `/status/${name}`);
  assert.equal(late.body.status, 'DOWN');
  assert.equal(late.body.reportedStatus, 'UP');
  assert.ok(late.body.secondsSinceLastHeartbeat > TIMEOUT_SECONDS);
  // A new heartbeat makes it UP again
  expectStatus(await call('POST', '/heartbeat', { imeStoritve: name, status: 'UP', odzivniCasMs: 1 }), 201);
  assert.equal((await call('GET', `/status/${name}`)).body.status, 'UP');
});

test('unknown paths give 404 json, wrong methods 405', async () => {
  expectError(await call('GET', '/nothing-here'), 404, 'not found');
  expectError(await call('GET', '/heartbeat'), 405, 'method not allowed');
  expectError(await call('DELETE', '/status'), 405, 'method not allowed');
});

test('X-Correlation-Id comes back, and the log line has the conventions format', async () => {
  const fresh = await call('GET', '/status');
  assert.match(fresh.headers.get('x-correlation-id'), /^[0-9a-f-]{36}$/);
  const id = `test-${RUN}`;
  const same = await call('GET', `/status/${SERVICE}`, undefined, { 'X-Correlation-Id': id });
  assert.equal(same.headers.get('x-correlation-id'), id);
  if (!child) return;
  await sleep(200);
  const line = serviceLines.find((text) => text.includes(`Correlation: ${id} `));
  assert.ok(line, 'the request is logged with its correlation id');
  assert.match(line, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3} INFO http:\/\/127\.0\.0\.1:18092\/status\/\S+ Correlation: \S+ \[heartbeat-service\] - GET \/status\/\S+ 200 in \d+ ms$/);
  assert.ok(!serviceLines.some((text) => text.includes('GET /health ')), '/health is not logged');
});

async function main() {
  if (!baseUrl) await startService();
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok   ${name}`);
    } catch (error) {
      failed++;
      console.log(`FAIL ${name}\n     ${error.message}`);
    }
  }
  console.log(`\n${tests.length - failed} passed, ${failed} failed`);
  if (child) child.kill();
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  if (child) child.kill();
  process.exit(1);
});
