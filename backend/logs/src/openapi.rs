use utoipa::openapi::security::{HttpAuthScheme, HttpBuilder, SecurityScheme};
use utoipa::{Modify, OpenApi};

use crate::controllers::{health_controller, log_controller};

const API_DESCRIPTION: &str = "Logs service of CinemaGo. Every service sends its logs to RabbitMQ (exchange `cinemago-logs`, queue `cinemago-logs-queue`). This service pulls them from the queue, saves them in its database and shows them by date.

## How to call it

- **Through the Traefik gateway** (server `http://localhost:8080/api`): log in as admin with `POST /api/users/login`, then send `Authorization: Bearer <token>`. Traefik checks the token and passes `X-User-Id` and `X-User-Role` on.
- **Directly** (server `http://localhost:8088`): set `X-User-Id` and `X-User-Role: admin` yourself.

All `/logs` endpoints are for admins only (403 for normal users, 401 without a user).

## Correlation id

Every response has an `X-Correlation-Id` header. Send the same header to follow one call through all services.

## Errors

Every error from this service is JSON like `{\"error\": \"not allowed\"}`.";

#[derive(OpenApi)]
#[openapi(
    info(
        title = "CinemaGo logs service",
        version = "1.0.0",
        description = API_DESCRIPTION
    ),
    servers(
        (url = "http://localhost:8080/api", description = "Through the Traefik gateway (port 8080), use a bearer token"),
        (url = "http://localhost:8088", description = "Direct to the logs service (dev port 8088), set X-User-Id and X-User-Role yourself")
    ),
    tags(
        (name = "logs", description = "Pull, list and delete logs"),
        (name = "health", description = "Service status")
    ),
    paths(
        health_controller::health,
        log_controller::pull_logs,
        log_controller::get_logs,
        log_controller::delete_logs
    ),
    modifiers(&BearerAuth)
)]
pub struct ApiDoc;

// Adds the "Authorize" button for JWT in Swagger (used through Traefik)
struct BearerAuth;

impl Modify for BearerAuth {
    fn modify(&self, openapi: &mut utoipa::openapi::OpenApi) {
        // No license in Cargo.toml, so leave it out instead of an empty one
        openapi.info.license = None;
        if let Some(components) = openapi.components.as_mut() {
            components.add_security_scheme(
                "bearerAuth",
                SecurityScheme::Http(
                    HttpBuilder::new()
                        .scheme(HttpAuthScheme::Bearer)
                        .bearer_format("JWT")
                        .description(Some(
                            "Access token from POST /api/users/login (valid 15 minutes). Only checked by Traefik, which then sets X-User-Id and X-User-Role.",
                        ))
                        .build(),
                ),
            );
        }
    }
}
