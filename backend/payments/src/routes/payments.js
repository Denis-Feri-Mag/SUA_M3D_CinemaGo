// All /payments endpoints. Payments are simulated, no real money is moved.
// The paths here are relative to /payments (see app.js), so "/:id" means /payments/:id.
//
// Status of a payment:
//   pending  -> created, not paid yet (amount and method can still change)
//   paid     -> paid successfully
//   failed   -> the card was declined, it can be paid again
//   refunded -> money given back after it was paid
//
// Who may call what: every route needs a logged in user (X-User-Id and X-User-Role, see helpers.js).
// A user only sees and changes their own payments, an admin sees and changes all of them.
// Only an admin can refund.

const express = require('express');
const { pool } = require('../db');
const { sendNotification } = require('../clients/notifications');
const { checkReservationExists, markReservationPaid } = require('../clients/reservations');
const logger = require('../logger');
const {
  HttpError,
  asyncHandler,
  requireId,
  requireObject,
  readPaging,
  hasMaxTwoDecimals,
  UUID,
  requireUser,
  requireAdmin,
} = require('../helpers');

const router = express.Router();

// We always name the columns we need instead of SELECT *
const PAYMENT_COLUMNS = 'id, reservation_id, user_id, amount, method, status, card_last4, created_at, paid_at';

const STATUSES = ['pending', 'paid', 'failed', 'refunded'];
const METHODS = ['card', 'paypal'];

// Database row (snake_case) -> JSON answer (camelCase)
function toPayment(row) {
  return {
    id: row.id,
    reservationId: row.reservation_id,
    userId: row.user_id,
    amount: Number(row.amount), // NUMERIC comes from pg as text, like "17.00"
    method: row.method,
    status: row.status,
    cardLast4: row.card_last4,
    createdAt: row.created_at,
    paidAt: row.paid_at,
  };
}

// ---------- input checks ----------

function requireUserId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new HttpError(400, 'userId must be a user uuid');
  }
  return value.toLowerCase();
}

function requireAmount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 999999.99 || !hasMaxTwoDecimals(value)) {
    throw new HttpError(400, 'amount must be a number above 0 with at most 2 decimals');
  }
  return value;
}

function requireMethod(value) {
  if (!METHODS.includes(value)) {
    throw new HttpError(400, 'method must be card or paypal');
  }
  return value;
}

// ---------- small database helpers ----------

async function findPayment(id) {
  const result = await pool.query(`SELECT ${PAYMENT_COLUMNS} FROM payments WHERE id = $1`, [id]);
  if (result.rowCount === 0) {
    throw new HttpError(404, 'payment not found');
  }
  return result.rows[0];
}

// Like findPayment, but a user who is not an admin gets 403 for someone else's payment
async function findOwnPayment(id, user) {
  const row = await findPayment(id);
  if (!user.isAdmin && row.user_id !== user.id) {
    throw new HttpError(403, 'not your payment');
  }
  return row;
}

// Used after an UPDATE/DELETE that changed nothing: was the payment missing (404)
// or did it have the wrong status (409 with the given message)?
async function notFoundOrConflict(id, conflictMessage) {
  await findPayment(id); // throws 404 if it does not exist
  throw new HttpError(409, conflictMessage);
}

// ---------- GET ----------

// GET /payments?status=&userId=&page=&pageSize=
router.get('/', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const { page, pageSize, offset } = readPaging(req.query);

  // Build the WHERE part only from the filters that were sent
  const conditions = [];
  const params = [];
  if (req.query.status !== undefined) {
    if (!STATUSES.includes(req.query.status)) {
      throw new HttpError(400, 'status must be pending, paid, failed or refunded');
    }
    params.push(req.query.status);
    conditions.push(`status = $${params.length}`);
  }
  let userId = req.query.userId === undefined ? undefined : requireUserId(req.query.userId);
  if (!user.isAdmin) {
    // A user only lists their own payments, asking for someone else's is 403
    if (userId !== undefined && userId !== user.id) {
      throw new HttpError(403, 'you can only list your own payments');
    }
    userId = user.id;
  }
  if (userId !== undefined) {
    params.push(userId);
    conditions.push(`user_id = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

  const countResult = await pool.query(`SELECT COUNT(*)::int AS total FROM payments ${where}`, params);
  const listResult = await pool.query(
    `SELECT ${PAYMENT_COLUMNS} FROM payments ${where}
     ORDER BY id DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset],
  );

  res.json({
    items: listResult.rows.map(toPayment),
    page,
    pageSize,
    total: countResult.rows[0].total,
  });
}));

