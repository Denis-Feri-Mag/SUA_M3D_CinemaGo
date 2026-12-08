// A fake notifications service for the payments tests, so we do not need the real one.
// Plain Node, no packages. api-test.js starts it by itself.
//
//   POST /notifications   saves { userId, title, message }, answers 201
//                         userId 00000000-0000-0000-0000-000000000000 answers 500 (to test failures)
//   GET  /notifications   the saved notifications, ?userId= filters them
//
// Run it alone:  node tests/mock-services.js   (port MOCK_PORT, default 9105)

const http = require('http');

const FAILING_USER = '00000000-0000-0000-0000-000000000000';
const notifications = [];

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function handler(req, res) {
  const url = new URL(req.url, 'http://mock');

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

module.exports = { startMock, notifications, FAILING_USER };

if (require.main === module) {
  const port = Number(process.env.MOCK_PORT) || 9105;
  startMock(port).then(() => console.log(`mock notifications service on port ${port}`));
}
