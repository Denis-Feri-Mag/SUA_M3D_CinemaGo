use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

use crate::models::responses::ErrorResponse;

// Every handler returns this on failure, it becomes { "error": "..." }
#[derive(Debug)]
pub struct ApiError {
    pub status: StatusCode,
    pub message: String,
}

impl ApiError {
    pub fn new(status: StatusCode, message: &str) -> ApiError {
        ApiError {
            status,
            message: message.to_string(),
        }
    }

    pub fn bad_request(message: &str) -> ApiError {
        ApiError::new(StatusCode::BAD_REQUEST, message)
    }

    pub fn not_found(message: &str) -> ApiError {
        ApiError::new(StatusCode::NOT_FOUND, message)
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let body = ErrorResponse {
            error: self.message,
        };
        (self.status, Json(body)).into_response()
    }
}

// Lets us use ? on database calls
impl From<sqlx::Error> for ApiError {
    fn from(database_error: sqlx::Error) -> ApiError {
        println!("database error: {database_error}");
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "database error")
    }
}
