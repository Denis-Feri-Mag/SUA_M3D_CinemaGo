// Calls to the reservations service.
// The address comes from the RESERVATIONS_URL env variable, default http://reservations:8080 (Docker).

const TIMEOUT_MS = 3000;

// Sends POST /reservations/{id}/pay after a payment is paid, so the reservation becomes "paid".
// We pass on the X-User-Id and X-User-Role of the caller, reservations checks that the
// reservation belongs to them. If it fails we log a warning and return false,
// the payment stays paid and the client can confirm the reservation again.
async function markReservationPaid(reservationId, userHeaders) {
  const reservationsUrl = process.env.RESERVATIONS_URL || 'http://reservations:8080';
  const url = `${reservationsUrl}/reservations/${reservationId}/pay`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: userHeaders,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text().catch(() => '');

    if (!response.ok) {
      console.warn(`warning: reservations service answered ${response.status}: ${text}`);
      return false;
    }
    return true;
  } catch (error) {
    console.warn(`warning: could not reach reservations service at ${url}: ${error.message}`);
    return false;
  }
}

module.exports = { markReservationPaid };
