use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;

use crate::logging::logger;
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

    pub fn unauthorized() -> ApiError {
        ApiError::new(StatusCode::UNAUTHORIZED, "missing or invalid user")
    }

    pub fn forbidden() -> ApiError {
        ApiError::new(StatusCode::FORBIDDEN, "not allowed")
    }

    pub fn bad_request(message: &str) -> ApiError {
        ApiError::new(StatusCode::BAD_REQUEST, message)
    }

    pub fn rabbitmq_not_available() -> ApiError {
        ApiError::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "rabbitmq is not available, try again later",
        )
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
        logger::error(&format!("database error: {database_error}"));
        ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "database error")
    }
}

// Lets us use ? on RabbitMQ calls
impl From<lapin::Error> for ApiError {
    fn from(rabbitmq_error: lapin::Error) -> ApiError {
        logger::error(&format!("rabbitmq error: {rabbitmq_error}"));
        ApiError::rabbitmq_not_available()
    }
}
