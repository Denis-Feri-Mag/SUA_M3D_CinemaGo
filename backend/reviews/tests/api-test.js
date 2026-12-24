// API test for the reviews service. No test framework, only Node itself.
//
// Run:  npm test
//   Starts the fake movies service (tests/mock-services.js) and the service itself, then calls every endpoint.
//   Needs a database: TEST_DB_URL (or DB_URL), default is the dev database on localhost:5437.
//
// Against a running service (for example in Docker):
//   set BASE_URL=http://localhost:8086 && node tests/api-test.js                          (direct)
//   set BASE_URL=http://localhost:8080/api && set GATEWAY=true && node tests/api-test.js   (through Traefik)
//   The service must use the fake movies service: MOVIES_URL=http://host.docker.internal:9102 (or localhost:9102 when local).
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { startMock, heartbeats, UNKNOWN_MOVIE, BROKEN_MOVIE, SLOW_MOVIE } = require('./mock-services');

const MOCK_PORT = Number(process.env.MOCK_PORT) || 9102;
const GATEWAY = process.env.GATEWAY === 'true';
let baseUrl = process.env.BASE_URL;
let child;
let mock;

// Headers of a logged in user. Through the gateway Traefik reads the token ("user-<uuid>" or "admin-<uuid>"
// is accepted by the fake service) and sets X-User-Id itself. Direct calls send the headers by hand.
function as(userId, role = 'user') {
  return GATEWAY
    ? { Authorization: `Bearer ${role}-${userId}` }
    : { 'X-User-Id': userId, 'X-User-Role': role };
}

// /health, /docs and /openapi.json are at /api/reviews/... on the gateway, the API paths are at /api/...
function meta(urlPath) {
  return GATEWAY ? `/reviews${urlPath}` : urlPath;
}

