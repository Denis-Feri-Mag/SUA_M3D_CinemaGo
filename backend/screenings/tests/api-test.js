// API test for the screenings service. No test framework, only Node itself.
//
// Run:  npm test   (calls send X-User-Id and X-User-Role like Traefik does)
//   Starts the fake movies service (tests/mock-services.js) and the service itself, then calls every endpoint.
//   Needs a database: TEST_DB_URL (or DB_URL), default is the dev database on localhost:5434.
//
// Against a running service (for example docker-compose.matea-test.yml):
//   set BASE_URL=http://localhost:8083 && node tests/api-test.js
//   That service must use its own fake movies service (movies 1 to 5 exist, 6 is broken).
//   The "movies service stopped" test only runs when this script starts the service itself.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { startMock, UNKNOWN_MOVIE, BROKEN_MOVIE } = require('./mock-services');

const MOCK_PORT = Number(process.env.MOCK_PORT) || 9103;
const SERVICE_PORT = 18083;
let baseUrl = process.env.BASE_URL;
let child;
let mock;

// Headers of a logged in user, like Traefik sets them after checking the token
function as(userId, role = 'user') {
  return { 'X-User-Id': userId, 'X-User-Role': role };
}
const ADMIN = as(randomUUID(), 'admin');
const USER = as(randomUUID());

// Calls are made as an admin unless other headers are given ({} = not logged in)
async function call(method, urlPath, body, headers = ADMIN) {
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
    || 'postgres://m3d_screenings:changeme@localhost:5434/m3d_screenings';
  child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(SERVICE_PORT), DB_URL: dbUrl, MOVIES_URL: `http://127.0.0.1:${MOCK_PORT}` },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  baseUrl = `http://127.0.0.1:${SERVICE_PORT}`;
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

// Random reservation ids, so repeated runs do not meet old bookings in the database
const reservation = 100000 + Math.floor(Math.random() * 1000000000);
const [resA, resB, resC] = [reservation, reservation + 1, reservation + 2];

const validScreening = { movieId: 1, hall: 'Hall 1', startsAt: '2026-11-20T18:30:00Z', price: 9.5 };
let screening; // default hall size, 5 x 8
let small; // 2 rows x 3 seats, for the booking tests

test('GET /health and the docs', async () => {
  const health = await call('GET', '/health');
  expectStatus(health, 200);
  assert.deepEqual(health.body, { status: 'ok' });
  const spec = await call('GET', '/openapi.json');
  expectStatus(spec, 200);
  assert.ok(spec.body.paths['/screenings'], 'spec has /screenings');
  expectStatus(await call('GET', '/docs/'), 200);
});

test('POST /screenings creates a screening with the default hall size', async () => {
  const result = await call('POST', '/screenings', validScreening);
  expectStatus(result, 201);
  screening = result.body;
  assert.ok(Number.isInteger(screening.id));
  assert.equal(result.headers.get('location'), `/screenings/${screening.id}`);
  assert.equal(screening.movieId, 1);
  assert.equal(screening.hall, 'Hall 1');
  assert.equal(new Date(screening.startsAt).toISOString(), '2026-11-20T18:30:00.000Z');
  assert.equal(screening.price, 9.5, 'price is a number, not "9.50"');
  assert.equal(screening.seatRows, 5);
  assert.equal(screening.seatsPerRow, 8);
  assert.ok(screening.createdAt);

  const custom = await call('POST', '/screenings', { ...validScreening, movieId: 2, hall: '  Small  ', seatRows: 2, seatsPerRow: 3 });
  expectStatus(custom, 201);
  small = custom.body;
  assert.equal(small.hall, 'Small', 'hall is trimmed');
  assert.equal(small.seatRows, 2);
  assert.equal(small.seatsPerRow, 3);
});

