// API test for the payments service. No test framework, only Node itself.
//
// Run:  npm test   (calls send X-User-Id and X-User-Role like Traefik does)
//   Starts the fake notifications and reservations service (tests/mock-services.js) and the service itself, then calls every endpoint.
//   Needs a database: TEST_DB_URL (or DB_URL), default is the dev database on localhost:5436.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { startMock, notifications, paidReservations, FAILING_USER, FAILING_RESERVATION_USER } = require('./mock-services');

const MOCK_PORT = Number(process.env.MOCK_PORT) || 9105;
const SERVICE_PORT = 18085;
const baseUrl = `http://127.0.0.1:${SERVICE_PORT}`;
let child;
let mock;

// Headers of a logged in user, like Traefik sets them after checking the token
function as(userId, role = 'user') {
  return { 'X-User-Id': userId, 'X-User-Role': role };
}

// Calls are made as the test user unless other headers are given ({} = not logged in)
async function call(method, urlPath, body, headers = USER) {
  const options = { method, headers: { ...headers } };
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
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
  assert.equal(result.body.error, message);
}

async function startService() {
  const dbUrl = process.env.TEST_DB_URL || process.env.DB_URL
    || 'postgres://m3d_payments:changeme@localhost:5436/m3d_payments';
  child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(SERVICE_PORT), DB_URL: dbUrl, NOTIFICATIONS_URL: `http://127.0.0.1:${MOCK_PORT}`, RESERVATIONS_URL: `http://127.0.0.1:${MOCK_PORT}` },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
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

// Random reservation and user ids, so repeated runs do not meet old payments in the database
const reservation = 100000 + Math.floor(Math.random() * 1000000000);
const [resCard, resPaypal, resFailing, resCleanup] = [reservation, reservation + 1, reservation + 2, reservation + 3];
const user = randomUUID();
const USER = as(user);
const OTHER = as(randomUUID());
const ADMIN = as(randomUUID(), 'admin');

const GOOD_CARD = '4242424242424242';
const DECLINED_CARD = '4000000000000000'; // ends in 0000
let card; // card payment for resCard
let paypal; // paypal payment for resPaypal

test('GET /health and the docs', async () => {
  const health = await call('GET', '/health');
  expectStatus(health, 200);
  assert.deepEqual(health.body, { status: 'ok' });
  const spec = await call('GET', '/openapi.json');
  expectStatus(spec, 200);
  assert.ok(spec.body.paths['/payments'], 'spec has /payments');
  expectStatus(await call('GET', '/docs/'), 200);
});

test('POST /payments creates a pending payment for the logged in user', async () => {
  const someoneElse = randomUUID();
  const result = await call('POST', '/payments', { reservationId: resCard, userId: someoneElse, amount: 17, method: 'card' },
    as(user.toUpperCase()));
  expectStatus(result, 201);
  card = result.body;
  assert.equal(result.headers.get('location'), `/payments/${card.id}`);
  assert.equal(card.reservationId, resCard);
  assert.equal(card.userId, user, 'user comes from X-User-Id (in lowercase), not from the body');
  assert.equal(card.amount, 17, 'amount is a number, not "17.00"');
  assert.equal(card.method, 'card');
  assert.equal(card.status, 'pending');
  assert.equal(card.cardLast4, null);
  assert.equal(card.paidAt, null);
  assert.ok(card.createdAt);

  const second = await call('POST', '/payments', { reservationId: resPaypal, amount: 8.5, method: 'paypal' });
  expectStatus(second, 201);
  paypal = second.body;
});

test('POST /payments checks the body', async () => {
  const valid = { reservationId: resCard, amount: 10, method: 'card' };
  const cases = [
    [[1], 'body must be a json object'],
    [{ ...valid, reservationId: 'abc' }, 'reservationId must be a positive integer'],
    [{ ...valid, amount: 0 }, 'amount must be a number above 0 with at most 2 decimals'],
    [{ ...valid, amount: 1.234 }, 'amount must be a number above 0 with at most 2 decimals'],
    [{ ...valid, amount: '10' }, 'amount must be a number above 0 with at most 2 decimals'],
    [{ ...valid, method: 'cash' }, 'method must be card or paypal'],
  ];
  for (const [body, message] of cases) {
    expectError(await call('POST', '/payments', body), 400, message);
  }
  expectError(await call('POST', '/payments', '{"amount": '), 400, 'invalid json');
});

