use serde_json::json;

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

    match state.http_client.post(&url).json(&body).send().await {
        Ok(response) if response.status().is_success() => {
            println!("{notification_type} notification sent for user {user_id}");
        }
        Ok(response) => {
            eprintln!(
                "warning: notifications service answered {}",
                response.status()
            );
        }
        Err(request_error) => {
            eprintln!("warning: could not reach notifications service: {request_error}");
        }
    }
}
