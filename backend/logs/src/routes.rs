use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{middleware, Router};
use utoipa::OpenApi;
use utoipa_swagger_ui::{Config, SwaggerUi};

use crate::controllers::{health_controller, log_controller};
use crate::errors::ApiError;
use crate::logging::middleware::log_requests;
use crate::openapi::ApiDoc;
use crate::state::AppState;

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/health", get(health_controller::health))
        .route(
            "/logs",
            post(log_controller::pull_logs).delete(log_controller::delete_logs),
        )
        .route("/logs/{date_from}/{date_to}", get(log_controller::get_logs))
        // Relative spec url so Swagger also works behind Traefik on /api/logs/docs/
        .merge(
            SwaggerUi::new("/docs")
                .url("/openapi.json", ApiDoc::openapi())
                .config(Config::new(["../openapi.json"])),
        )
        // Unknown paths also get a JSON error
        .fallback(not_found)
        // Correlation id and one log line per request with method, path, status and time
        .layer(middleware::from_fn(log_requests))
        .with_state(state)
}

async fn not_found() -> ApiError {
    ApiError::new(StatusCode::NOT_FOUND, "not found")
}