test('POST /screenings checks the body', async () => {
  const cases = [
    [[1, 2], 'body must be a json object'],
    [{ ...validScreening, movieId: 'abc' }, 'movieId must be a positive integer'],
    [{ ...validScreening, movieId: 0 }, 'movieId must be a positive integer'],
    [{ ...validScreening, hall: '   ' }, 'hall must be 1 to 50 characters'],
    [{ ...validScreening, hall: 'x'.repeat(51) }, 'hall must be 1 to 50 characters'],
    [{ ...validScreening, startsAt: '20.11.2026' }, 'startsAt must be a date like 2026-11-20T18:30:00Z'],
    [{ ...validScreening, startsAt: '2026-11-20T18:30:00' }, 'startsAt must be a date like 2026-11-20T18:30:00Z'],
    [{ ...validScreening, price: -1 }, 'price must be a number from 0 to 9999.99 with at most 2 decimals'],
    [{ ...validScreening, price: 1.234 }, 'price must be a number from 0 to 9999.99 with at most 2 decimals'],
    [{ ...validScreening, price: '9.50' }, 'price must be a number from 0 to 9999.99 with at most 2 decimals'],
    [{ ...validScreening, seatRows: 27 }, 'seatRows must be a whole number from 1 to 26'],
    [{ ...validScreening, seatsPerRow: 0 }, 'seatsPerRow must be a whole number from 1 to 50'],
  ];
  for (const [body, message] of cases) {
    expectError(await call('POST', '/screenings', body), 400, message);
  }
  expectError(await call('POST', '/screenings', '{"movieId": 1,'), 400, 'invalid json');
});

test('POST /screenings asks the movies service', async () => {
  expectError(await call('POST', '/screenings', { ...validScreening, movieId: UNKNOWN_MOVIE }), 404, 'movie not found');
  expectError(await call('POST', '/screenings', { ...validScreening, movieId: BROKEN_MOVIE }), 503, 'movies service unavailable');
});

test('GET /screenings/:id', async () => {
  const result = await call('GET', `/screenings/${screening.id}`, undefined, {});
  expectStatus(result, 200);
  assert.deepEqual(result.body, screening);
  expectError(await call('GET', '/screenings/2147483647'), 404, 'screening not found');
  expectError(await call('GET', '/screenings/abc'), 400, 'id must be a positive integer');
  expectError(await call('GET', '/screenings/0'), 400, 'id must be a positive integer');
});

test('GET /screenings lists with movieId filter and pages', async () => {
  const all = await call('GET', '/screenings');
  expectStatus(all, 200);
  assert.equal(all.body.page, 1);
  assert.equal(all.body.pageSize, 20);
  assert.ok(all.body.total >= 2);

  const forMovie = await call('GET', '/screenings?movieId=2&pageSize=100');
  expectStatus(forMovie, 200);
  assert.ok(forMovie.body.items.every((item) => item.movieId === 2), 'only movie 2');
  assert.ok(forMovie.body.items.some((item) => item.id === small.id), 'the new screening is listed');

  const onePage = await call('GET', '/screenings?pageSize=1&page=2');
  expectStatus(onePage, 200);
  assert.equal(onePage.body.items.length, 1);
  assert.equal(onePage.body.page, 2);
  assert.equal(onePage.body.pageSize, 1);

  expectError(await call('GET', '/screenings?page=0'), 400, 'page must be a positive integer');
  expectError(await call('GET', '/screenings?pageSize=101'), 400, 'pageSize must be 1 to 100');
  expectError(await call('GET', '/screenings?movieId=abc'), 400, 'movieId must be a positive integer');
});

test('GET /screenings/:id/seats shows the whole hall', async () => {
  const result = await call('GET', `/screenings/${screening.id}/seats`);
  expectStatus(result, 200);
  assert.equal(result.body.screeningId, screening.id);
  assert.equal(result.body.totalSeats, 40);
  assert.equal(result.body.freeSeats, 40);
  assert.deepEqual(result.body.seats[0], { row: 1, number: 1, free: true });
  assert.deepEqual(result.body.seats[8], { row: 2, number: 1, free: true }, 'row by row');
  assert.deepEqual(result.body.seats.at(-1), { row: 5, number: 8, free: true });
  expectError(await call('GET', '/screenings/2147483647/seats'), 404, 'screening not found');
});

