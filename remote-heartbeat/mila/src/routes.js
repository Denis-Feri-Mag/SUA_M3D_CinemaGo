// The 4 calls of the heartbeat service. Paths, body fields, answers and status codes are
// exactly the same as in Denis's heartbeat service (remote-heartbeat/denis), so every
// CinemaGo service can send the same heartbeat to all monitors and the status page works with each.
//
//   POST /heartbeat                       save a heartbeat              201, 400
//   GET  /status                          status of all services        200
//   GET  /status/{serviceName}            last heartbeat of one service 200, 404
//   GET  /status/{serviceName}/history    heartbeats, newest first      200, 400, 404

const express = require('express');
const db = require('./db');

// Biggest and smallest number a PostgreSQL INTEGER column can hold
const MAX_INT = 2147483647;
const MIN_INT = -2147483648;
const DEFAULT_HISTORY_LIMIT = 100;
const MAX_HISTORY_LIMIT = 1000;

// An error with an HTTP status code, app.js turns it into { "error": "..." }
class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Same answer for every wrong method on a path that exists, like Denis's service (405)
function methodNotAllowed(req, res) {
  res.status(405).json({ error: 'method not allowed' });
}

// Checks the body of POST /heartbeat. Wrong types or missing fields are
// "invalid request body", like in Denis's service.
function readHeartbeat(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new HttpError(400, 'invalid request body');
  }
  const { imeStoritve, status, odzivniCasMs } = body;
  if (typeof imeStoritve !== 'string' || typeof status !== 'string') {
    throw new HttpError(400, 'invalid request body');
  }
  // odzivniCasMs can be left out (or null), otherwise it must be a whole number
  const hasResponseTime = odzivniCasMs !== undefined && odzivniCasMs !== null;
  if (hasResponseTime && (!Number.isInteger(odzivniCasMs) || odzivniCasMs < MIN_INT || odzivniCasMs > MAX_INT)) {
    throw new HttpError(400, 'invalid request body');
  }

  const serviceName = imeStoritve.trim();
  if (serviceName === '') {
    throw new HttpError(400, 'imeStoritve is required');
  }
  // Postgres cannot store the zero character, and a real service name is short
  if (serviceName.length > 100 || serviceName.includes('\0')) {
    throw new HttpError(400, 'imeStoritve is not valid');
  }
  const cleanStatus = status.trim().toUpperCase();
  if (cleanStatus !== 'UP' && cleanStatus !== 'DOWN') {
    throw new HttpError(400, 'status must be UP or DOWN');
  }
  if (hasResponseTime && odzivniCasMs < 0) {
    throw new HttpError(400, 'odzivniCasMs cannot be negative');
  }
  return { serviceName, status: cleanStatus, responseTimeMs: hasResponseTime ? odzivniCasMs : null };
}

// ?limit= is a whole number from 1 to 1000, default 100
function readLimit(query) {
  if (query.limit === undefined) return DEFAULT_HISTORY_LIMIT;
  if (typeof query.limit !== 'string' || !/^[+-]?[0-9]{1,18}$/.test(query.limit)) {
    throw new HttpError(400, 'invalid query value');
  }
  const limit = Number(query.limit);
  if (limit < 1 || limit > MAX_HISTORY_LIMIT) {
    throw new HttpError(400, 'limit must be between 1 and 1000');
  }
  return limit;
}

// One saved heartbeat, the same fields as Denis's HeartbeatResponse
function toHeartbeatResponse(row) {
  return {
    id: row.id,
    serviceName: row.service_name,
    status: row.status,
    responseTimeMs: row.response_time_ms,
    receivedAt: row.received_at.toISOString(),
  };
}

// Turns the last heartbeat into the current status.
// UP only when the service said UP and the heartbeat is not older than HEARTBEAT_TIMEOUT_SECONDS.
function toStatusResponse(row, timeoutSeconds) {
  const isUp = row.status === 'UP' && row.seconds_since_last_heartbeat <= timeoutSeconds;
  return {
    serviceName: row.service_name,
    status: isUp ? 'UP' : 'DOWN',
    reportedStatus: row.status,
    lastHeartbeat: row.received_at.toISOString(),
    secondsSinceLastHeartbeat: row.seconds_since_last_heartbeat,
    responseTimeMs: row.response_time_ms,
    heartbeatCount: row.heartbeat_count,
  };
}

function createRouter(timeoutSeconds) {
  const router = express.Router();
  // Express 5 passes errors from async handlers on to app.js by itself

  // A name with the zero character can never be saved, so it is simply unknown
  router.param('serviceName', (req, res, next, name) => {
    next(name.includes('\0') ? new HttpError(404, 'service not found') : undefined);
  });

  router.route('/heartbeat')
    .post(async (req, res) => {
      const heartbeat = readHeartbeat(req.body);
      const saved = await db.insertHeartbeat(heartbeat.serviceName, heartbeat.status, heartbeat.responseTimeMs);
      res.status(201).json(toHeartbeatResponse(saved));
    })
    .all(methodNotAllowed);

  router.route('/status')
    .get(async (req, res) => {
      const rows = await db.getLastHeartbeats();
      res.json(rows.map((row) => toStatusResponse(row, timeoutSeconds)));
    })
    .all(methodNotAllowed);

  router.route('/status/:serviceName')
    .get(async (req, res) => {
      const row = await db.getLastHeartbeat(req.params.serviceName);
      if (!row) throw new HttpError(404, 'service not found');
      res.json(toStatusResponse(row, timeoutSeconds));
    })
    .all(methodNotAllowed);

  router.route('/status/:serviceName/history')
    .get(async (req, res) => {
      // First the limit, then 404, in the same order as Denis's service
      const limit = readLimit(req.query);
      const { serviceName } = req.params;
      // Unknown service gives 404, not an empty list
      if (!(await db.getLastHeartbeat(serviceName))) {
        throw new HttpError(404, 'service not found');
      }
      const rows = await db.getHistory(serviceName, limit);
      res.json(rows.map(toHeartbeatResponse));
    })
    .all(methodNotAllowed);

  return router;
}

module.exports = { createRouter, HttpError, readHeartbeat, readLimit };