// The /reservation/... routes must come BEFORE /:id, otherwise Express would
// try to read the word "reservation" as a payment id.

// GET /payments/reservation/{reservationId}  all payments of one reservation
// A user only gets their own payments of that reservation.
router.get('/reservation/:reservationId', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const reservationId = requireId(req.params.reservationId, 'reservationId');
  const result = await pool.query(
    `SELECT ${PAYMENT_COLUMNS} FROM payments
     WHERE reservation_id = $1 AND ($2::uuid IS NULL OR user_id = $2)
     ORDER BY id`,
    [reservationId, user.isAdmin ? null : user.id],
  );
  res.json({ reservationId, items: result.rows.map(toPayment) });
}));

// DELETE /payments/reservation/{reservationId}  delete its pending and failed payments
// A user only deletes their own payments of that reservation.
router.delete('/reservation/:reservationId', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const reservationId = requireId(req.params.reservationId, 'reservationId');
  const result = await pool.query(
    `DELETE FROM payments
     WHERE reservation_id = $1 AND status IN ('pending', 'failed') AND ($2::uuid IS NULL OR user_id = $2)`,
    [reservationId, user.isAdmin ? null : user.id],
  );
  logger.info(`${result.rowCount} pending or failed payments of reservation ${reservationId} deleted`);
  res.json({ reservationId, deleted: result.rowCount });
}));

// GET /payments/{id}
router.get('/:id', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const id = requireId(req.params.id, 'id');
  res.json(toPayment(await findOwnPayment(id, user)));
}));

// ---------- POST ----------

// POST /payments  create a pending payment for a reservation.
// The payment belongs to the logged in user. A userId in the body is ignored (older clients still send it).
// The reservation must exist in the reservations service (GET /reservations/{id}):
// unknown reservation = 400, someone else's = 403, reservations not reachable = 503.
router.post('/', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const body = requireObject(req.body);
  const reservationId = requireId(body.reservationId, 'reservationId');
  const userId = user.id;
  const amount = requireAmount(body.amount);
  const method = requireMethod(body.method);

  const paid = await pool.query(
    `SELECT 1 FROM payments WHERE reservation_id = $1 AND status = 'paid' LIMIT 1`,
    [reservationId],
  );
  if (paid.rowCount > 0) {
    logger.warn(`payment refused: reservation ${reservationId} is already paid`);
    throw new HttpError(409, 'reservation already paid');
  }

  await checkReservationExists(reservationId, { 'X-User-Id': user.id, 'X-User-Role': user.role });

  const result = await pool.query(
    `INSERT INTO payments (reservation_id, user_id, amount, method)
     VALUES ($1, $2, $3, $4)
     RETURNING ${PAYMENT_COLUMNS}`,
    [reservationId, userId, amount, method],
  );
  const created = toPayment(result.rows[0]);
  logger.info(`payment ${created.id} created for reservation ${reservationId} (${method}, ${amount.toFixed(2)} EUR)`);
  res.status(201).location(`/payments/${created.id}`).json(created);
}));

// POST /payments/{id}/refund  give the money back for a paid payment (admin)
router.post('/:id/refund', asyncHandler(async (req, res) => {
  requireAdmin(req);
  const id = requireId(req.params.id, 'id');

  // The status check is part of the UPDATE, so two refunds at once cannot both work
  const result = await pool.query(
    `UPDATE payments SET status = 'refunded'
     WHERE id = $1 AND status = 'paid'
     RETURNING ${PAYMENT_COLUMNS}`,
    [id],
  );
  if (result.rowCount === 0) {
    await notFoundOrConflict(id, 'only paid payments can be refunded');
  }

  const payment = toPayment(result.rows[0]);
  logger.info(`payment ${id} refunded`);
  const notificationSent = await sendNotification(
    payment.userId,
    'Payment refunded',
    `Your payment of ${payment.amount.toFixed(2)} EUR for reservation ${payment.reservationId} was refunded.`,
  );
  res.json({ ...payment, notificationSent });
}));