test('only an admin can create, change and delete screenings', async () => {
  const cases = [
    ['POST', '/screenings', validScreening],
    ['PUT', `/screenings/${screening.id}`, validScreening],
    ['DELETE', `/screenings/${screening.id}`, undefined],
  ];
  for (const [method, url, body] of cases) {
    expectError(await call(method, url, body, {}), 401, 'authentication required');
    expectError(await call(method, url, body, as('not-a-uuid', 'admin')), 401, 'authentication required');
    expectError(await call(method, url, body, as(randomUUID(), 'boss')), 401, 'authentication required');
    expectError(await call(method, url, body, { 'X-User-Id': randomUUID() }), 401, 'authentication required');
    expectError(await call(method, url, body, USER), 403, 'admin required');
  }
  assert.equal((await call('GET', `/screenings/${screening.id}`)).body.hall, 'Hall 1', 'nothing changed');
});

test('booking, changing and freeing seats needs a logged in user', async () => {
  const url = `/screenings/${small.id}/bookings`;
  expectError(await call('POST', url, { reservationId: resA, seats: [{ row: 1, number: 1 }] }, {}), 401, 'authentication required');
  expectError(await call('PUT', `${url}/${resA}`, { seats: [{ row: 1, number: 1 }] }, {}), 401, 'authentication required');
  expectError(await call('DELETE', `${url}/${resA}`, undefined, {}), 401, 'authentication required');
  assert.equal((await call('GET', `/screenings/${small.id}/seats`, undefined, {})).body.freeSeats, 6, 'GET needs no user');
});

test('POST /screenings/:id/bookings books seats', async () => {
  const result = await call('POST', `/screenings/${small.id}/bookings`, { reservationId: resA, seats: [{ row: 2, number: 1 }, { row: 1, number: 2 }, { row: 1, number: 1 }] }, USER);
  expectStatus(result, 201);
  assert.equal(result.headers.get('location'), `/screenings/${small.id}/bookings/${resA}`);
  assert.deepEqual(result.body, { screeningId: small.id, reservationId: resA, seats: [{ row: 1, number: 1 }, { row: 1, number: 2 }, { row: 2, number: 1 }] });

  const seats = (await call('GET', `/screenings/${small.id}/seats`)).body;
  assert.equal(seats.freeSeats, 3);
  assert.deepEqual(seats.seats.filter((s) => !s.free).map(({ row, number }) => ({ row, number })), [{ row: 1, number: 1 }, { row: 1, number: 2 }, { row: 2, number: 1 }]);
});

