use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use chrono::Utc;
use serde::Deserialize;

use crate::db::heartbeat_repository::{self, HeartbeatRow, LastHeartbeatRow};
use crate::errors::ApiError;
use crate::extractors::Json as RequestJson;
use crate::models::requests::HeartbeatRequest;
use crate::models::responses::{ErrorResponse, HeartbeatResponse, ServiceStatusResponse};
use crate::state::AppState;

// Turns the last heartbeat into the current status.
// DOWN when the service said DOWN, or when the heartbeat is too old.
fn to_status(row: LastHeartbeatRow, timeout_seconds: i64) -> ServiceStatusResponse {
    let seconds_since_last_heartbeat = (Utc::now() - row.received_at).num_seconds();
    let is_up = row.status == "UP" && seconds_since_last_heartbeat <= timeout_seconds;

    ServiceStatusResponse {
        service_name: row.service_name,
        status: if is_up { "UP" } else { "DOWN" }.to_string(),
        reported_status: row.status,
        last_heartbeat: row.received_at,
        seconds_since_last_heartbeat,
        response_time_ms: row.response_time_ms,
        heartbeat_count: row.heartbeat_count,
    }
}

fn to_heartbeat_response(row: HeartbeatRow) -> HeartbeatResponse {
    HeartbeatResponse {
        id: row.id,
        service_name: row.service_name,
        status: row.status,
        response_time_ms: row.response_time_ms,
        received_at: row.received_at,
    }
}

#[utoipa::path(
    post,
    path = "/heartbeat",
    tag = "heartbeat",
    summary = "Record a heartbeat",
    description = "Called by the services, on start and then every 30 seconds. Saves the heartbeat with the time it was received.",
    request_body = HeartbeatRequest,
    responses(
        (status = 201, description = "Heartbeat saved.", body = HeartbeatResponse),
        (status = 400, description = "imeStoritve is empty, status is not UP or DOWN, or the body is not valid JSON.", body = ErrorResponse, example = json!({ "error": "status must be UP or DOWN" }))
    )
)]
pub async fn record_heartbeat(
    State(state): State<AppState>,
    RequestJson(body): RequestJson<HeartbeatRequest>,
) -> Result<(StatusCode, Json<HeartbeatResponse>), ApiError> {
    let service_name = body.service_name.trim().to_string();
    if service_name.is_empty() {
        return Err(ApiError::bad_request("imeStoritve is required"));
    }
    let status = body.status.trim().to_uppercase();
    if status != "UP" && status != "DOWN" {
        return Err(ApiError::bad_request("status must be UP or DOWN"));
    }
    if let Some(response_time_ms) = body.response_time_ms {
        if response_time_ms < 0 {
            return Err(ApiError::bad_request("odzivniCasMs cannot be negative"));
        }
    }

    let saved = heartbeat_repository::insert_heartbeat(
        &state.pool,
        &service_name,
        &status,
        body.response_time_ms,
    )
    .await?;
    Ok((StatusCode::CREATED, Json(to_heartbeat_response(saved))))
}

#[utoipa::path(
    get,
    path = "/status",
    tag = "status",
    summary = "Current status of all services",
    description = "One entry per service that sent at least one heartbeat, sorted by name. A service is DOWN when its last heartbeat is older than HEARTBEAT_TIMEOUT_SECONDS (default 60) or when it said DOWN.",
    responses(
        (status = 200, description = "Status of every service, can be empty.", body = Vec<ServiceStatusResponse>)
    )
)]
pub async fn get_all_statuses(
    State(state): State<AppState>,
) -> Result<Json<Vec<ServiceStatusResponse>>, ApiError> {
    let rows = heartbeat_repository::get_last_heartbeats(&state.pool).await?;
    let statuses = rows
        .into_iter()
        .map(|row| to_status(row, state.timeout_seconds))
        .collect();
    Ok(Json(statuses))
}

#[utoipa::path(
    get,
    path = "/status/{serviceName}",
    tag = "status",
    summary = "Details and last heartbeat of one service",
    params(("serviceName" = String, Path, description = "Service name, like users-service", example = "users-service")),
    responses(
        (status = 200, description = "Status and last heartbeat of the service.", body = ServiceStatusResponse),
        (status = 404, description = "No heartbeat was received from this service yet.", body = ErrorResponse, example = json!({ "error": "service not found" }))
    )
)]
pub async fn get_service_status(
    State(state): State<AppState>,
    Path(service_name): Path<String>,
) -> Result<Json<ServiceStatusResponse>, ApiError> {
    let row = heartbeat_repository::get_last_heartbeat(&state.pool, &service_name)
        .await?
        .ok_or(ApiError::not_found("service not found"))?;
    Ok(Json(to_status(row, state.timeout_seconds)))
}

#[derive(Deserialize)]
pub struct HistoryQuery {
    pub limit: Option<i64>,
}

#[utoipa::path(
    get,
    path = "/status/{serviceName}/history",
    tag = "status",
    summary = "Heartbeat history of one service",
    description = "Received heartbeats of the service with their response times, newest first.",
    params(
        ("serviceName" = String, Path, description = "Service name, like users-service", example = "users-service"),
        ("limit" = Option<i64>, Query, description = "How many heartbeats to return, 1 to 1000 (default 100)", example = 100)
    ),
    responses(
        (status = 200, description = "The heartbeats, newest first.", body = Vec<HeartbeatResponse>),
        (status = 400, description = "limit is not between 1 and 1000.", body = ErrorResponse, example = json!({ "error": "limit must be between 1 and 1000" })),
        (status = 404, description = "No heartbeat was received from this service yet.", body = ErrorResponse, example = json!({ "error": "service not found" }))
    )
)]
pub async fn get_service_history(
    State(state): State<AppState>,
    Path(service_name): Path<String>,
    Query(query): Query<HistoryQuery>,
) -> Result<Json<Vec<HeartbeatResponse>>, ApiError> {
    let limit = query.limit.unwrap_or(100);
    if !(1..=1000).contains(&limit) {
        return Err(ApiError::bad_request("limit must be between 1 and 1000"));
    }

    // Unknown service gives 404, not an empty list
    if heartbeat_repository::get_last_heartbeat(&state.pool, &service_name)
        .await?
        .is_none()
    {
        return Err(ApiError::not_found("service not found"));
    }

    let rows = heartbeat_repository::get_history(&state.pool, &service_name, limit).await?;
    Ok(Json(rows.into_iter().map(to_heartbeat_response).collect()))
}
