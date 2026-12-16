mod config;
mod controllers;
mod db;
mod errors;
mod extractors;
mod models;
mod openapi;
mod routes;
mod state;

#[cfg(test)]
mod endpoint_tests;

use config::Config;
use state::AppState;

#[tokio::main]
async fn main() {
    let config = Config::from_env();

    let pool = db::connect(&config.database_url).await;
    db::create_tables(&pool).await;

    let state = AppState {
        pool,
        timeout_seconds: config.timeout_seconds,
    };

    let app = routes::create_router(state);

    // Render sets PORT itself
    let address = format!("0.0.0.0:{}", config.port);
    let listener = tokio::net::TcpListener::bind(&address).await.unwrap();
    println!("heartbeat service running on {address}");
    axum::serve(listener, app).await.unwrap();
}
