// Controllers only read the request (path, logged in user),
// call the service and turn the result into an HTTP response.

use axum::extract::{Path, State};
use axum::Json;

use crate::auth::current_user::CurrentUser;
use crate::errors::ApiError;
use crate::models::responses::{DeletedResponse, ErrorResponse, LogResponse, SavedResponse};
use crate::services::log_service;
use crate::state::AppState;

#[utoipa::path(
    post,
    path = "/logs",
    tag = "logs",
    summary = "Pull logs from RabbitMQ",
    description = "Connects to RabbitMQ, takes all messages from the `cinemago-logs-queue` queue and saves them to the database. The queue is empty after this.\n\n\
**Who can call it:** admin.",
    security(("bearerAuth" = [])),
    responses(
        (status = 200, description = "How many logs were saved.", body = SavedResponse, example = json!({ "saved": 42 })),
        (status = 401, description = "No logged in user (X-User-Id or X-User-Role missing). Through the gateway the token is missing or invalid.", body = ErrorResponse, example = json!({ "error": "missing or invalid user" })),
        (status = 403, description = "You are not an admin.", body = ErrorResponse, example = json!({ "error": "not allowed" })),
        (status = 500, description = "Unexpected database error. The details are only in the service log.", body = ErrorResponse, example = json!({ "error": "database error" })),
        (status = 503, description = "RabbitMQ is not running. Nothing was taken from the queue.", body = ErrorResponse, example = json!({ "error": "rabbitmq is not available, try again later" }))
    )
)]
pub async fn pull_logs(
    State(state): State<AppState>,
    current_user: CurrentUser,
) -> Result<Json<SavedResponse>, ApiError> {
    let saved = log_service::pull_logs(&state, &current_user).await?;
    Ok(Json(SavedResponse { saved }))
}

#[utoipa::path(
    get,
    path = "/logs/{dateFrom}/{dateTo}",
    tag = "logs",
    summary = "Logs between two dates",
    description = "Returns the saved logs whose own timestamp is between the two dates, sorted by time.\n\n\
Use dates like `2026-12-09` (UTC, `dateTo` includes the whole day) or full times like `2026-12-09T10:30:00Z`.\n\n\
**Who can call it:** admin.",
    security(("bearerAuth" = [])),
    params(
        ("dateFrom" = String, Path, description = "Start date or time", example = "2026-12-09"),
        ("dateTo" = String, Path, description = "End date or time", example = "2026-12-09")
    ),
    responses(
        (status = 200, description = "The logs, can be empty.", body = Vec<LogResponse>),
        (status = 400, description = "A date is not valid, or dateFrom is after dateTo.", body = ErrorResponse, example = json!({ "error": "dateFrom must be before dateTo" })),
        (status = 401, description = "No logged in user (X-User-Id or X-User-Role missing). Through the gateway the token is missing or invalid.", body = ErrorResponse, example = json!({ "error": "missing or invalid user" })),
        (status = 403, description = "You are not an admin.", body = ErrorResponse, example = json!({ "error": "not allowed" })),
        (status = 500, description = "Unexpected database error. The details are only in the service log.", body = ErrorResponse, example = json!({ "error": "database error" }))
    )
)]
pub async fn get_logs(
    State(state): State<AppState>,
    current_user: CurrentUser,
    Path((date_from, date_to)): Path<(String, String)>,
) -> Result<Json<Vec<LogResponse>>, ApiError> {
    let logs = log_service::get_logs(&state, &current_user, &date_from, &date_to).await?;
    Ok(Json(logs))
}

#[utoipa::path(
    delete,
    path = "/logs",
    tag = "logs",
    summary = "Delete all saved logs",
    description = "Deletes every log from the database. Logs that are still in RabbitMQ are not touched.\n\n\
**Who can call it:** admin.",
    security(("bearerAuth" = [])),
    responses(
        (status = 200, description = "How many logs were deleted.", body = DeletedResponse, example = json!({ "deleted": 42 })),
        (status = 401, description = "No logged in user (X-User-Id or X-User-Role missing). Through the gateway the token is missing or invalid.", body = ErrorResponse, example = json!({ "error": "missing or invalid user" })),
        (status = 403, description = "You are not an admin.", body = ErrorResponse, example = json!({ "error": "not allowed" })),
        (status = 500, description = "Unexpected database error. The details are only in the service log.", body = ErrorResponse, example = json!({ "error": "database error" }))
    )
)]
pub async fn delete_logs(
    State(state): State<AppState>,
    current_user: CurrentUser,
) -> Result<Json<DeletedResponse>, ApiError> {
    let deleted = log_service::delete_logs(&state, &current_user).await?;
    Ok(Json(DeletedResponse { deleted }))
}
