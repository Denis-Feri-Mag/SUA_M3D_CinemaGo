// API test for the notifications service. No test framework, only Node itself.
//
// Run:  npm test
//   Starts the fake users service (tests/mock-services.js) and the service itself, then calls every endpoint.
//   Needs a database: TEST_DB_URL (or DB_URL), default is the dev database on localhost:5438.
//
// Against a running service (for example in Docker):
//   set BASE_URL=http://localhost:8087 && node tests/api-test.js                          (direct)
//   set BASE_URL=http://localhost:8080/api && set GATEWAY=true && node tests/api-test.js   (through Traefik)
//   The service must use the fake users service: USERS_URL=http://host.docker.internal:9101 (or localhost:9101 when local).
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { startMock, heartbeats, UNKNOWN_USER, BROKEN_USER, SLOW_USER } = require('./mock-services');

const MOCK_PORT = Number(process.env.MOCK_PORT) || 9101;
const GATEWAY = process.env.GATEWAY === 'true';
let baseUrl = process.env.BASE_URL;
let child;
let mock;

// Most tests act as an admin, who may use every notification. The access tests at the end use normal users.
// Direct calls send the headers themselves, through the gateway a token is needed ("admin-<uuid>" for the fake users service).
function headersFor(role, id) {
  return GATEWAY
    ? { Authorization: `Bearer ${role}-${id}` }
    : { 'X-User-Id': id, 'X-User-Role': role };
}
function authHeaders() {
  return headersFor('admin', randomUUID());
}

// /health, /docs and /openapi.json are at /api/notifications/... on the gateway, the API paths are at /api/...
function meta(urlPath) {
  return GATEWAY ? `/notifications${urlPath}` : urlPath;
}

async function call(method, urlPath, body, headers = authHeaders()) {
  const options = { method, headers: { ...headers } };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  const isMeta = ["/health", "/openapi.json", "/docs"].some((prefix) => urlPath.startsWith(prefix));
  const response = await fetch(baseUrl + (isMeta ? meta(urlPath) : urlPath), options);
  const text = await response.text();
  let json;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, body: json, text };
}

function expectError(result, status, message) {
  assert.equal(result.status, status, `expected ${status}, got ${result.status}: ${result.text}`);
  assert.equal(result.body.error, message);
}

async function startService() {
  const dbUrl = process.env.TEST_DB_URL || process.env.DB_URL
    || 'postgres://m3d_notifications:changeme@localhost:5438/m3d_notifications';
  child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: '18087', DB_URL: dbUrl, USERS_URL: `http://127.0.0.1:${MOCK_PORT}`,
      // Heartbeats (Naloga 5): one to the fake heartbeat service in the mock, one to a port where
      // nothing listens (only a WARN), the other two are empty and skipped
      HEARTBEAT_URL_MILA: `http://127.0.0.1:${MOCK_PORT}/`,
      HEARTBEAT_URL_DENIS: 'http://127.0.0.1:18079',
      HEARTBEAT_URL_MATEA: '',
      HEARTBEAT_URL_MARIJA: ' ',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  baseUrl = 'http://127.0.0.1:18087';
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      if ((await fetch(`${baseUrl}/health`)).ok) return;
    } catch { /* not up yet */ }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('service did not start');
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const user = randomUUID();
const otherUser = randomUUID();
let first;

test('health, openapi.json and swagger ui', async () => {
  const health = await call('GET', '/health', undefined, {});
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');

  const spec = await call('GET', '/openapi.json', undefined, {});
  assert.equal(spec.status, 200);
  assert.equal(spec.body.openapi, '3.0.3');
  const operations = Object.entries(spec.body.paths)
    .flatMap(([route, item]) => Object.keys(item).map((method) => `${method} ${route}`));
  for (const expected of [
    'get /notifications/{id}', 'get /notifications/user/{userId}', 'post /notifications',
    'post /notifications/broadcast', 'put /notifications/{id}', 'put /notifications/{id}/read',
    'delete /notifications/{id}', 'delete /notifications/user/{userId}',
  ]) assert.ok(operations.includes(expected), `openapi.json misses ${expected}`);

  const docs = await call('GET', '/docs/', undefined, {});
  assert.equal(docs.status, 200);
  assert.match(docs.text, /swagger-ui/i);
});

