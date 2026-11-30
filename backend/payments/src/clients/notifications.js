// Calls to the notifications service (owned by Mila).
// The address comes from the NOTIFICATIONS_URL env variable, like http://notifications:8080 in Docker.

// Wait at most 3 seconds for the notifications service
const TIMEOUT_MS = 3000;

// Sends POST /notifications with { userId, title, message }.
// A notification is "nice to have": if it fails we only log a warning and
// return false, the payment itself still succeeds.
async function sendNotification(userId, title, message) {
  const url = `${process.env.NOTIFICATIONS_URL}/notifications`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, title, message }),
      signal: AbortSignal.timeout(TIMEOUT_MS), // stop after 3 s
    });
    // We do not need the body, but reading it frees the connection
    await response.text().catch(() => '');

    if (!response.ok) {
      console.warn(`warning: notifications service answered ${response.status}`);
      return false;
    }
    return true;
  } catch (error) {
    console.warn(`warning: could not reach notifications service at ${url}: ${error.message}`);
    return false;
  }
}

module.exports = { sendNotification };