test('POST /screenings/:id/bookings refuses taken seats and bad input', async () => {
  const taken = await call('POST', `/screenings/${small.id}/bookings`, { reservationId: resB, seats: [{ row: 1, number: 3 }, { row: 1, number: 2 }, { row: 2, number: 1 }] });
  expectError(taken, 409, 'seat already taken');
  assert.deepEqual(taken.body.takenSeats, [{ row: 1, number: 2 }, { row: 2, number: 1 }]);
  assert.equal((await call('GET', `/screenings/${small.id}/seats`)).body.freeSeats, 3, 'A3 was not booked either');

  expectError(await call('POST', `/screenings/${small.id}/bookings`, { reservationId: resA, seats: [{ row: 2, number: 3 }] }),
    409, 'reservation already has seats in this screening');

  const url = `/screenings/${small.id}/bookings`;
  expectError(await call('POST', url, { reservationId: resB, seats: [{ row: 3, number: 1 }] }), 400, 'seat row 3 number 1 does not exist in this screening');
  expectError(await call('POST', url, { reservationId: resB, seats: [{ row: 1, number: 4 }] }), 400, 'seat row 1 number 4 does not exist in this screening');
  expectError(await call('POST', url, { reservationId: resB, seats: [{ row: 0, number: 1 }] }), 400, 'seat row 0 number 1 does not exist in this screening');
  const badSeat = 'every seat must be like { "row": 1, "number": 2 }';
  expectError(await call('POST', url, { reservationId: resB, seats: ['A3'] }), 400, badSeat);
  expectError(await call('POST', url, { reservationId: resB, seats: [{ row: 1 }] }), 400, badSeat);
  expectError(await call('POST', url, { reservationId: resB, seats: [{ row: '1', number: 3 }] }), 400, badSeat);
  expectError(await call('POST', url, { reservationId: resB, seats: [{ row: 1.5, number: 3 }] }), 400, badSeat);
  expectError(await call('POST', url, { reservationId: resB, seats: [null] }), 400, badSeat);
  expectError(await call('POST', url, { reservationId: resB, seats: [{ row: 1, number: 3 }, { row: 1, number: 3 }] }), 400, 'seats must not repeat');
  expectError(await call('POST', url, { reservationId: resB, seats: [] }), 400, 'seats must be a list of 1 to 10 seats like [{ "row": 1, "number": 2 }]');
  expectError(await call('POST', url, { reservationId: 'x', seats: [{ row: 1, number: 3 }] }), 400, 'reservationId must be a positive integer');
  expectError(await call('POST', '/screenings/2147483647/bookings', { reservationId: resB, seats: [{ row: 1, number: 1 }] }), 404, 'screening not found');
});

test('two bookings for the same seat at the same time: only one wins', async () => {
  const url = `/screenings/${small.id}/bookings`;
  const results = await Promise.all([
    call('POST', url, { reservationId: resB, seats: [{ row: 1, number: 3 }] }),
    call('POST', url, { reservationId: resC, seats: [{ row: 1, number: 3 }] }),
  ]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409], results.map((r) => r.text).join(' | '));
  // Free A3 again for the next tests
  const winner = results.find((r) => r.status === 201).body.reservationId;
  expectStatus(await call('DELETE', `/screenings/${small.id}/bookings/${winner}`), 204);
});

test('GET /screenings/:id/bookings/:reservationId', async () => {
  const result = await call('GET', `/screenings/${small.id}/bookings/${resA}`);
  expectStatus(result, 200);
  assert.deepEqual(result.body, { screeningId: small.id, reservationId: resA, seats: [{ row: 1, number: 1 }, { row: 1, number: 2 }, { row: 2, number: 1 }] });
  expectError(await call('GET', `/screenings/${small.id}/bookings/${resB}`), 404, 'booking not found');
  expectError(await call('GET', `/screenings/2147483647/bookings/${resA}`), 404, 'screening not found');
  expectError(await call('GET', `/screenings/${small.id}/bookings/abc`), 400, 'reservationId must be a positive integer');
});

