use utoipa::OpenApi;

use crate::controllers::{health_controller, heartbeat_controller};

const API_DESCRIPTION: &str = "Heartbeat / status monitor for the CinemaGo services. The services send a heartbeat with POST /heartbeat on start and every 30 seconds.

A service is UP when its last heartbeat is not older than HEARTBEAT_TIMEOUT_SECONDS (default 60) and said UP. Otherwise it is DOWN.

Errors are JSON like {\"error\": \"service not found\"}.";

#[derive(OpenApi)]
#[openapi(
    info(
        title = "CinemaGo heartbeat service",
        version = "1.0.0",
        description = API_DESCRIPTION
    ),
    tags(
        (name = "heartbeat", description = "Record heartbeats"),
        (name = "status", description = "Current status and history"),
        (name = "health", description = "Service status")
    ),
    paths(
        health_controller::health,
        heartbeat_controller::record_heartbeat,
        heartbeat_controller::get_all_statuses,
        heartbeat_controller::get_service_status,
        heartbeat_controller::get_service_history
    )
)]
pub struct ApiDoc;