test('POST /notifications creates a notification', async () => {
  const result = await call('POST', '/notifications', { userId: user, title: 'Booking confirmed', message: 'Seats booked', type: 'booking' });
  assert.equal(result.status, 201, result.text);
  first = result.body;
  assert.equal(first.userId, user);
  assert.equal(first.title, 'Booking confirmed');
  assert.equal(first.type, 'booking');
  assert.equal(first.isRead, false);
  assert.ok(Number.isInteger(first.id));
  assert.match(first.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
});

test('POST /notifications accepts what the users service sends (no title)', async () => {
  const result = await call('POST', '/notifications', { userId: otherUser, type: 'welcome', message: 'Welcome to CinemaGo, Mila!' });
  assert.equal(result.status, 201, result.text);
  assert.equal(result.body.title, 'Welcome');
  assert.equal(result.body.type, 'welcome');
  const defaults = await call('POST', '/notifications', { userId: otherUser, message: 'No type' });
  assert.equal(defaults.body.type, 'info');
  assert.equal(defaults.body.title, 'Info');
});

test('POST /notifications rejects bad input with 400', async () => {
  expectError(await call('POST', '/notifications', { message: 'x' }), 400, 'userId must be a valid uuid');
  expectError(await call('POST', '/notifications', { userId: 'abc', message: 'x' }), 400, 'userId must be a valid uuid');
  expectError(await call('POST', '/notifications', { userId: user }), 400, 'message is required');
  expectError(await call('POST', '/notifications', { userId: user, message: '   ' }), 400, 'message must have 1 to 1000 characters');
  expectError(await call('POST', '/notifications', { userId: user, message: 'x'.repeat(1001) }), 400, 'message must have 1 to 1000 characters');
  expectError(await call('POST', '/notifications', { userId: user, message: 'x', title: 'x'.repeat(101) }), 400, 'title must have 1 to 100 characters');
  expectError(await call('POST', '/notifications', { userId: user, message: 'x', type: 'Bad Type' }), 400, 'type must be lowercase letters and underscores');
  expectError(await call('POST', '/notifications', { userId: user, message: 5 }), 400, 'message must have 1 to 1000 characters');
  expectError(await call('POST', '/notifications', '{not json'), 400, 'body is not valid json');
  expectError(await call('POST', '/notifications', []), 400, 'body must be a json object');
  // the limits themselves are fine
  const edge = await call('POST', '/notifications', { userId: user, message: 'x'.repeat(1000), title: 'y'.repeat(100) });
  assert.equal(edge.status, 201, edge.text);
});

test('POST /notifications: unknown user gives 404, users problems give 503', async () => {
  expectError(await call('POST', '/notifications', { userId: UNKNOWN_USER, message: 'x' }), 404, 'user does not exist');
  expectError(await call('POST', '/notifications', { userId: BROKEN_USER, message: 'x' }), 503, 'users service unavailable');
  const started = Date.now();
  expectError(await call('POST', '/notifications', { userId: SLOW_USER, message: 'x' }), 503, 'users service unavailable');
  const took = Date.now() - started;
  assert.ok(took >= 2900 && took < 4500, `timeout should be about 3 s, was ${took} ms`);
});

test('GET /notifications/:id', async () => {
  const result = await call('GET', `/notifications/${first.id}`);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, first);
  expectError(await call('GET', '/notifications/2000000000'), 404, 'notification not found');
  expectError(await call('GET', '/notifications/abc'), 400, 'id must be a positive integer');
  expectError(await call('GET', '/notifications/0'), 400, 'id must be a positive integer');
  expectError(await call('GET', '/notifications/99999999999'), 400, 'id must be a positive integer');
});