test('PUT /screenings/:id/bookings/:reservationId replaces the seats', async () => {
  // Keeps A1, gives back A2 and B1, takes B2
  const result = await call('PUT', `/screenings/${small.id}/bookings/${resA}`, { seats: [{ row: 2, number: 2 }, { row: 1, number: 1 }] }, USER);
  expectStatus(result, 200);
  assert.deepEqual(result.body, { screeningId: small.id, reservationId: resA, seats: [{ row: 1, number: 1 }, { row: 2, number: 2 }] });

  expectStatus(await call('POST', `/screenings/${small.id}/bookings`, { reservationId: resB, seats: [{ row: 2, number: 3 }] }), 201);

  // B3 is taken by resB: nothing changes for resA
  const taken = await call('PUT', `/screenings/${small.id}/bookings/${resA}`, { seats: [{ row: 1, number: 1 }, { row: 2, number: 3 }] });
  expectError(taken, 409, 'seat already taken');
  assert.deepEqual(taken.body.takenSeats, [{ row: 2, number: 3 }]);
  assert.deepEqual((await call('GET', `/screenings/${small.id}/bookings/${resA}`)).body.seats, [{ row: 1, number: 1 }, { row: 2, number: 2 }], 'old seats are kept');

  expectError(await call('PUT', `/screenings/${small.id}/bookings/${resC}`, { seats: [{ row: 1, number: 3 }] }), 404, 'booking not found');
  expectError(await call('PUT', `/screenings/2147483647/bookings/${resA}`, { seats: [{ row: 1, number: 3 }] }), 404, 'screening not found');
  expectError(await call('PUT', `/screenings/${small.id}/bookings/${resA}`, { seats: [{ row: 26, number: 1 }] }), 400, 'seat row 26 number 1 does not exist in this screening');
});

test('PUT /screenings/:id changes movie, hall, time and price', async () => {
  const changes = { movieId: 3, hall: 'Hall 2', startsAt: '2026-12-01T20:00:00Z', price: 12 };
  const result = await call('PUT', `/screenings/${screening.id}`, changes);
  expectStatus(result, 200);
  assert.equal(result.body.movieId, 3);
  assert.equal(result.body.hall, 'Hall 2');
  assert.equal(new Date(result.body.startsAt).toISOString(), '2026-12-01T20:00:00.000Z');
  assert.equal(result.body.price, 12);
  assert.equal(result.body.seatRows, 5, 'hall size stays');
  assert.deepEqual((await call('GET', `/screenings/${screening.id}`)).body, result.body);

  expectError(await call('PUT', `/screenings/${screening.id}`, { ...changes, movieId: UNKNOWN_MOVIE }), 404, 'movie not found');
  expectError(await call('PUT', `/screenings/${screening.id}`, { ...changes, price: 1.001 }), 400,
    'price must be a number from 0 to 9999.99 with at most 2 decimals');
  expectError(await call('PUT', '/screenings/2147483647', changes), 404, 'screening not found');
});

test('DELETE /screenings/:id/bookings/:reservationId frees the seats', async () => {
  expectStatus(await call('DELETE', `/screenings/${small.id}/bookings/${resB}`, undefined, USER), 204);
  expectError(await call('DELETE', `/screenings/${small.id}/bookings/${resB}`), 404, 'booking not found');
  expectError(await call('DELETE', `/screenings/2147483647/bookings/${resB}`), 404, 'screening not found');
  assert.equal((await call('GET', `/screenings/${small.id}/seats`)).body.freeSeats, 4);
});

test('DELETE /screenings/:id only without bookings', async () => {
  expectError(await call('DELETE', `/screenings/${small.id}`), 409, 'screening has bookings');
  expectStatus(await call('DELETE', `/screenings/${small.id}/bookings/${resA}`), 204);
  expectStatus(await call('DELETE', `/screenings/${small.id}`), 204);
  expectError(await call('GET', `/screenings/${small.id}`), 404, 'screening not found');
  expectError(await call('DELETE', `/screenings/${small.id}`), 404, 'screening not found');

  expectStatus(await call('DELETE', `/screenings/${screening.id}`), 204);
});

test('unknown paths give 404 json', async () => {
  expectError(await call('GET', '/nothing/here', undefined, {}), 404, 'not found');
});

// When we started the service ourselves we can also stop the fake movies service completely
if (!process.env.BASE_URL) {
  test('movies service stopped: 503', async () => {
    await new Promise((resolve) => { mock.closeAllConnections(); mock.close(resolve); });
    expectError(await call('POST', '/screenings', validScreening), 503, 'movies service unavailable');
  });
}

async function main() {
  if (!baseUrl) {
    mock = await startMock(MOCK_PORT);
    await startService();
  }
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
