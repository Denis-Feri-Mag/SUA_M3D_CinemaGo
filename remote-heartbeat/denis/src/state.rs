use sqlx::PgPool;

// Shared by all handlers
#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    // A service is DOWN when its last heartbeat is older than this
    pub timeout_seconds: i64,
}