test('GET /notifications/user/:userId with pagination and unreadOnly', async () => {
  // user has 2 notifications (first + the edge one), add 3 more so there are 5
  for (let i = 0; i < 3; i++) await call('POST', '/notifications', { userId: user, message: `n${i}` });

  const all = await call('GET', `/notifications/user/${user}`);
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 5);
  assert.equal(all.body.page, 1);
  assert.equal(all.body.pageSize, 20);
  assert.equal(all.body.items.length, 5);
  assert.ok(all.body.items[0].id > all.body.items[4].id, 'newest first');

  const page2 = await call('GET', `/notifications/user/${user}?page=2&pageSize=2`);
  assert.equal(page2.body.items.length, 2);
  assert.equal(page2.body.total, 5);
  assert.equal(page2.body.page, 2);
  assert.equal(page2.body.pageSize, 2);
  const beyond = await call('GET', `/notifications/user/${user}?page=9&pageSize=2`);
  assert.deepEqual(beyond.body.items, []);

  await call('PUT', `/notifications/${first.id}/read`);
  const unread = await call('GET', `/notifications/user/${user}?unreadOnly=true`);
  assert.equal(unread.body.total, 4);
  assert.ok(unread.body.items.every((item) => !item.isRead));

  const empty = await call('GET', `/notifications/user/${randomUUID()}`);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { items: [], page: 1, pageSize: 20, total: 0 });

  expectError(await call('GET', `/notifications/user/${user}?page=0`), 400, 'page must be an integer of 1 or more');
  expectError(await call('GET', `/notifications/user/${user}?pageSize=101`), 400, 'pageSize must be an integer from 1 to 100');
  expectError(await call('GET', `/notifications/user/${user}?pageSize=abc`), 400, 'pageSize must be an integer from 1 to 100');
  expectError(await call('GET', `/notifications/user/${user}?unreadOnly=maybe`), 400, 'unreadOnly must be true or false');
  expectError(await call('GET', '/notifications/user/not-a-uuid'), 400, 'userId must be a valid uuid');
});

test('PUT /notifications/:id changes title and message', async () => {
  const result = await call('PUT', `/notifications/${first.id}`, { title: 'Changed', message: 'New text' });
  assert.equal(result.status, 200);
  assert.equal(result.body.title, 'Changed');
  assert.equal(result.body.message, 'New text');
  assert.equal(result.body.id, first.id);
  expectError(await call('PUT', `/notifications/${first.id}`, { title: 'Only title' }), 400, 'message is required');
  expectError(await call('PUT', `/notifications/${first.id}`, { message: 'Only message' }), 400, 'title is required');
  expectError(await call('PUT', `/notifications/${first.id}`, { title: 'x'.repeat(101), message: 'm' }), 400, 'title must have 1 to 100 characters');
  expectError(await call('PUT', '/notifications/abc', { title: 't', message: 'm' }), 400, 'id must be a positive integer');
  expectError(await call('PUT', '/notifications/2000000000', { title: 't', message: 'm' }), 404, 'notification not found');
});

test('PUT /notifications/:id/read marks as read', async () => {
  const created = await call('POST', '/notifications', { userId: otherUser, message: 'read me' });
  const result = await call('PUT', `/notifications/${created.body.id}/read`);
  assert.equal(result.status, 200);
  assert.equal(result.body.isRead, true);
  const again = await call('PUT', `/notifications/${created.body.id}/read`);
  assert.equal(again.status, 200);
  expectError(await call('PUT', '/notifications/2000000000/read'), 404, 'notification not found');
  expectError(await call('PUT', '/notifications/abc/read'), 400, 'id must be a positive integer');
});