async function call(method, urlPath, body, headers = {}) {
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
    || 'postgres://m3d_reviews:changeme@localhost:5437/m3d_reviews';
  child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], {
    env: { ...process.env, PORT: '18086', DB_URL: dbUrl, MOVIES_URL: `http://127.0.0.1:${MOCK_PORT}`,
      // Heartbeats (Naloga 5): one to the fake heartbeat service in the mock, one to a port where
      // nothing listens (only a WARN), the other two are empty and skipped
      HEARTBEAT_URL_MILA: `http://127.0.0.1:${MOCK_PORT}/`,
      HEARTBEAT_URL_DENIS: 'http://127.0.0.1:18079',
      HEARTBEAT_URL_MATEA: '',
      HEARTBEAT_URL_MARIJA: ' ',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  baseUrl = 'http://127.0.0.1:18086';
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

// Random movie ids, so repeated runs do not meet old reviews in the database
const movie = 100000 + Math.floor(Math.random() * 1000000);
const emptyMovie = movie + 1;
const [alice, bob, carol, admin] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
let aliceReview;
let bobReview;
let carolReview;

test('health, openapi.json and swagger ui', async () => {
  const health = await call('GET', '/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.status, 'ok');

  const spec = await call('GET', '/openapi.json');
  assert.equal(spec.status, 200);
  assert.equal(spec.body.openapi, '3.0.3');
  const operations = Object.entries(spec.body.paths)
    .flatMap(([route, item]) => Object.keys(item).map((method) => `${method} ${route}`));
  for (const expected of [
    'get /reviews/{id}', 'get /reviews/movie/{movieId}', 'get /reviews/movie/{movieId}/summary',
    'post /reviews', 'post /reviews/{id}/like', 'put /reviews/{id}', 'put /reviews/{id}/visibility',
    'delete /reviews/{id}', 'delete /reviews/movie/{movieId}',
  ]) assert.ok(operations.includes(expected), `openapi.json misses ${expected}`);

  const docs = await call('GET', '/docs/');
  assert.equal(docs.status, 200);
  assert.match(docs.text, /swagger-ui/i);
});

test('POST /reviews creates reviews (reviewer = X-User-Id)', async () => {
  const result = await call('POST', '/reviews', { movieId: movie, rating: 5, comment: 'Great movie' }, as(alice));
  assert.equal(result.status, 201, result.text);
  aliceReview = result.body;
  assert.equal(aliceReview.movieId, movie);
  assert.equal(aliceReview.userId, alice);
  assert.equal(aliceReview.rating, 5);
  assert.equal(aliceReview.comment, 'Great movie');
  assert.equal(aliceReview.likes, 0);
  assert.equal(aliceReview.isHidden, false);
  assert.match(aliceReview.createdAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(aliceReview.updatedAt, aliceReview.createdAt);

  // comment is optional
  const bobResult = await call('POST', '/reviews', { movieId: movie, rating: 4 }, as(bob));
  assert.equal(bobResult.status, 201, bobResult.text);
  assert.equal(bobResult.body.comment, '');
  bobReview = bobResult.body;
  const carolResult = await call('POST', '/reviews', { movieId: movie, rating: 3, comment: 'x'.repeat(1000) }, as(carol));
  assert.equal(carolResult.status, 201, carolResult.text);
  carolReview = carolResult.body;
});

if (!GATEWAY) {
  test('POST /reviews without X-User-Id uses userId from the body (direct calls)', async () => {
    const user = randomUUID();
    const result = await call('POST', '/reviews', { movieId: emptyMovie + 10, rating: 2, userId: user.toUpperCase() });
    assert.equal(result.status, 201, result.text);
    assert.equal(result.body.userId, user);
    expectError(await call('POST', '/reviews', { movieId: emptyMovie + 10, rating: 2 }), 400, 'userId must be a valid uuid');
    expectError(await call('POST', '/reviews', { movieId: emptyMovie + 10, rating: 2, userId: 'abc' }), 400, 'userId must be a valid uuid');
    expectError(await call('POST', '/reviews', { movieId: emptyMovie + 10, rating: 2 }, { 'X-User-Id': 'abc' }), 400, 'X-User-Id header must be a valid uuid');
    await call('DELETE', `/reviews/movie/${emptyMovie + 10}`);
  });
}

test('POST /reviews rejects bad input with 400', async () => {
  const post = (body) => call('POST', '/reviews', body, as(randomUUID()));
  expectError(await post({ rating: 5 }), 400, 'movieId is required');
  expectError(await post({ movieId: 'abc', rating: 5 }), 400, 'movieId must be an integer from 1 to 2147483647');
  expectError(await post({ movieId: 0, rating: 5 }), 400, 'movieId must be an integer from 1 to 2147483647');
  expectError(await post({ movieId: movie }), 400, 'rating is required');
  expectError(await post({ movieId: movie, rating: 0 }), 400, 'rating must be an integer from 1 to 5');
  expectError(await post({ movieId: movie, rating: 6 }), 400, 'rating must be an integer from 1 to 5');
  expectError(await post({ movieId: movie, rating: 3.5 }), 400, 'rating must be an integer from 1 to 5');
  expectError(await post({ movieId: movie, rating: '5' }), 400, 'rating must be an integer from 1 to 5');
  expectError(await post({ movieId: movie, rating: 5, comment: 'x'.repeat(1001) }), 400, 'comment must have at most 1000 characters');
  expectError(await post({ movieId: movie, rating: 5, comment: 42 }), 400, 'comment must have at most 1000 characters');
  expectError(await call('POST', '/reviews', '{broken', as(randomUUID())), 400, 'body is not valid json');
  expectError(await post([]), 400, 'body must be a json object');
});

test('POST /reviews: duplicate gives 409', async () => {
  expectError(await call('POST', '/reviews', { movieId: movie, rating: 1 }, as(alice)), 409, 'you already reviewed this movie');
  // the same user can review another movie
  const other = await call('POST', '/reviews', { movieId: emptyMovie + 20, rating: 1 }, as(alice));
  assert.equal(other.status, 201, other.text);
  await call('DELETE', `/reviews/${other.body.id}`, undefined, as(alice));
});

test('POST /reviews: unknown movie gives 404, movies problems give 503', async () => {
  const post = (movieId) => call('POST', '/reviews', { movieId, rating: 5 }, as(randomUUID()));
  expectError(await post(UNKNOWN_MOVIE), 404, 'movie does not exist');
  expectError(await post(BROKEN_MOVIE), 503, 'movies service unavailable');
  const started = Date.now();
  expectError(await post(SLOW_MOVIE), 503, 'movies service unavailable');
  const took = Date.now() - started;
  assert.ok(took >= 2900 && took < 4500, `timeout should be about 3 s, was ${took} ms`);
});

test('GET /reviews/:id', async () => {
  const result = await call('GET', `/reviews/${aliceReview.id}`);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, aliceReview);
  expectError(await call('GET', '/reviews/2000000000'), 404, 'review not found');
  expectError(await call('GET', '/reviews/abc'), 400, 'id must be a positive integer');
  expectError(await call('GET', '/reviews/0'), 400, 'id must be a positive integer');
});

test('GET /reviews/movie/:movieId with pagination', async () => {
  const all = await call('GET', `/reviews/movie/${movie}`);
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 3);
  assert.equal(all.body.page, 1);
  assert.equal(all.body.pageSize, 20);
  assert.deepEqual(all.body.items.map((item) => item.id), [carolReview.id, bobReview.id, aliceReview.id], 'newest first');

  const page2 = await call('GET', `/reviews/movie/${movie}?page=2&pageSize=2`);
  assert.equal(page2.body.items.length, 1);
  assert.equal(page2.body.total, 3);
  assert.equal(page2.body.page, 2);
  assert.equal(page2.body.pageSize, 2);

  const empty = await call('GET', `/reviews/movie/${emptyMovie}`);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { items: [], page: 1, pageSize: 20, total: 0 });

  expectError(await call('GET', `/reviews/movie/${movie}?page=0`), 400, 'page must be an integer of 1 or more');
  expectError(await call('GET', `/reviews/movie/${movie}?pageSize=101`), 400, 'pageSize must be an integer from 1 to 100');
  expectError(await call('GET', `/reviews/movie/${movie}?includeHidden=maybe`), 400, 'includeHidden must be true or false');
  expectError(await call('GET', '/reviews/movie/abc'), 400, 'movieId must be a positive integer');
});

test('GET /reviews/movie/:movieId/summary', async () => {
  const result = await call('GET', `/reviews/movie/${movie}/summary`);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { movieId: movie, count: 3, averageRating: 4 }); // (5 + 4 + 3) / 3
  const none = await call('GET', `/reviews/movie/${emptyMovie}/summary`);
  assert.deepEqual(none.body, { movieId: emptyMovie, count: 0, averageRating: null });
  expectError(await call('GET', '/reviews/movie/abc/summary'), 400, 'movieId must be a positive integer');
});

