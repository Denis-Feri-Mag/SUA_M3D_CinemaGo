use chrono::{DateTime, Utc};
use serde::Serialize;
use utoipa::ToSchema;

/// Current status of one service.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ServiceStatusResponse {
    /// Name the service sent in imeStoritve.
    #[schema(example = "users-service")]
    pub service_name: String,
    /// UP when the last heartbeat is not older than HEARTBEAT_TIMEOUT_SECONDS and said UP, otherwise DOWN.
    #[schema(example = "UP")]
    pub status: String,
    /// Status the service sent with its last heartbeat.
    #[schema(example = "UP")]
    pub reported_status: String,
    /// When the last heartbeat was received (UTC).
    #[schema(example = "2026-12-16T10:15:30.123Z")]
    pub last_heartbeat: DateTime<Utc>,
    /// Seconds since the last heartbeat.
    #[schema(example = 12)]
    pub seconds_since_last_heartbeat: i64,
    /// Response time from the last heartbeat, in milliseconds.
    #[schema(example = 42)]
    pub response_time_ms: Option<i32>,
    /// How many heartbeats were received from this service.
    #[schema(example = 120)]
    pub heartbeat_count: i64,
}

/// One saved heartbeat.
#[derive(Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct HeartbeatResponse {
    /// Id in the database.
    #[schema(example = 7)]
    pub id: i32,
    #[schema(example = "users-service")]
    pub service_name: String,
    /// Status the service sent.
    #[schema(example = "UP")]
    pub status: String,
    #[schema(example = 42)]
    pub response_time_ms: Option<i32>,
    /// When the heartbeat was received (UTC).
    #[schema(example = "2026-12-16T10:15:30.123Z")]
    pub received_at: DateTime<Utc>,
}

/// Health check answer.
#[derive(Serialize, ToSchema)]
pub struct HealthResponse {
    /// Always ok when the service is running.
    #[schema(example = "ok")]
    pub status: String,
}

/// Every error in this service has this shape.
#[derive(Serialize, ToSchema)]
pub struct ErrorResponse {
    /// Short message that says what went wrong.
    #[schema(example = "service not found")]
    pub error: String,
}
