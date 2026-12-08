// The notification endpoints: input checks, then SQL, then the JSON answer.
const express = require('express');
const { pool } = require('../db');
const { assertUserExists } = require('../clients/users');
const {
  ApiError, parseId, parseUuid, parsePagination, parseBooleanQuery, requireBody, readString, toIso,
  getCaller, getOptionalCaller, assertOwnerOrAdmin,
} = require('../helpers');

const router = express.Router();

const COLUMNS = 'id, user_id, title, message, type, is_read, created_at';

// Loads a notification and checks that the caller owns it (or is admin).
// A missing notification is 404, someone else's notification is 403.
async function loadOwned(req, id) {
  const caller = getCaller(req);
  const { rows } = await pool.query(`SELECT ${COLUMNS} FROM notifications WHERE id = $1`, [id]);
  if (rows.length === 0) throw new ApiError(404, 'notification not found');
  assertOwnerOrAdmin(caller, rows[0].user_id);
  return rows[0];
}

// Database row (snake_case) -> JSON answer (camelCase)
function toNotification(row) {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    message: row.message,
    type: row.type,
    isRead: row.is_read,
    createdAt: toIso(row.created_at),
  };
}

// Reads type, title and message of a new notification.
// Other services (users sends a "welcome" without a title) may skip the title,
// then we use the type as title, like "Welcome".
function readContent(body) {
  const type = readString(body, 'type', 30, false) ?? 'info';
  if (!/^[a-z_]+$/.test(type)) throw new ApiError(400, 'type must be lowercase letters and underscores');
  const message = readString(body, 'message', 1000);
  const title = readString(body, 'title', 100, false) ?? (type.charAt(0).toUpperCase() + type.slice(1)).replace(/_/g, ' ');
  return { type, title, message };
}

// POST /notifications - create one notification for a user
router.post('/notifications', async (req, res) => {
  const caller = getOptionalCaller(req); // null = another service
  const body = requireBody(req);
  const userId = parseUuid(body.userId, 'userId');
  if (caller) assertOwnerOrAdmin(caller, userId);
  const { type, title, message } = readContent(body);

  await assertUserExists(userId); // 404 if the user is unknown, 503 if users is down

  const { rows } = await pool.query(
    `INSERT INTO notifications (user_id, title, message, type)
     VALUES ($1, $2, $3, $4) RETURNING ${COLUMNS}`,
    [userId, title, message, type],
  );
  res.status(201).json(toNotification(rows[0]));
});

// POST /notifications/broadcast - same notification for 1 to 100 users
router.post('/notifications/broadcast', async (req, res) => {
  const caller = getOptionalCaller(req); // null = another service
  if (caller && caller.role !== 'admin') throw new ApiError(403, 'forbidden');
  const body = requireBody(req);
  if (!Array.isArray(body.userIds) || body.userIds.length < 1 || body.userIds.length > 100) {
    throw new ApiError(400, 'userIds must be a list of 1 to 100 user ids');
  }
  // The same user twice would get two notifications, so we remove duplicates
  const userIds = [...new Set(body.userIds.map((id) => parseUuid(id, 'userIds item')))];
  const { type, title, message } = readContent(body);

  // Check the users 10 at a time, so we do not send 100 requests at once
  for (let start = 0; start < userIds.length; start += 10) {
    await Promise.all(userIds.slice(start, start + 10).map(assertUserExists));
  }

  // One INSERT for all users: unnest turns the array into rows
  const { rows } = await pool.query(
    `INSERT INTO notifications (user_id, title, message, type)
     SELECT user_id, $2, $3, $4 FROM unnest($1::uuid[]) AS user_id
     RETURNING ${COLUMNS}`,
    [userIds, title, message, type],
  );
  res.status(201).json({ created: rows.length, items: rows.map(toNotification) });
});

// GET /notifications/user/:userId?unreadOnly=true&page=1&pageSize=20
router.get('/notifications/user/:userId', async (req, res) => {
  const caller = getCaller(req);
  const userId = parseUuid(req.params.userId, 'userId');
  assertOwnerOrAdmin(caller, userId);
  const unreadOnly = parseBooleanQuery(req.query.unreadOnly, 'unreadOnly');
  const { page, pageSize, offset } = parsePagination(req.query);

  // $2 = false returns all, $2 = true only the unread ones
  const filter = 'user_id = $1 AND (NOT $2::boolean OR NOT is_read)';
  const [list, count] = await Promise.all([
    pool.query(
      `SELECT ${COLUMNS} FROM notifications WHERE ${filter}
       ORDER BY created_at DESC, id DESC LIMIT $3 OFFSET $4`,
      [userId, unreadOnly, pageSize, offset],
    ),
    pool.query(`SELECT count(*)::int AS total FROM notifications WHERE ${filter}`, [userId, unreadOnly]),
  ]);
  res.json({ items: list.rows.map(toNotification), page, pageSize, total: count.rows[0].total });
});

// GET /notifications/:id
router.get('/notifications/:id', async (req, res) => {
  const id = parseId(req.params.id);
  res.json(toNotification(await loadOwned(req, id)));
});

// PUT /notifications/:id/read - mark as read
router.put('/notifications/:id/read', async (req, res) => {
  const id = parseId(req.params.id);
  await loadOwned(req, id);
  const { rows } = await pool.query(
    `UPDATE notifications SET is_read = true WHERE id = $1 RETURNING ${COLUMNS}`,
    [id],
  );
  if (rows.length === 0) throw new ApiError(404, 'notification not found');
  res.json(toNotification(rows[0]));
});

// PUT /notifications/:id - change title and message (both required)
router.put('/notifications/:id', async (req, res) => {
  const id = parseId(req.params.id);
  const body = requireBody(req);
  const title = readString(body, 'title', 100);
  const message = readString(body, 'message', 1000);
  await loadOwned(req, id);

  const { rows } = await pool.query(
    `UPDATE notifications SET title = $2, message = $3 WHERE id = $1 RETURNING ${COLUMNS}`,
    [id, title, message],
  );
  if (rows.length === 0) throw new ApiError(404, 'notification not found');
  res.json(toNotification(rows[0]));
});

// DELETE /notifications/user/:userId - delete all notifications of a user
router.delete('/notifications/user/:userId', async (req, res) => {
  const caller = getCaller(req);
  const userId = parseUuid(req.params.userId, 'userId');
  assertOwnerOrAdmin(caller, userId);
  const result = await pool.query('DELETE FROM notifications WHERE user_id = $1', [userId]);
  res.json({ deleted: result.rowCount });
});

// DELETE /notifications/:id
router.delete('/notifications/:id', async (req, res) => {
  const id = parseId(req.params.id);
  await loadOwned(req, id);
  const { rows } = await pool.query('DELETE FROM notifications WHERE id = $1 RETURNING id', [id]);
  if (rows.length === 0) throw new ApiError(404, 'notification not found');
  res.status(204).end();
});

module.exports = router;
