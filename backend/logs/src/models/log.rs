use chrono::{DateTime, Utc};

// One row of the logs table
#[derive(sqlx::FromRow)]
pub struct LogRow {
    pub id: i32,
    pub log_timestamp: DateTime<Utc>,
    pub level: String,
    pub url: String,
    pub correlation_id: String,
    pub service: String,
    pub message: String,
    pub saved_at: DateTime<Utc>,
}

// A log read from RabbitMQ, before it is saved
#[derive(Debug, PartialEq)]
pub struct NewLog {
    pub timestamp: DateTime<Utc>,
    pub level: String,
    pub url: String,
    pub correlation_id: String,
    pub service: String,
    pub message: String,
}
