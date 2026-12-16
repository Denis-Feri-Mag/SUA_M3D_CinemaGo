pub mod heartbeat_repository;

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
    sqlx::query(
        "CREATE TABLE IF NOT EXISTS heartbeats (
            id SERIAL PRIMARY KEY,
            service_name TEXT NOT NULL,
            status TEXT NOT NULL,
            response_time_ms INTEGER,
            received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )",
    )
    .execute(pool)
    .await
    .expect("could not create the heartbeats table");

    sqlx::query(
        "CREATE INDEX IF NOT EXISTS heartbeats_service_name ON heartbeats (service_name, received_at)",
    )
    .execute(pool)
    .await
    .expect("could not create the service_name index");
}
