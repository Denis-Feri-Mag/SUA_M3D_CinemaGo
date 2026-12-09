use chrono::{DateTime, Utc};
use serde::Serialize;
use utoipa::ToSchema;

use crate::models::log::LogRow;

/// One saved log.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LogResponse {
    /// Id in the logs database.
    #[schema(example = 1)]
    pub id: i32,
    /// When the log happened in the service that wrote it (UTC).
    #[schema(example = "2026-12-09T09:30:00.123Z")]
    pub timestamp: DateTime<Utc>,
    /// `INFO`, `WARN` or `ERROR`.
    #[schema(example = "INFO")]
    pub level: String,
    /// Url of the request the log belongs to, `-` when it was not written during a request.
    #[schema(example = "http://localhost:8080/api/users/me")]
    pub url: String,
    /// Same id in all logs of one call that goes through several services.
    #[schema(example = "4f1c2b1e-8a4d-4c1b-9d52-7e0a1b2c3d4e")]
    pub correlation_id: String,
    /// Service that wrote the log.
    #[schema(example = "users-service")]
    pub service: String,
    /// The log text.
    #[schema(example = "GET /users/me 200 in 12 ms")]
    pub message: String,
    /// When the logs service pulled it from RabbitMQ (UTC).
    #[schema(example = "2026-12-09T09:31:00Z")]
    pub saved_at: DateTime<Utc>,
}

impl LogResponse {
    pub fn from_row(row: LogRow) -> LogResponse {
        LogResponse {
            id: row.id,
            timestamp: row.log_timestamp,
            level: row.level,
            url: row.url,
            correlation_id: row.correlation_id,
            service: row.service,
            message: row.message,
            saved_at: row.saved_at,
        }
    }
}

/// Answer of POST /logs.
#[derive(Serialize, ToSchema)]
pub struct SavedResponse {
    /// How many logs were taken from the queue and saved.
    #[schema(example = 42)]
    pub saved: u64,
}

/// Answer of DELETE /logs.
#[derive(Serialize, ToSchema)]
pub struct DeletedResponse {
    /// How many logs were deleted.
    #[schema(example = 42)]
    pub deleted: u64,
}

/// Health check answer.
#[derive(Serialize, ToSchema)]
pub struct HealthResponse {
    /// Always `ok` when the service is running.
    #[schema(example = "ok")]
    pub status: String,
}

/// Every error in this service has this shape.
#[derive(Serialize, ToSchema)]
pub struct ErrorResponse {
    /// Short message that says what went wrong.
    #[schema(example = "not allowed")]
    pub error: String,
}