test('GET /payments/:id', async () => {
  const result = await call('GET', `/payments/${card.id}`);
  expectStatus(result, 200);
  assert.deepEqual(result.body, card);
  expectError(await call('GET', '/payments/2147483647'), 404, 'payment not found');
  expectError(await call('GET', '/payments/abc'), 400, 'id must be a positive integer');
});

test('every route needs a logged in user', async () => {
  const cases = [
    ['GET', '/payments'],
    ['POST', '/payments', { reservationId: resCard, amount: 1, method: 'card' }],
    ['GET', `/payments/${card.id}`],
    ['PUT', `/payments/${card.id}`, { amount: 1, method: 'card' }],
    ['PUT', `/payments/${card.id}/pay`, { cardNumber: GOOD_CARD }],
    ['POST', `/payments/${card.id}/refund`],
    ['DELETE', `/payments/${card.id}`],
    ['GET', `/payments/reservation/${resCard}`],
    ['DELETE', `/payments/reservation/${resCard}`],
  ];
  for (const [method, url, body] of cases) {
    expectError(await call(method, url, body, {}), 401, 'authentication required');
    expectError(await call(method, url, body, as('not-a-uuid')), 401, 'authentication required');
    expectError(await call(method, url, body, as(user, 'boss')), 401, 'authentication required');
  }
  assert.equal((await call('GET', `/payments/${card.id}`)).body.status, 'pending', 'nothing changed');
});

test('a user cannot see or change the payments of another user', async () => {
  expectError(await call('GET', `/payments/${card.id}`, undefined, OTHER), 403, 'not your payment');
  expectError(await call('PUT', `/payments/${card.id}`, { amount: 1, method: 'card' }, OTHER), 403, 'not your payment');
  expectError(await call('PUT', `/payments/${card.id}/pay`, { cardNumber: GOOD_CARD }, OTHER), 403, 'not your payment');
  expectError(await call('DELETE', `/payments/${card.id}`, undefined, OTHER), 403, 'not your payment');
  expectError(await call('GET', `/payments?userId=${user}`, undefined, OTHER), 403, 'you can only list your own payments');
  assert.equal((await call('GET', '/payments', undefined, OTHER)).body.total, 0, 'list shows only their own');
  assert.deepEqual((await call('GET', `/payments/reservation/${resCard}`, undefined, OTHER)).body.items, []);
  assert.deepEqual((await call('DELETE', `/payments/reservation/${resCard}`, undefined, OTHER)).body, { reservationId: resCard, deleted: 0 });

  const own = await call('GET', `/payments/${card.id}`);
  expectStatus(own, 200);
  assert.deepEqual(own.body, card, 'nothing changed');

  // An admin sees everything
  expectStatus(await call('GET', `/payments/${card.id}`, undefined, ADMIN), 200);
  assert.equal((await call('GET', `/payments?userId=${user}`, undefined, ADMIN)).body.total, 2);
  assert.equal((await call('GET', `/payments/reservation/${resCard}`, undefined, ADMIN)).body.items.length, 1);
});

test('GET /payments lists with filters and pages', async () => {
  const mine = await call('GET', `/payments?userId=${user}`);
  expectStatus(mine, 200);
  assert.equal(mine.body.total, 2);
  assert.deepEqual(mine.body.items.map((p) => p.id), [paypal.id, card.id], 'newest first');
  assert.equal(mine.body.page, 1);
  assert.equal(mine.body.pageSize, 20);

  const paged = await call('GET', `/payments?userId=${user}&pageSize=1&page=2`);
  expectStatus(paged, 200);
  assert.deepEqual(paged.body.items.map((p) => p.id), [card.id]);
  assert.equal(paged.body.total, 2);

  const pending = await call('GET', `/payments?userId=${user}&status=pending`);
  assert.equal(pending.body.total, 2);
  assert.equal((await call('GET', `/payments?userId=${user}&status=paid`)).body.total, 0);

  expectError(await call('GET', '/payments?status=done'), 400, 'status must be pending, paid, failed or refunded');
  expectError(await call('GET', '/payments?userId=abc'), 400, 'userId must be a user uuid');
  expectError(await call('GET', '/payments?pageSize=0'), 400, 'pageSize must be 1 to 100');
});

