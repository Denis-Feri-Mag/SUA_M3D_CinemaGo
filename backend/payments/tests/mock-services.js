// A fake notifications and reservations service for the payments tests, so we do not need the real one.
// Plain Node, no packages. api-test.js starts it by itself, docker-compose.matea-test.yml runs it as a container.
//
//   POST /notifications   saves { userId, title, message }, answers 201
//                         userId 00000000-0000-0000-0000-000000000000 answers 500 (to test failures)
//   GET  /notifications   the saved notifications, ?userId= filters them
//   GET  /reservations/{id}       fake reservations service: every reservation exists (200) and belongs
//                         to the caller, except 7 (404 not found), 8 (500 broken) and 9 (403 someone else's)
//   POST /reservations/{id}/pay   fake reservations service, saves { reservationId, userId, role }, answers 200
//                         user 00000000-0000-0000-0000-000000000001 answers 409 (to test failures)
//   GET  /calls           every call the mock got with its X-Correlation-Id header (newest last),
//                         so the tests can check that payments passes the id on
//   POST /heartbeat       fake heartbeat service (Naloga 5), saves the body, answers 201
//   GET  /health          { status: "ok" }
//
// Run it alone:  node tests/mock-services.js   (port MOCK_PORT, default 9105)

const http = require('http');

const FAILING_USER = '00000000-0000-0000-0000-000000000000';
const FAILING_RESERVATION_USER = '00000000-0000-0000-0000-000000000001';
const MISSING_RESERVATION = 7;
const BROKEN_RESERVATION = 8;
const OTHER_USERS_RESERVATION = 9;
const notifications = [];
const paidReservations = [];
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

  if (req.method === 'GET' && url.pathname === '/health') {
    return sendJson(res, 200, { status: 'ok' });
  }
  if (req.method === 'GET' && url.pathname === '/calls') {
    return sendJson(res, 200, calls);
  }
  // Fake heartbeat service (Naloga 5), kept apart from "calls"
  if (req.method === 'POST' && url.pathname === '/heartbeat') {
    return saveHeartbeat(req, res);
  }
  calls.push({ method: req.method, path: url.pathname, correlationId: req.headers['x-correlation-id'] || null });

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

  const getMatch = url.pathname.match(/^\/reservations\/(\d+)$/);
  if (getMatch && req.method === 'GET') {
    const reservationId = Number(getMatch[1]);
    if (reservationId === MISSING_RESERVATION) {
      return sendJson(res, 404, { error: 'reservation not found' });
    }
    if (reservationId === BROKEN_RESERVATION) {
      return sendJson(res, 500, { error: 'database error' });
    }
    if (reservationId === OTHER_USERS_RESERVATION) {
      return sendJson(res, 403, { error: 'not allowed' });
    }
    return sendJson(res, 200, { id: reservationId, userId: req.headers['x-user-id'], screeningId: 1, status: 'pending', seats: [] });
  }

  const payMatch = url.pathname.match(/^\/reservations\/(\d+)\/pay$/);
  if (payMatch && req.method === 'POST') {
    const reservationId = Number(payMatch[1]);
    if (req.headers['x-user-id'] === FAILING_RESERVATION_USER) {
      return sendJson(res, 409, { error: 'only pending reservations can be paid' });
    }
    paidReservations.push({ reservationId, userId: req.headers['x-user-id'], role: req.headers['x-user-role'] });
    return sendJson(res, 200, { id: reservationId, status: 'paid' });
  }

  return sendJson(res, 404, { error: 'not found' });
}

function startMock(port) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(port, () => resolve(server));
  });
}

module.exports = {
  startMock,
  notifications,
  paidReservations,
  calls,
  heartbeats,
  FAILING_USER,
  FAILING_RESERVATION_USER,
  MISSING_RESERVATION,
  BROKEN_RESERVATION,
  OTHER_USERS_RESERVATION,
};

if (require.main === module) {
  const port = Number(process.env.MOCK_PORT) || 9105;
  startMock(port).then((server) => {
    console.log(`mock notifications + reservations service on port ${port}`);
    process.on('SIGTERM', () => server.close(() => process.exit(0)));
  });
}
