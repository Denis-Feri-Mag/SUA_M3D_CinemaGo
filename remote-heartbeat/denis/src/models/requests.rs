use serde::Deserialize;
use utoipa::ToSchema;

// Body of POST /heartbeat. The field names are the ones from the assignment.
#[derive(Deserialize, ToSchema)]
pub struct HeartbeatRequest {
    /// Name of the service that sends the heartbeat.
    #[serde(rename = "imeStoritve")]
    #[schema(rename = "imeStoritve", example = "users-service")]
    pub service_name: String,
    /// UP or DOWN, what the service says about itself.
    #[schema(example = "UP")]
    pub status: String,
    /// How long a simple check in the service took, in milliseconds.
    #[serde(rename = "odzivniCasMs")]
    #[schema(rename = "odzivniCasMs", example = 42)]
    pub response_time_ms: Option<i32>,
}
