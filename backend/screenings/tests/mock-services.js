// Tiny fake of the movies and notifications services, only for testing
// screenings and payments without the real services.
// Plain Node, no packages. Used by tests/api-test.js and by docker-compose.matea-test.yml in the repo root.
//
//   GET    /movies/{id}     movies 1 to 5 exist (200), movie 6 answers 500 (movies is broken),
//                           every other id gives 404
//   POST   /notifications   saves { userId, title, message }, answers 201
//                           userId 00000000-0000-0000-0000-000000000000 answers 500 (to test failures)
//   GET    /notifications   the saved notifications, ?userId= filters them
//   GET    /health          { status: "ok" }
//   GET    /calls           every call the mock got with its X-Correlation-Id header (newest last),
//                           so the tests can check that screenings passes the id on
//   POST   /heartbeat       fake heartbeat service (Naloga 5), saves the body, answers 201
//
// Run it alone (for Docker):  node tests/mock-services.js   (port PORT, default 8080)
// api-test.js starts it by itself.

const http = require('http');

const UNKNOWN_MOVIE = 99;
const BROKEN_MOVIE = 6;
const FAILING_USER = '00000000-0000-0000-0000-000000000000';
const notifications = [];
const calls = []; // { method, path, correlationId }
const heartbeats = []; // bodies of POST /heartbeat { imeStoritve, status, odzivniCasMs }

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// POST /heartbeat like a heartbeat service: saves the body, answers 201
function saveHeartbeat(req, res) {
  let text = '';
  req.on('data', (chunk) => { text += chunk; });
  req.on('end', () => {
    try {
      heartbeats.push(JSON.parse(text));
    } catch {
      return sendJson(res, 400, { error: 'invalid request body' });
    }
    return sendJson(res, 201, { id: heartbeats.length });
  });
}

function handler(req, res) {
  const url = new URL(req.url, 'http://mock');
  if (require.main === module) console.log(`${req.method} ${req.url} Correlation: ${req.headers['x-correlation-id']}`);

  if (req.method === 'GET' && url.pathname === '/calls') {
    return sendJson(res, 200, calls);
  }
  // Fake heartbeat service (Naloga 5), kept apart from "calls"
  if (req.method === 'POST' && url.pathname === '/heartbeat') {
    return saveHeartbeat(req, res);
  }
  if (url.pathname !== '/health') {
    calls.push({ method: req.method, path: url.pathname, correlationId: req.headers['x-correlation-id'] || null });
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok' });
  }

  const movieMatch = /^\/movies\/(\d+)$/.exec(url.pathname);
  if (req.method === 'GET' && movieMatch) {
    const id = Number(movieMatch[1]);
    if (id >= 1 && id <= 5) {
      return sendJson(res, 200, { id, title: `Test movie ${id}` });
    }
    if (id === BROKEN_MOVIE) {
      return sendJson(res, 500, { error: 'database error' });
    }
    return sendJson(res, 404, { error: 'movie not found' });
  }

  if (url.pathname === '/notifications' && req.method === 'GET') {
    const userId = url.searchParams.get('userId');
    return sendJson(res, 200, notifications.filter((n) => !userId || n.userId === userId));
  }

  if (url.pathname === '/notifications' && req.method === 'POST') {
    let text = '';
    req.on('data', (chunk) => { text += chunk; });
    req.on('end', () => {
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return sendJson(res, 400, { error: 'invalid json' });
      }
      if (body.userId === FAILING_USER) {
        return sendJson(res, 500, { error: 'simulated failure' });
      }
      const saved = { id: notifications.length + 1, userId: body.userId, title: body.title, message: body.message };
      notifications.push(saved);
      return sendJson(res, 201, saved);
    });
    return;
  }

  return sendJson(res, 404, { error: 'not found' });
}

function startMock(port) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(port, () => resolve(server));
  });
}

module.exports = { startMock, notifications, calls, heartbeats, UNKNOWN_MOVIE, BROKEN_MOVIE, FAILING_USER };

if (require.main === module) {
  const port = Number(process.env.PORT) || 8080;
  startMock(port).then((server) => {
    console.log(`mock movies + notifications on port ${port}`);
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  });
}
