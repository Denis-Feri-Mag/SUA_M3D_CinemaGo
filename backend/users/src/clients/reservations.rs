use axum::http::HeaderValue;

use crate::models::responses::{ReservationPageAnswer, ReservationSummary};
use crate::state::AppState;
use uuid::Uuid;

// Asks the reservations service for the reservations of one user.
// If it is down or answers something strange we log a warning and return an empty list,
// so /users/me still works.
pub async fn get_reservations_of_user(
    state: &AppState,
    user_id: Uuid,
    role: &str,
) -> Vec<ReservationSummary> {
    let url = format!(
        "{}/reservations?userId={user_id}&pageSize=100",
        state.reservations_url
    );

    // Reservations does not check tokens, it reads who is asking from these headers
    let mut request = state
        .http_client
        .get(&url)
        .header("X-User-Id", user_id.to_string());
    if let Ok(role_value) = HeaderValue::from_str(role) {
        request = request.header("X-User-Role", role_value);
    }

    match request.send().await {
        Ok(response) if response.status().is_success() => {
            match response.json::<ReservationPageAnswer>().await {
                Ok(page) => page.items,
                Err(read_error) => {
                    eprintln!("warning: could not read the reservations answer: {read_error}");
                    Vec::new()
                }
            }
        }
        Ok(response) => {
            eprintln!(
                "warning: reservations service answered {}",
                response.status()
            );
            Vec::new()
        }
        Err(request_error) => {
            eprintln!("warning: could not reach reservations service: {request_error}");
            Vec::new()
        }
    }
}
