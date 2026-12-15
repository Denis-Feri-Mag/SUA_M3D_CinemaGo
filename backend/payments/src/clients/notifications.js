// Calls to the notifications service (owned by Mila).
// The address comes from the NOTIFICATIONS_URL env variable, like http://notifications:8080 in Docker.
// callService sends our X-Correlation-Id and logs the call and its answer.

const logger = require('../logger');
const { callService } = require('./call-service');

// Sends POST /notifications with { userId, title, message }.
// A notification is "nice to have": if it fails we only log a warning and
// return false, the payment itself still succeeds.
async function sendNotification(userId, title, message) {
  const url = `${process.env.NOTIFICATIONS_URL}/notifications`;
  try {
    const answer = await callService('notifications', url, {
      method: 'POST',
      body: { userId, title, message },
    });
    if (!answer.ok) {
      logger.warn(`notification "${title}" not sent, notifications answered ${answer.status}`);
      return false;
    }
    logger.info(`notification "${title}" sent`);
    return true;
  } catch {
    // callService already logged why (down or timeout)
    logger.warn(`notification "${title}" not sent, notifications service unreachable`);
    return false;
  }
}

module.exports = { sendNotification };
