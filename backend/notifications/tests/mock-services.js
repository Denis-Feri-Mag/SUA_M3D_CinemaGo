// A fake users service for tests, so we do not need the real one.
//
//   GET /users/{id}  -> 200 for any user, except these special ids:
//       ffffffff-ffff-4fff-8fff-ffffffffffff   404 (user does not exist)
//       eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee   500 (users is broken)
//       dddddddd-dddd-4ddd-8ddd-dddddddddddd   no answer for 5 seconds (our timeout is 3)
//   POST /heartbeat  -> fake heartbeat service (Naloga 5), saves the body, answers 201
//   GET /auth/verify -> what Traefik calls to check a token. Tokens are
//       "user-<uuid>" or "admin-<uuid>", the answer sets X-User-Id and X-User-Role.
//
// Run it alone (for the Docker tests):  node tests/mock-services.js   (port MOCK_PORT, default 9101)
// api-test.js also starts it by itself.
const http = require('http');

const UNKNOWN_USER = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const BROKEN_USER = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const SLOW_USER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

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

  const userMatch = url.pathname.match(/^\/users\/([0-9a-f-]{36})$/i);
  if (req.method === 'GET' && userMatch) {
    const id = userMatch[1].toLowerCase();
    if (id === UNKNOWN_USER) return send(res, 404, { error: 'user not found' });
    if (id === BROKEN_USER) return send(res, 500, { error: 'database error' });
    if (id === SLOW_USER) return setTimeout(() => send(res, 200, { id }), 5000);
    return send(res, 200, { id, name: 'Mock User', email: 'mock@example.com', role: 'user' });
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

module.exports = { startMock, heartbeats, UNKNOWN_USER, BROKEN_USER, SLOW_USER };

if (require.main === module) {
  const port = Number(process.env.MOCK_PORT) || 9101;
  startMock(port).then(() => console.log(`mock users service on port ${port}`));
}