test('POST /reviews/:id/like adds one like, also at the same time', async () => {
  const first = await call('POST', `/reviews/${aliceReview.id}/like`, undefined, as(bob));
  assert.equal(first.status, 200);
  assert.equal(first.body.likes, 1);
  await Promise.all(Array.from({ length: 10 }, () => call('POST', `/reviews/${aliceReview.id}/like`, undefined, as(bob))));
  const after = await call('GET', `/reviews/${aliceReview.id}`);
  assert.equal(after.body.likes, 11, 'no like is lost');
  expectError(await call('POST', '/reviews/2000000000/like', undefined, as(bob)), 404, 'review not found');
  expectError(await call('POST', '/reviews/abc/like', undefined, as(bob)), 400, 'id must be a positive integer');
});

test('PUT /reviews/:id changes rating and comment', async () => {
  await new Promise((resolve) => setTimeout(resolve, 1100)); // so updatedAt differs from createdAt
  const result = await call('PUT', `/reviews/${bobReview.id}`, { rating: 2, comment: 'Changed my mind' }, as(bob));
  assert.equal(result.status, 200, result.text);
  assert.equal(result.body.rating, 2);
  assert.equal(result.body.comment, 'Changed my mind');
  assert.equal(result.body.createdAt, bobReview.createdAt);
  assert.ok(result.body.updatedAt > bobReview.updatedAt, 'updatedAt moves forward');
  bobReview = result.body;

  // someone else is not allowed, an admin is
  expectError(await call('PUT', `/reviews/${bobReview.id}`, { rating: 1 }, as(alice)), 403, 'you can only change your own review');
  const byAdmin = await call('PUT', `/reviews/${bobReview.id}`, { rating: 4, comment: 'Moderated' }, as(admin, 'admin'));
  assert.equal(byAdmin.status, 200, byAdmin.text);
  assert.equal(byAdmin.body.rating, 4);
  assert.equal(byAdmin.body.userId, bob, 'the author stays the same');
  bobReview = byAdmin.body;

  // a missing comment becomes empty
  const noComment = await call('PUT', `/reviews/${bobReview.id}`, { rating: 4 }, as(bob));
  assert.equal(noComment.body.comment, '');

  const put = (id, body, who = as(bob)) => call('PUT', `/reviews/${id}`, body, who);
  expectError(await put(bobReview.id, {}), 400, 'rating is required');
  expectError(await put(bobReview.id, { rating: 9 }), 400, 'rating must be an integer from 1 to 5');
  expectError(await put(bobReview.id, { rating: 3, comment: 'x'.repeat(1001) }), 400, 'comment must have at most 1000 characters');
  expectError(await put('abc', { rating: 3 }), 400, 'id must be a positive integer');
  expectError(await put(2000000000, { rating: 3 }), 404, 'review not found');
});

