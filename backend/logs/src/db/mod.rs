pub mod log_repository;

use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;

pub async fn connect(database_url: &str) -> PgPool {
    // One pool shared by all requests
    PgPoolOptions::new()
        .max_connections(5)
        .connect(database_url)
        .await
        .expect("could not connect to the database")
}

// Simple migration, runs on every start
pub async fn create_tables(pool: &PgPool) {
    // log_timestamp is when the log happened in the other service, saved_at is when we pulled it
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS logs (
            id SERIAL PRIMARY KEY,
            log_timestamp TIMESTAMPTZ NOT NULL,
            level TEXT NOT NULL,
            url TEXT NOT NULL,
            correlation_id TEXT NOT NULL,
            service TEXT NOT NULL,
            message TEXT NOT NULL,
            saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )",
    )
    .execute(pool)
    .await
    .expect("could not create the logs table");

    // GET /logs/{dateFrom}/{dateTo} searches by this column
    sqlx::query("CREATE INDEX IF NOT EXISTS logs_log_timestamp ON logs (log_timestamp)")
        .execute(pool)
        .await
        .expect("could not create the log_timestamp index");
}
