use axum::http::StatusCode;
use serde_json::{json, Value};

use crate::auth::current_user::CurrentUser;
use crate::errors::ApiError;
use crate::logging::logger;
use crate::logging::middleware::CORRELATION_HEADER;
use crate::models::requests::SeatRequest;
use crate::state::AppState;

// The screenings service also saves the booked seats (its bookings table).
// It checks that every seat exists in the hall and is still free.
// Booking is required, so if screenings is down we answer 503 and save nothing.

// POST /screenings/{id}/bookings, books the seats of a new reservation
pub async fn book_seats(
    state: &AppState,
    current_user: &CurrentUser,
    screening_id: i32,
    reservation_id: i32,
    seats: &[SeatRequest],
) -> Result<(), ApiError> {
    let url = format!(
        "{}/screenings/{screening_id}/bookings",
        state.screenings_url
    );
    let body = json!({ "reservationId": reservation_id, "seats": seats });
    let request = state.http_client.post(&url).json(&body);
    send_to_screenings(request, current_user, &format!("POST {url}")).await
}

// PUT /screenings/{id}/bookings/{reservationId}, the new seats replace all old ones
pub async fn change_booked_seats(
    state: &AppState,
    current_user: &CurrentUser,
    screening_id: i32,
    reservation_id: i32,
    seats: &[SeatRequest],
) -> Result<(), ApiError> {
    let url = format!(
        "{}/screenings/{screening_id}/bookings/{reservation_id}",
        state.screenings_url
    );
    let body = json!({ "seats": seats });
    let request = state.http_client.put(&url).json(&body);
    send_to_screenings(request, current_user, &format!("PUT {url}")).await
}

// DELETE /screenings/{id}/bookings/{reservationId}, frees all seats of the reservation.
// 404 means screenings has no seats for it, that is fine too.
pub async fn release_seats(
    state: &AppState,
    current_user: &CurrentUser,
    screening_id: i32,
    reservation_id: i32,
) -> Result<(), ApiError> {
    let url = format!(
        "{}/screenings/{screening_id}/bookings/{reservation_id}",
        state.screenings_url
    );
    let request = state.http_client.delete(&url);
    match send_to_screenings(request, current_user, &format!("DELETE {url}")).await {
        Err(error) if error.status == StatusCode::NOT_FOUND => Ok(()),
        other_result => other_result,
    }
}

// Sends the request with the headers of the caller, screenings needs a logged in user.
// call_name is only for the log, like "POST http://screenings:8080/screenings/3/bookings"
async fn send_to_screenings(
    request: reqwest::RequestBuilder,
    current_user: &CurrentUser,
    call_name: &str,
) -> Result<(), ApiError> {
    let response = request
        .header("X-User-Id", current_user.id.to_string())
        .header("X-User-Role", &current_user.role)
        .header(CORRELATION_HEADER, logger::correlation_id())
        .send()
        .await
        .map_err(|request_error| {
            logger::error(&format!(
                "could not reach screenings service: {request_error}"
            ));
            screenings_not_available()
        })?;

    let status = response.status();
    if status.is_success() {
        logger::info(&format!("{call_name} answered {}", status.as_u16()));
        return Ok(());
    }
    logger::warn(&format!("{call_name} answered {}", status.as_u16()));

    // 400 seat not in the hall, 404 no screening, 409 seat taken: the caller gets the same error
    if status == StatusCode::BAD_REQUEST
        || status == StatusCode::NOT_FOUND
        || status == StatusCode::CONFLICT
    {
        let body: Value = response.json().await.unwrap_or(Value::Null);
        let message = body["error"]
            .as_str()
            .unwrap_or("screenings service did not accept the seats");
        return Err(ApiError::new(status, message));
    }

    Err(screenings_not_available())
}

fn screenings_not_available() -> ApiError {
    ApiError::new(
        StatusCode::SERVICE_UNAVAILABLE,
        "screenings service is not available, try again later",
    )
}