test('PUT /payments/:id changes a pending payment', async () => {
  const result = await call('PUT', `/payments/${card.id}`, { amount: 18.5, method: 'card' });
  expectStatus(result, 200);
  assert.equal(result.body.amount, 18.5);
  assert.equal(result.body.status, 'pending');
  card = result.body;

  expectError(await call('PUT', `/payments/${card.id}`, { amount: 18.5, method: 'cash' }), 400, 'method must be card or paypal');
  expectError(await call('PUT', '/payments/2147483647', { amount: 1, method: 'card' }), 404, 'payment not found');
});

test('PUT /payments/:id/pay with a declined card: 402, payment failed', async () => {
  expectError(await call('PUT', `/payments/${card.id}/pay`, {}), 400, 'cardNumber must be 16 digits');
  expectError(await call('PUT', `/payments/${card.id}/pay`, { cardNumber: '4242 4242 4242 4242' }), 400, 'cardNumber must be 16 digits');

  const result = await call('PUT', `/payments/${card.id}/pay`, { cardNumber: DECLINED_CARD });
  expectError(result, 402, 'payment declined');
  assert.equal(result.body.payment.status, 'failed');
  assert.equal(result.body.payment.cardLast4, '0000');
  assert.equal(result.body.payment.paidAt, null);
  assert.equal((await call('GET', `/payments/${card.id}`)).body.status, 'failed');
});

test('PUT /payments/:id/pay with a good card: paid and a notification', async () => {
  const before = notifications.length;
  const result = await call('PUT', `/payments/${card.id}/pay`, { cardNumber: GOOD_CARD });
  expectStatus(result, 200);
  assert.equal(result.body.status, 'paid');
  assert.equal(result.body.cardLast4, '4242');
  assert.ok(result.body.paidAt);
  assert.equal(result.body.notificationSent, true);
  assert.equal(result.body.reservationPaid, true);

  // reservations got the call with the headers of the caller
  const paidCall = paidReservations.at(-1);
  assert.equal(paidCall.reservationId, resCard);
  assert.equal(paidCall.userId, user);
  assert.equal(paidCall.role, 'user');

  assert.equal(notifications.length, before + 1);
  const sent = notifications.at(-1);
  assert.equal(sent.userId, user);
  assert.equal(sent.title, 'Payment successful');
  assert.match(sent.message, /18\.50 EUR for reservation/);
  card = result.body;
});

test('a paid payment cannot be paid, changed or deleted again', async () => {
  expectError(await call('PUT', `/payments/${card.id}/pay`, { cardNumber: GOOD_CARD }), 409, 'only pending or failed payments can be paid');
  expectError(await call('PUT', `/payments/${card.id}`, { amount: 1, method: 'card' }), 409, 'only pending payments can be changed');
  expectError(await call('DELETE', `/payments/${card.id}`), 409, 'only pending or failed payments can be deleted');
  expectError(await call('POST', '/payments', { reservationId: resCard, amount: 5, method: 'paypal' }),
    409, 'reservation already paid');
});

test('PUT /payments/:id/pay with paypal needs no card', async () => {
  const result = await call('PUT', `/payments/${paypal.id}/pay`, {});
  expectStatus(result, 200);
  assert.equal(result.body.status, 'paid');
  assert.equal(result.body.cardLast4, null);
  paypal = result.body;
});

test('a failing notifications service does not stop the payment', async () => {
  const failingUser = as(FAILING_USER);
  const created = await call('POST', '/payments', { reservationId: resFailing, amount: 3, method: 'paypal' }, failingUser);
  expectStatus(created, 201);
  const result = await call('PUT', `/payments/${created.body.id}/pay`, {}, failingUser);
  expectStatus(result, 200);
  assert.equal(result.body.status, 'paid');
  assert.equal(result.body.notificationSent, false);
});

