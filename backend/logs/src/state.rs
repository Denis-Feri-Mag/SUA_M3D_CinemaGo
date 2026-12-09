use sqlx::PgPool;

// Shared by all handlers
#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub rabbitmq_url: String,
}
