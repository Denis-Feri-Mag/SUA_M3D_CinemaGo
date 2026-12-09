use serde_json::json;

use crate::logging::logger;
use crate::logging::middleware::CORRELATION_HEADER;
use crate::state::AppState;
use uuid::Uuid;

// Asks the notifications service to tell the user something about a reservation.
// If it is down we only log a warning, the reservation request still works.
pub async fn send_reservation_message(
    state: &AppState,
    user_id: Uuid,
    notification_type: &str,
    message: &str,
) {
    let url = format!("{}/notifications", state.notifications_url);
    let body = json!({
        "userId": user_id,
        "type": notification_type,
        "message": message,
    });

    let request = state
        .http_client
        .post(&url)
        .header(CORRELATION_HEADER, logger::correlation_id())
        .json(&body);

    match request.send().await {
        Ok(response) if response.status().is_success() => {
            logger::info(&format!(
                "POST {url} answered {}, {notification_type} notification sent for user {user_id}",
                response.status().as_u16()
            ));
        }
        Ok(response) => {
            logger::warn(&format!(
                "POST {url} answered {}",
                response.status().as_u16()
            ));
        }
        Err(request_error) => {
            logger::warn(&format!(
                "could not reach notifications service: {request_error}"
            ));
        }
    }
}
