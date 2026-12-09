pub mod log_repository;

use sqlx::postgres::PgPoolOptions;
use sqlx::PgPool;

use crate::logging::logger;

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

pub const GRAFANA_READER: &str = "grafana_reader";

// Grafana reads the logs with its own user that can only read (SELECT) the logs table.
// Runs on every start, so a changed GRAFANA_DB_PASSWORD is used after a restart.
pub async fn create_grafana_reader(pool: &PgPool, password: &str) {
    // The password goes into the SQL as text, ' is doubled so it cannot end the text
    let password_text = format!("'{}'", password.replace('\'', "''"));
    let create_or_change_user = format!(
        "DO $$
        BEGIN
            IF EXISTS (SELECT FROM pg_roles WHERE rolname = '{GRAFANA_READER}') THEN
                ALTER ROLE {GRAFANA_READER} LOGIN PASSWORD {password_text};
            ELSE
                CREATE ROLE {GRAFANA_READER} LOGIN PASSWORD {password_text};
            END IF;
        END
        $$"
    );

    let result = async {
        sqlx::query(&create_or_change_user).execute(pool).await?;
        sqlx::query(&format!(
            "GRANT CONNECT ON DATABASE m3d_logs TO {GRAFANA_READER}"
        ))
        .execute(pool)
        .await?;
        sqlx::query(&format!("GRANT USAGE ON SCHEMA public TO {GRAFANA_READER}"))
            .execute(pool)
            .await?;
        sqlx::query(&format!("GRANT SELECT ON TABLE logs TO {GRAFANA_READER}"))
            .execute(pool)
            .await?;
        Ok::<(), sqlx::Error>(())
    }
    .await;

    match result {
        Ok(()) => logger::info("grafana_reader database user is ready"),
        // Grafana would not show logs, but the logs service itself still works
        Err(database_error) => logger::warn(&format!(
            "could not create the grafana_reader database user: {database_error}"
        )),
    }
}