test('reservations says no: the payment stays paid, reservationPaid is false', async () => {
  const failingUser = as(FAILING_RESERVATION_USER);
  const created = await call('POST', '/payments', { reservationId: resFailing + 10, amount: 2, method: 'paypal' }, failingUser);
  expectStatus(created, 201);
  const result = await call('PUT', `/payments/${created.body.id}/pay`, {}, failingUser);
  expectStatus(result, 200);
  assert.equal(result.body.status, 'paid');
  assert.equal(result.body.reservationPaid, false);
});

test('POST /payments/:id/refund (admin only)', async () => {
  expectError(await call('POST', `/payments/${card.id}/refund`), 403, 'admin required');
  assert.equal((await call('GET', `/payments/${card.id}`)).body.status, 'paid', 'the owner cannot refund');

  const pending = await call('POST', '/payments', { reservationId: resCleanup, amount: 4, method: 'card' });
  expectError(await call('POST', `/payments/${pending.body.id}/refund`, undefined, ADMIN), 409, 'only paid payments can be refunded');

  const result = await call('POST', `/payments/${card.id}/refund`, undefined, ADMIN);
  expectStatus(result, 200);
  assert.equal(result.body.status, 'refunded');
  assert.equal(result.body.notificationSent, true);
  assert.equal(notifications.at(-1).title, 'Payment refunded');

  assert.equal(notifications.at(-1).userId, user, 'the owner gets the notification, not the admin');
  expectError(await call('POST', `/payments/${card.id}/refund`, undefined, ADMIN), 409, 'only paid payments can be refunded');
  expectError(await call('POST', '/payments/2147483647/refund', undefined, ADMIN), 404, 'payment not found');
});

test('GET and DELETE /payments/reservation/:reservationId', async () => {
  // resCleanup: one pending (from the refund test), add a failed one
  const failed = await call('POST', '/payments', { reservationId: resCleanup, amount: 4, method: 'card' });
  expectError(await call('PUT', `/payments/${failed.body.id}/pay`, { cardNumber: DECLINED_CARD }), 402, 'payment declined');

  const list = await call('GET', `/payments/reservation/${resCleanup}`);
  expectStatus(list, 200);
  assert.equal(list.body.reservationId, resCleanup);
  assert.deepEqual(list.body.items.map((p) => p.status), ['pending', 'failed']);

  const deleted = await call('DELETE', `/payments/reservation/${resCleanup}`);
  expectStatus(deleted, 200);
  assert.deepEqual(deleted.body, { reservationId: resCleanup, deleted: 2 });
  assert.deepEqual((await call('GET', `/payments/reservation/${resCleanup}`)).body.items, []);

  // Paid and refunded payments are kept
  assert.deepEqual((await call('DELETE', `/payments/reservation/${resCard}`)).body, { reservationId: resCard, deleted: 0 });
  assert.equal((await call('GET', `/payments/reservation/${resCard}`)).body.items.length, 1);
  expectError(await call('GET', '/payments/reservation/abc'), 400, 'reservationId must be a positive integer');
});

test('DELETE /payments/:id deletes a pending payment', async () => {
  const created = await call('POST', '/payments', { reservationId: resCleanup, amount: 2, method: 'paypal' });
  expectStatus(await call('DELETE', `/payments/${created.body.id}`), 204);
  expectError(await call('GET', `/payments/${created.body.id}`), 404, 'payment not found');
  expectError(await call('DELETE', `/payments/${created.body.id}`), 404, 'payment not found');
});

test('unknown paths give 404 json', async () => {
  expectError(await call('GET', '/nothing/here', undefined, {}), 404, 'not found');
});

test('notifications and reservations stopped: payment still works', async () => {
  await new Promise((resolve) => { mock.closeAllConnections(); mock.close(resolve); });
  const created = await call('POST', '/payments', { reservationId: resCleanup, amount: 1, method: 'paypal' });
  const result = await call('PUT', `/payments/${created.body.id}/pay`, {});
  expectStatus(result, 200);
  assert.equal(result.body.status, 'paid');
  assert.equal(result.body.notificationSent, false);
  assert.equal(result.body.reservationPaid, false);
});

async function main() {
  mock = await startMock(MOCK_PORT);
  await startService();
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
