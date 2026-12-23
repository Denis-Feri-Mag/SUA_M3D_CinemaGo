use axum::extract::{DefaultBodyLimit, FromRequestParts, Path, Query, State};
use axum::http::request::Parts;
use axum::response::Html;
use axum::routing::{get, post};
use axum::Router;
use serde::de::DeserializeOwned;
use utoipa::OpenApi;
use utoipa_swagger_ui::{Config, SwaggerUi};

use crate::controllers::health_controller;
use crate::controllers::heartbeat_controller::{self, HistoryQuery};
use crate::errors::ApiError;
use crate::models::responses::HeartbeatResponse;
use crate::openapi::ApiDoc;
use crate::state::AppState;

const STATUS_PAGE_HTML: &str = include_str!("../static/index.html");

// Query values like ?limit=abc also get our JSON error
pub struct QueryParams<T>(pub T);

impl<T, S> FromRequestParts<S> for QueryParams<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, ApiError> {
        match Query::<T>::from_request_parts(parts, state).await {
            Ok(Query(value)) => Ok(QueryParams(value)),
            Err(_rejection) => Err(ApiError::bad_request("invalid query value")),
        }
    }
}

pub fn create_router(state: AppState) -> Router {
    Router::new()
        .route("/", get(status_page))
        .route("/health", get(health_controller::health))
        .route("/heartbeat", post(heartbeat_controller::record_heartbeat))
        .route("/status", get(heartbeat_controller::get_all_statuses))
        .route(
            "/status/{service_name}",
            get(heartbeat_controller::get_service_status),
        )
        .route("/status/{service_name}/history", get(history_handler))
        // Relative spec url so Swagger also works if it is put behind a gateway
        .merge(
            SwaggerUi::new("/docs")
                .url("/openapi.json", ApiDoc::openapi())
                .config(Config::new(["../openapi.json"])),
        )
        .fallback(not_found)
        // Heartbeats are small
        .layer(DefaultBodyLimit::max(16 * 1024))
        .with_state(state)
}

async fn status_page() -> Html<&'static str> {
    Html(STATUS_PAGE_HTML)
}

async fn history_handler(
    state: State<AppState>,
    path: Path<String>,
    QueryParams(query): QueryParams<HistoryQuery>,
) -> Result<axum::Json<Vec<HeartbeatResponse>>, ApiError> {
    heartbeat_controller::get_service_history(state, path, Query(query)).await
}

async fn not_found() -> ApiError {
    ApiError::not_found("not found")
}
