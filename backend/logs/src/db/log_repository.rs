use chrono::{DateTime, Utc};
use sqlx::PgPool;

use crate::models::log::{LogRow, NewLog};

pub async fn insert_log(pool: &PgPool, log: &NewLog) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO logs (log_timestamp, level, url, correlation_id, service, message)
         VALUES ($1, $2, $3, $4, $5, $6)",
    )
    .bind(log.timestamp)
    .bind(&log.level)
    .bind(&log.url)
    .bind(&log.correlation_id)
    .bind(&log.service)
    .bind(&log.message)
    .execute(pool)
    .await?;
    Ok(())
}

// from is included, to is not
pub async fn get_logs_between(
    pool: &PgPool,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<Vec<LogRow>, sqlx::Error> {
    sqlx::query_as::<_, LogRow>(
        "SELECT id, log_timestamp, level, url, correlation_id, service, message, saved_at
         FROM logs
         WHERE log_timestamp >= $1 AND log_timestamp < $2
         ORDER BY log_timestamp, id",
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
}

pub async fn delete_all_logs(pool: &PgPool) -> Result<u64, sqlx::Error> {
    let result = sqlx::query("DELETE FROM logs").execute(pool).await?;
    Ok(result.rows_affected())
}
