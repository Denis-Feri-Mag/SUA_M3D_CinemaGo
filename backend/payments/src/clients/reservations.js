// Calls to the reservations service (owned by Denis).
// The address comes from the RESERVATIONS_URL env variable, default http://reservations:8080 (Docker).
// callService sends our X-Correlation-Id and logs the call and its answer.
//
// Reservations checks that the reservation belongs to the caller, so we always pass on
// the X-User-Id and X-User-Role of the user who called us (userHeaders).

const { HttpError } = require('../helpers');
const logger = require('../logger');
const { callService } = require('./call-service');

function reservationsUrl() {
  return process.env.RESERVATIONS_URL || 'http://reservations:8080';
}

// Before a payment is created: GET /reservations/{id} must answer 200.
//   404           -> 400 "reservation not found" (the client sent a wrong reservationId)
//   403           -> 403 "not your reservation"
//   no answer, timeout or any other status -> 503 "reservations service unavailable"
async function checkReservationExists(reservationId, userHeaders) {
  const url = `${reservationsUrl()}/reservations/${reservationId}`;

  let answer;
  try {
    answer = await callService('reservations', url, { headers: userHeaders });
  } catch {
    // callService already logged why (down or timeout)
    throw new HttpError(503, 'reservations service unavailable');
  }

  if (answer.status === 404) {
    logger.warn(`payment refused: reservation ${reservationId} not found`);
    throw new HttpError(400, 'reservation not found');
  }
  if (answer.status === 403) {
    logger.warn(`payment refused: reservation ${reservationId} belongs to another user`);
    throw new HttpError(403, 'not your reservation');
  }
  if (!answer.ok) {
    throw new HttpError(503, 'reservations service unavailable');
  }
}

// After a payment is paid: POST /reservations/{id}/pay, so the reservation becomes "paid".
// If it fails we log a warning and return false, the payment stays paid
// and the client can confirm the reservation again.
async function markReservationPaid(reservationId, userHeaders) {
  const url = `${reservationsUrl()}/reservations/${reservationId}/pay`;
  try {
    const answer = await callService('reservations', url, { method: 'POST', headers: userHeaders });
    if (!answer.ok) {
      logger.warn(`reservation ${reservationId} not marked as paid, reservations answered ${answer.status}`);
      return false;
    }
    logger.info(`reservation ${reservationId} marked as paid`);
    return true;
  } catch {
    logger.warn(`reservation ${reservationId} not marked as paid, reservations service unreachable`);
    return false;
  }
}

module.exports = { checkReservationExists, markReservationPaid };
