// Endpoint tests that send requests straight to the router.
// They stop before the database, so the pool is lazy and never connects.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use sqlx::postgres::PgPoolOptions;
use tower::ServiceExt;

use crate::routes::create_router;
use crate::state::AppState;

// Nothing listens on port 1, so the database is "down"
fn app_without_database() -> axum::Router {
    create_router(AppState {
        pool: PgPoolOptions::new()
            .connect_lazy("postgres://nobody@localhost:1/none")
            .unwrap(),
        timeout_seconds: 60,
    })
}

async fn send(request: Request<Body>) -> (StatusCode, Value) {
    let response = app_without_database().oneshot(request).await.unwrap();
    let status = response.status();
    let body_bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&body_bytes).unwrap_or(Value::Null);
    (status, body)
}

fn post_heartbeat(body: &str) -> Request<Body> {
    Request::post("/heartbeat")
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

#[tokio::test]
async fn health_returns_ok() {
    let (status, body) = send(Request::get("/health").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn swagger_and_spec_are_served() {
    let response = app_without_database()
        .oneshot(Request::get("/docs/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let (status, body) = send(Request::get("/openapi.json").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["paths"]["/heartbeat"]["post"].is_object());
    assert!(body["paths"]["/status"]["get"].is_object());
    assert!(body["paths"]["/status/{serviceName}"]["get"].is_object());
    assert!(body["paths"]["/status/{serviceName}/history"]["get"].is_object());
    // The request body keeps the names from the assignment
    let properties = &body["components"]["schemas"]["HeartbeatRequest"]["properties"];
    assert!(properties["imeStoritve"].is_object());
    assert!(properties["odzivniCasMs"].is_object());
}

#[tokio::test]
async fn bad_status_gives_400() {
    let (status, body) = send(post_heartbeat(
        r#"{"imeStoritve":"users-service","status":"maybe","odzivniCasMs":42}"#,
    ))
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "status must be UP or DOWN");
}

#[tokio::test]
async fn empty_service_name_gives_400() {
    let (status, body) = send(post_heartbeat(r#"{"imeStoritve":"  ","status":"UP"}"#)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "imeStoritve is required");
}

#[tokio::test]
async fn negative_response_time_gives_400() {
    let (status, _) = send(post_heartbeat(
        r#"{"imeStoritve":"users-service","status":"UP","odzivniCasMs":-1}"#,
    ))
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn missing_service_name_gives_400() {
    let (status, body) = send(post_heartbeat(r#"{"status":"UP"}"#)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "invalid request body");
}

#[tokio::test]
async fn bad_limit_gives_400() {
    let (status, body) = send(
        Request::get("/status/users-service/history?limit=abc")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "invalid query value");

    let (status, body) = send(
        Request::get("/status/users-service/history?limit=0")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "limit must be between 1 and 1000");
}

#[tokio::test]
async fn unknown_path_gives_json_404() {
    let (status, body) = send(Request::get("/nothing").body(Body::empty()).unwrap()).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not found");
}

#[tokio::test]
async fn status_page_returns_html() {
    let response = app_without_database()
        .oneshot(Request::get("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);

    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("");
    assert!(content_type.contains("text/html"));

    let body_bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body_text = String::from_utf8(body_bytes.to_vec()).unwrap();
    assert!(body_text.contains("CinemaGo Status"));
}