// ---------- PUT ----------

// PUT /payments/{id}  change amount and method of a pending payment
router.put('/:id', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const id = requireId(req.params.id, 'id');
  const body = requireObject(req.body);
  const amount = requireAmount(body.amount);
  const method = requireMethod(body.method);
  await findOwnPayment(id, user);

  const result = await pool.query(
    `UPDATE payments SET amount = $2, method = $3
     WHERE id = $1 AND status = 'pending'
     RETURNING ${PAYMENT_COLUMNS}`,
    [id, amount, method],
  );
  if (result.rowCount === 0) {
    await notFoundOrConflict(id, 'only pending payments can be changed');
  }
  logger.info(`payment ${id} changed (${method}, ${amount.toFixed(2)} EUR)`);
  res.json(toPayment(result.rows[0]));
}));

// PUT /payments/{id}/pay  simulate paying a pending or failed payment
// Card payments need { "cardNumber": "16 digits" }. A card ending in 0000 is declined.
router.put('/:id/pay', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const id = requireId(req.params.id, 'id');
  const body = requireObject(req.body);

  const current = await findOwnPayment(id, user);
  if (current.status !== 'pending' && current.status !== 'failed') {
    throw new HttpError(409, 'only pending or failed payments can be paid');
  }

  let cardLast4 = null;
  let declined = false;
  if (current.method === 'card') {
    if (typeof body.cardNumber !== 'string' || !/^\d{16}$/.test(body.cardNumber)) {
      throw new HttpError(400, 'cardNumber must be 16 digits');
    }
    cardLast4 = body.cardNumber.slice(-4); // only the last 4 digits are saved
    declined = cardLast4 === '0000'; // our test rule for a declined card
  }

  // One UPDATE for both cases. $3 is a separate true/false parameter, so PostgreSQL
  // never has to guess the type of one parameter used in two places.
  // The status check in WHERE stops two "pay" requests at the same moment.
  const result = await pool.query(
    `UPDATE payments
     SET status     = CASE WHEN $3::boolean THEN 'failed' ELSE 'paid' END,
         paid_at    = CASE WHEN $3::boolean THEN NULL ELSE now() END,
         card_last4 = $2
     WHERE id = $1 AND status IN ('pending', 'failed')
     RETURNING ${PAYMENT_COLUMNS}`,
    [id, cardLast4, declined],
  );
  if (result.rowCount === 0) {
    throw new HttpError(409, 'only pending or failed payments can be paid');
  }
  const payment = toPayment(result.rows[0]);

  if (declined) {
    logger.warn(`payment ${id} declined, card ending in ${cardLast4}`);
    // 402 Payment Required: the card was declined, the payment is now "failed"
    throw new HttpError(402, 'payment declined', { payment });
  }

  logger.info(`payment ${id} paid with ${current.method}${cardLast4 ? ` (card ending in ${cardLast4})` : ''}`);

  // Tell reservations that the reservation is paid now
  const reservationPaid = await markReservationPaid(payment.reservationId, {
    'X-User-Id': user.id,
    'X-User-Role': user.role,
  });

  const notificationSent = await sendNotification(
    payment.userId,
    'Payment successful',
    `Your payment of ${payment.amount.toFixed(2)} EUR for reservation ${payment.reservationId} was successful.`,
  );
  res.json({ ...payment, reservationPaid, notificationSent });
}));

// ---------- DELETE ----------

// DELETE /payments/{id}  only pending or failed payments
router.delete('/:id', asyncHandler(async (req, res) => {
  const user = requireUser(req);
  const id = requireId(req.params.id, 'id');
  await findOwnPayment(id, user);
  const result = await pool.query(
    `DELETE FROM payments WHERE id = $1 AND status IN ('pending', 'failed')`,
    [id],
  );
  if (result.rowCount === 0) {
    await notFoundOrConflict(id, 'only pending or failed payments can be deleted');
  }
  logger.info(`payment ${id} deleted`);
  res.status(204).end();
}));

module.exports = router;
