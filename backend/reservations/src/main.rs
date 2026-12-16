mod auth;
mod clients;
mod config;
mod controllers;
mod db;
mod errors;

mod extractors;
mod heartbeat;
mod logging;
mod models;
mod openapi;
mod routes;
mod services;
mod state;

#[cfg(test)]
mod endpoint_tests;

use std::time::Duration;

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
    logger::init("reservations-service", config.rabbitmq_url.clone());

    let pool = db::connect(&config.database_url).await;
    db::create_tables(&pool).await;
    heartbeat::start("reservations-service", pool.clone());

    let http_client = reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
        .expect("could not create http client");

    let state = AppState {
        pool,
        screenings_url: config.screenings_url,
        notifications_url: config.notifications_url,
        http_client,
    };

    let app = routes::create_router(state);

    let address = format!("0.0.0.0:{}", config.port);
    let listener = tokio::net::TcpListener::bind(&address).await.unwrap();
    logger::info(&format!("reservations service running on {address}"));
    axum::serve(listener, app).await.unwrap();
}