test('POST /notifications/broadcast', async () => {
  const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
  const result = await call('POST', '/notifications/broadcast', { userIds: [a, b, c, a], title: 'News', message: 'Hello all', type: 'news' });
  assert.equal(result.status, 201, result.text);
  assert.equal(result.body.created, 3, 'duplicate id is used once');
  assert.equal(result.body.items.length, 3);
  assert.ok(result.body.items.every((item) => item.title === 'News' && item.type === 'news'));
  const listA = await call('GET', `/notifications/user/${a}`);
  assert.equal(listA.body.total, 1);

  expectError(await call('POST', '/notifications/broadcast', { userIds: [], message: 'x' }), 400, 'userIds must be a list of 1 to 100 user ids');
  expectError(await call('POST', '/notifications/broadcast', { message: 'x' }), 400, 'userIds must be a list of 1 to 100 user ids');
  const tooMany = Array.from({ length: 101 }, () => randomUUID());
  expectError(await call('POST', '/notifications/broadcast', { userIds: tooMany, message: 'x' }), 400, 'userIds must be a list of 1 to 100 user ids');
  expectError(await call('POST', '/notifications/broadcast', { userIds: ['abc'], message: 'x' }), 400, 'userIds item must be a valid uuid');
  expectError(await call('POST', '/notifications/broadcast', { userIds: [a] }), 400, 'message is required');

  // 100 users is allowed
  const hundred = Array.from({ length: 100 }, () => randomUUID());
  const big = await call('POST', '/notifications/broadcast', { userIds: hundred, message: 'to 100' });
  assert.equal(big.status, 201, big.text);
  assert.equal(big.body.created, 100);

  // one unknown user: nothing is created
  const d = randomUUID();
  expectError(await call('POST', '/notifications/broadcast', { userIds: [d, UNKNOWN_USER], message: 'x' }), 404, 'user does not exist');
  assert.equal((await call('GET', `/notifications/user/${d}`)).body.total, 0);
  expectError(await call('POST', '/notifications/broadcast', { userIds: [d, BROKEN_USER], message: 'x' }), 503, 'users service unavailable');
});

test('DELETE /notifications/:id', async () => {
  const created = await call('POST', '/notifications', { userId: otherUser, message: 'delete me' });
  const result = await call('DELETE', `/notifications/${created.body.id}`);
  assert.equal(result.status, 204);
  assert.equal(result.text, '');
  expectError(await call('GET', `/notifications/${created.body.id}`), 404, 'notification not found');
  expectError(await call('DELETE', `/notifications/${created.body.id}`), 404, 'notification not found');
  expectError(await call('DELETE', '/notifications/abc'), 400, 'id must be a positive integer');
});

test('DELETE /notifications/user/:userId', async () => {
  const before = (await call('GET', `/notifications/user/${user}`)).body.total;
  assert.ok(before > 0);
  const result = await call('DELETE', `/notifications/user/${user}`);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { deleted: before });
  assert.equal((await call('GET', `/notifications/user/${user}`)).body.total, 0);
  assert.deepEqual((await call('DELETE', `/notifications/user/${user}`)).body, { deleted: 0 });
  expectError(await call('DELETE', '/notifications/user/abc'), 400, 'userId must be a valid uuid');
});

test('a user sees and changes only their own notifications', async () => {
  const alice = randomUUID();
  const bob = randomUUID();
  const asAlice = headersFor('user', alice);
  const asBob = headersFor('user', bob);
  const created = await call('POST', '/notifications', { userId: alice, message: 'for alice' }, asAlice);
  assert.equal(created.status, 201, created.text);
  const id = created.body.id;

  assert.equal((await call('GET', `/notifications/${id}`, undefined, asAlice)).status, 200);
  assert.equal((await call('GET', `/notifications/user/${alice}`, undefined, asAlice)).body.total, 1);
  assert.equal((await call('PUT', `/notifications/${id}/read`, undefined, asAlice)).status, 200);
  assert.equal((await call('PUT', `/notifications/${id}`, { title: 't', message: 'm' }, asAlice)).status, 200);

  // bob gets 403 on everything of alice
  expectError(await call('GET', `/notifications/${id}`, undefined, asBob), 403, 'forbidden');
  expectError(await call('GET', `/notifications/user/${alice}`, undefined, asBob), 403, 'forbidden');
  expectError(await call('PUT', `/notifications/${id}/read`, undefined, asBob), 403, 'forbidden');
  expectError(await call('PUT', `/notifications/${id}`, { title: 't', message: 'm' }, asBob), 403, 'forbidden');
  expectError(await call('DELETE', `/notifications/${id}`, undefined, asBob), 403, 'forbidden');
  expectError(await call('DELETE', `/notifications/user/${alice}`, undefined, asBob), 403, 'forbidden');
  expectError(await call('POST', '/notifications', { userId: alice, message: 'x' }, asBob), 403, 'forbidden');
  // only an admin may broadcast
  expectError(await call('POST', '/notifications/broadcast', { userIds: [alice], message: 'x' }, asBob), 403, 'forbidden');
  // nothing of alice was changed or deleted
  const still = await call('GET', `/notifications/${id}`, undefined, asAlice);
  assert.equal(still.body.title, 't');

  // an admin may use them
  const admin = headersFor('admin', randomUUID());
  assert.equal((await call('GET', `/notifications/user/${alice}`, undefined, admin)).body.total, 1);
  assert.equal((await call('POST', '/notifications/broadcast', { userIds: [alice, bob], message: 'x' }, admin)).status, 201);

  assert.equal((await call('DELETE', `/notifications/${id}`, undefined, asAlice)).status, 204);
  assert.deepEqual((await call('DELETE', `/notifications/user/${alice}`, undefined, asAlice)).body, { deleted: 1 });
});

