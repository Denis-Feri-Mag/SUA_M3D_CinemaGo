mod auth;
mod config;
mod controllers;
mod db;
mod errors;
mod heartbeat;

mod logging;
mod models;
mod openapi;
mod routes;
mod services;
mod state;

#[cfg(test)]
mod endpoint_tests;

use config::Config;
use logging::logger;
use state::AppState;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() {
    // Only for messages from libraries like sqlx, our own logs use logging::logger
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("info,sqlx=warn,lapin=off")),
        )
        .init();

    let config = Config::from_env();
    // This service also sends its own logs to RabbitMQ, like every other service
    logger::init("logs-service", Some(config.rabbitmq_url.clone()));

    let pool = db::connect(&config.database_url).await;
    db::create_tables(&pool).await;
    heartbeat::start("logs-service", pool.clone());
    if let Some(grafana_db_password) = &config.grafana_db_password {
        db::create_grafana_reader(&pool, grafana_db_password).await;
    }

    let state = AppState {
        pool,
        rabbitmq_url: config.rabbitmq_url,
    };

    let app = routes::create_router(state);

    let address = format!("0.0.0.0:{}", config.port);
    let listener = tokio::net::TcpListener::bind(&address).await.unwrap();
    logger::info(&format!("logs service running on {address}"));
    axum::serve(listener, app).await.unwrap();
}
