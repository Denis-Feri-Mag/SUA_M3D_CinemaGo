// A fake movies service for tests, so we do not need the real one.
//
//   GET /movies/{id}  -> 200 for any movie, except these special ids:
//       2000000000   404 (movie does not exist)
//       2000000001   500 (movies is broken)
//       2000000002   no answer for 5 seconds (our timeout is 3)
//   POST /heartbeat  -> fake heartbeat service (Naloga 5), saves the body, answers 201
//   GET /auth/verify -> what Traefik calls to check a token. Tokens are
//       "user-<uuid>" or "admin-<uuid>", the answer sets X-User-Id and X-User-Role.
//
// Run it alone (for the Docker tests):  node tests/mock-services.js   (port MOCK_PORT, default 9102)
// api-test.js also starts it by itself.
const http = require('http');

const UNKNOWN_MOVIE = 2000000000;
const BROKEN_MOVIE = 2000000001;
const SLOW_MOVIE = 2000000002;

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

const heartbeats = []; // bodies of POST /heartbeat

function handler(req, res) {
  const url = new URL(req.url, 'http://mock');

  if (req.method === 'POST' && url.pathname === '/heartbeat') {
    let text = '';
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => {
      heartbeats.push(JSON.parse(text));
      send(res, 201, {});
    });
    return;
  }

  const movieMatch = url.pathname.match(/^\/movies\/([0-9]+)$/);
  if (req.method === 'GET' && movieMatch) {
    const id = Number(movieMatch[1]);
    if (id === UNKNOWN_MOVIE) return send(res, 404, { error: 'movie not found' });
    if (id === BROKEN_MOVIE) return send(res, 500, { error: 'database error' });
    if (id === SLOW_MOVIE) return setTimeout(() => send(res, 200, { id }), 5000);
    return send(res, 200, { id, title: 'Mock Movie' });
  }

  if (req.method === 'GET' && url.pathname === '/auth/verify') {
    const token = (req.headers.authorization || '').replace(/^Bearer /, '');
    const match = token.match(/^(user|admin)-([0-9a-f-]{36})$/i);
    if (!match) return send(res, 401, { error: 'missing or invalid token' });
    return send(res, 200, { ok: true }, { 'X-User-Id': match[2].toLowerCase(), 'X-User-Role': match[1].toLowerCase() });
  }

  send(res, 404, { error: 'not found' });
}

function startMock(port) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(port, '0.0.0.0', () => resolve(server));
  });
}

module.exports = { startMock, heartbeats, UNKNOWN_MOVIE, BROKEN_MOVIE, SLOW_MOVIE };

if (require.main === module) {
  const port = Number(process.env.MOCK_PORT) || 9102;
  startMock(port).then(() => console.log(`mock movies service on port ${port}`));
}
