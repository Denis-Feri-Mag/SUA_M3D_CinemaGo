use chrono::{DateTime, Utc};
use sqlx::PgPool;

// Last heartbeat of one service, with how many heartbeats it sent
#[derive(sqlx::FromRow)]
pub struct LastHeartbeatRow {
    pub service_name: String,
    pub status: String,
    pub response_time_ms: Option<i32>,
    pub received_at: DateTime<Utc>,
    pub heartbeat_count: i64,
}

// One row of the heartbeats table
#[derive(sqlx::FromRow)]
pub struct HeartbeatRow {
    pub id: i32,
    pub service_name: String,
    pub status: String,
    pub response_time_ms: Option<i32>,
    pub received_at: DateTime<Utc>,
}

pub async fn insert_heartbeat(
    pool: &PgPool,
    service_name: &str,
    status: &str,
    response_time_ms: Option<i32>,
) -> Result<HeartbeatRow, sqlx::Error> {
    sqlx::query_as::<_, HeartbeatRow>(
        "INSERT INTO heartbeats (service_name, status, response_time_ms)
         VALUES ($1, $2, $3)
         RETURNING id, service_name, status, response_time_ms, received_at",
    )
    .bind(service_name)
    .bind(status)
    .bind(response_time_ms)
    .fetch_one(pool)
    .await
}

// The newest heartbeat of every service (DISTINCT ON keeps the first row per service)
const LAST_HEARTBEATS: &str = "SELECT DISTINCT ON (service_name)
        service_name, status, response_time_ms, received_at,
        COUNT(*) OVER (PARTITION BY service_name) AS heartbeat_count
     FROM heartbeats";

pub async fn get_last_heartbeats(pool: &PgPool) -> Result<Vec<LastHeartbeatRow>, sqlx::Error> {
    sqlx::query_as::<_, LastHeartbeatRow>(&format!(
        "{LAST_HEARTBEATS} ORDER BY service_name, received_at DESC, id DESC"
    ))
    .fetch_all(pool)
    .await
}

pub async fn get_last_heartbeat(
    pool: &PgPool,
    service_name: &str,
) -> Result<Option<LastHeartbeatRow>, sqlx::Error> {
    sqlx::query_as::<_, LastHeartbeatRow>(&format!(
        "{LAST_HEARTBEATS} WHERE service_name = $1 ORDER BY service_name, received_at DESC, id DESC"
    ))
    .bind(service_name)
    .fetch_optional(pool)
    .await
}

// Newest first
pub async fn get_history(
    pool: &PgPool,
    service_name: &str,
    limit: i64,
) -> Result<Vec<HeartbeatRow>, sqlx::Error> {
    sqlx::query_as::<_, HeartbeatRow>(
        "SELECT id, service_name, status, response_time_ms, received_at
         FROM heartbeats
         WHERE service_name = $1
         ORDER BY received_at DESC, id DESC
         LIMIT $2",
    )
    .bind(service_name)
    .bind(limit)
    .fetch_all(pool)
    .await
}