test('PUT /reviews/:id/visibility hides and shows a review (admin)', async () => {
  const hide = (id, body, who) => call('PUT', `/reviews/${id}/visibility`, body, who);
  expectError(await hide(carolReview.id, { isHidden: true }, as(carol)), 403, 'only an admin can do this');

  const hidden = await hide(carolReview.id, { isHidden: true }, as(admin, 'admin'));
  assert.equal(hidden.status, 200, hidden.text);
  assert.equal(hidden.body.isHidden, true);

  const list = await call('GET', `/reviews/movie/${movie}`);
  assert.equal(list.body.total, 2);
  assert.ok(list.body.items.every((item) => !item.isHidden));
  const withHidden = await call('GET', `/reviews/movie/${movie}?includeHidden=true`);
  assert.equal(withHidden.body.total, 3);
  const summary = await call('GET', `/reviews/movie/${movie}/summary`);
  assert.equal(summary.body.count, 2, 'hidden reviews are not counted');
  assert.equal(summary.body.averageRating, 4.5); // (5 + 4) / 2

  const shown = await hide(carolReview.id, { isHidden: false }, as(admin, 'admin'));
  assert.equal(shown.body.isHidden, false);
  assert.equal((await call('GET', `/reviews/movie/${movie}`)).body.total, 3);

  expectError(await hide(carolReview.id, { isHidden: 'yes' }, as(admin, 'admin')), 400, 'isHidden must be true or false');
  expectError(await hide(carolReview.id, {}, as(admin, 'admin')), 400, 'isHidden must be true or false');
  expectError(await hide('abc', { isHidden: true }, as(admin, 'admin')), 400, 'id must be a positive integer');
  expectError(await hide(2000000000, { isHidden: true }, as(admin, 'admin')), 404, 'review not found');
});

test('DELETE /reviews/:id (author or admin)', async () => {
  const extra = await call('POST', '/reviews', { movieId: emptyMovie + 30, rating: 3 }, as(alice));
  assert.equal(extra.status, 201, extra.text);
  expectError(await call('DELETE', `/reviews/${extra.body.id}`, undefined, as(bob)), 403, 'you can only change your own review');

  const result = await call('DELETE', `/reviews/${extra.body.id}`, undefined, as(alice));
  assert.equal(result.status, 204);
  assert.equal(result.text, '');
  expectError(await call('GET', `/reviews/${extra.body.id}`), 404, 'review not found');
  expectError(await call('DELETE', `/reviews/${extra.body.id}`, undefined, as(alice)), 404, 'review not found');
  expectError(await call('DELETE', '/reviews/abc', undefined, as(alice)), 400, 'id must be a positive integer');

  // an admin may delete any review
  const again = await call('POST', '/reviews', { movieId: emptyMovie + 30, rating: 3 }, as(alice));
  assert.equal((await call('DELETE', `/reviews/${again.body.id}`, undefined, as(admin, 'admin'))).status, 204);
});

test('DELETE /reviews/movie/:movieId deletes all reviews of a movie (admin)', async () => {
  expectError(await call('DELETE', `/reviews/movie/${movie}`, undefined, as(alice)), 403, 'only an admin can do this');
  assert.equal((await call('GET', `/reviews/movie/${movie}`)).body.total, 3, 'nothing was deleted');

  const result = await call('DELETE', `/reviews/movie/${movie}`, undefined, as(admin, 'admin'));
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { deleted: 3 });
  assert.equal((await call('GET', `/reviews/movie/${movie}`)).body.total, 0);
  assert.deepEqual((await call('DELETE', `/reviews/movie/${movie}`, undefined, as(admin, 'admin'))).body, { deleted: 0 });
  expectError(await call('DELETE', '/reviews/movie/abc', undefined, as(admin, 'admin')), 400, 'movieId must be a positive integer');
});

test('unknown paths give 404 json', async () => {
  expectError(await call('GET', '/reviews/nothing/here'), 404, 'not found');
});

if (GATEWAY) {
  test('through the gateway GET is public, writing needs a token', async () => {
    assert.equal((await call('GET', `/reviews/movie/${movie}`)).status, 200);
    assert.equal((await call('GET', `/reviews/movie/${movie}/summary`)).status, 200);
    assert.equal((await call('POST', '/reviews', { movieId: movie, rating: 5 })).status, 401);
    assert.equal((await call('DELETE', '/reviews/1')).status, 401);
    assert.equal((await call('POST', '/reviews', { movieId: movie, rating: 5 }, { Authorization: 'Bearer nonsense' })).status, 401);
  });
}

// In direct mode we can also stop the fake movies service completely
if (!GATEWAY) {
  test('movies service stopped: 503', async () => {
    await new Promise((resolve) => { mock.closeAllConnections(); mock.close(resolve); });
    expectError(await call('POST', '/reviews', { movieId: movie, rating: 5 }, as(randomUUID())), 503, 'movies service unavailable');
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
  assert.equal(heartbeat.imeStoritve, 'reviews-service');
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