if (!GATEWAY) {
  test('without X-User-Id / X-User-Role we answer 401 (except create, used by other services)', async () => {
    const none = {};
    expectError(await call('GET', '/notifications/1', undefined, none), 401, 'missing user headers');
    expectError(await call('GET', `/notifications/user/${user}`, undefined, none), 401, 'missing user headers');
    expectError(await call('PUT', '/notifications/1/read', undefined, none), 401, 'missing user headers');
    expectError(await call('PUT', '/notifications/1', { title: 't', message: 'm' }, none), 401, 'missing user headers');
    expectError(await call('DELETE', '/notifications/1', undefined, none), 401, 'missing user headers');
    expectError(await call('DELETE', `/notifications/user/${user}`, undefined, none), 401, 'missing user headers');
    // only one of the two headers, a bad role or a bad id
    expectError(await call('GET', '/notifications/1', undefined, { 'X-User-Id': user }), 401, 'missing user headers');
    expectError(await call('GET', '/notifications/1', undefined, { 'X-User-Id': user, 'X-User-Role': 'root' }), 401, 'invalid user headers');
    expectError(await call('GET', '/notifications/1', undefined, { 'X-User-Id': 'abc', 'X-User-Role': 'user' }), 401, 'invalid user headers');

    // users and payments call POST /notifications directly, without headers
    const fromService = await call('POST', '/notifications', { userId: user, type: 'welcome', message: 'hi' }, none);
    assert.equal(fromService.status, 201, fromService.text);
    expectError(await call('POST', '/notifications', { userId: user, message: 'x' }, { 'X-User-Role': 'user' }), 401, 'missing user headers');
  });
}

test('unknown paths give 404 json', async () => {
  expectError(await call('GET', '/notifications/nothing/here'), 404, 'not found');
});

if (GATEWAY) {
  test('through the gateway a token is needed', async () => {
    const result = await call('GET', '/notifications/1', undefined, {});
    assert.equal(result.status, 401);
  });
}

// In direct mode we can also stop the fake users service completely
if (!GATEWAY) {
  test('users service stopped: 503', async () => {
    await new Promise((resolve) => { mock.closeAllConnections(); mock.close(resolve); });
    expectError(await call('POST', '/notifications', { userId: randomUUID(), message: 'x' }), 503, 'users service unavailable');
  });
}

test('heartbeat on start: { imeStoritve, status, odzivniCasMs }, unreachable monitor does not matter', async () => {
  if (!child) return console.log('   (skipped, only when the test starts the service itself)');
  for (let attempt = 0; attempt < 50 && heartbeats.length === 0; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const heartbeat = heartbeats[0];
  assert.ok(heartbeat, 'no heartbeat arrived');
  assert.deepEqual(Object.keys(heartbeat).sort(), ['imeStoritve', 'odzivniCasMs', 'status']);
  assert.equal(heartbeat.imeStoritve, 'notifications-service');
  assert.equal(heartbeat.status, 'UP');
  assert.ok(Number.isInteger(heartbeat.odzivniCasMs) && heartbeat.odzivniCasMs >= 0);
  assert.equal((await call('GET', '/health', undefined, {})).status, 200);
});

async function main() {
  mock = await startMock(MOCK_PORT);
  if (!baseUrl) await startService();
  let failed = 0;
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`ok     ${name}`);
    } catch (error) {
      failed++;
      console.log(`FAILED ${name}\n       ${error.message}`);
    }
  }
  console.log(`\n${tests.length - failed} of ${tests.length} tests passed`);
  if (child) child.kill();
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  if (child) child.kill();
  process.exit(1);
});
