// Endpoint tests that send requests straight to the router.
// Most of them stop before the database and RabbitMQ, so the pool is lazy and never connects.
// The test marked #[ignore] needs the dev database and RabbitMQ, see the README.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::Value;
use sqlx::postgres::PgPoolOptions;
use tower::ServiceExt;

use crate::routes::create_router;
use crate::state::AppState;

const ADMIN_ID: &str = "00000000-0000-0000-0000-000000000001";
const USER_ID: &str = "00000000-0000-0000-0000-000000000002";

fn test_state(database_url: &str, rabbitmq_url: &str) -> AppState {
    AppState {
        pool: PgPoolOptions::new().connect_lazy(database_url).unwrap(),
        rabbitmq_url: rabbitmq_url.to_string(),
    }
}

// Nothing listens on port 1, so the database and RabbitMQ are "down"
fn app_without_database() -> axum::Router {
    create_router(test_state(
        "postgres://nobody@localhost:1/none",
        "amqp://guest:guest@127.0.0.1:1",
    ))
}

async fn send(app: axum::Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let body_bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&body_bytes).unwrap_or(Value::Null);
    (status, body)
}

// Request with the headers Traefik would set after the token check
fn user_request(method: &str, uri: &str, user_id: &str, role: &str) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("X-User-Id", user_id)
        .header("X-User-Role", role)
        .body(Body::empty())
        .unwrap()
}

#[tokio::test]
async fn health_returns_ok() {
    let request = Request::get("/health").body(Body::empty()).unwrap();
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["status"], "ok");
}

#[tokio::test]
async fn openapi_lists_all_paths() {
    let request = Request::get("/openapi.json").body(Body::empty()).unwrap();
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["paths"]["/logs"]["post"].is_object());
    assert!(body["paths"]["/logs"]["delete"].is_object());
    assert!(body["paths"]["/logs/{dateFrom}/{dateTo}"]["get"].is_object());
}

#[tokio::test]
async fn every_endpoint_has_a_summary() {
    let request = Request::get("/openapi.json").body(Body::empty()).unwrap();
    let (_, body) = send(app_without_database(), request).await;
    for (path, operations) in body["paths"].as_object().unwrap() {
        for (method, operation) in operations.as_object().unwrap() {
            assert!(
                operation["summary"].is_string(),
                "{method} {path} has no summary"
            );
        }
    }
}

#[tokio::test]
async fn logs_without_user_return_401() {
    for (method, uri) in [
        ("POST", "/logs"),
        ("GET", "/logs/2026-12-09/2026-12-09"),
        ("DELETE", "/logs"),
    ] {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let (status, body) = send(app_without_database(), request).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{method} {uri}");
        assert_eq!(body["error"], "missing or invalid user");
    }
}

#[tokio::test]
async fn logs_as_normal_user_return_403() {
    for (method, uri) in [
        ("POST", "/logs"),
        ("GET", "/logs/2026-12-09/2026-12-09"),
        ("DELETE", "/logs"),
    ] {
        let request = user_request(method, uri, USER_ID, "user");
        let (status, body) = send(app_without_database(), request).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{method} {uri}");
        assert_eq!(body["error"], "not allowed");
    }
}

#[tokio::test]
async fn bad_dates_return_400() {
    let request = user_request("GET", "/logs/yesterday/2026-12-09", ADMIN_ID, "admin");
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].as_str().unwrap().starts_with("dateFrom"));

    let request = user_request("GET", "/logs/2026-12-10/2026-12-09", ADMIN_ID, "admin");
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["error"], "dateFrom must be before dateTo");
}

#[tokio::test]
async fn pull_without_rabbitmq_returns_503() {
    let request = user_request("POST", "/logs", ADMIN_ID, "admin");
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(body["error"], "rabbitmq is not available, try again later");
}

#[tokio::test]
async fn correlation_id_is_returned_in_the_response() {
    let request = Request::get("/health")
        .header("X-Correlation-Id", "test-correlation-1")
        .body(Body::empty())
        .unwrap();
    let response = app_without_database().oneshot(request).await.unwrap();
    assert_eq!(response.headers()["x-correlation-id"], "test-correlation-1");
}

#[tokio::test]
async fn unknown_path_returns_404_json() {
    let request = Request::get("/nothing").body(Body::empty()).unwrap();
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["error"], "not found");
}

// Needs the dev database and RabbitMQ:
// TEST_DB_URL=postgres://m3d_logs:changeme@localhost:5439/m3d_logs
// TEST_RABBITMQ_URL=amqp://cinemago:changeme@localhost:5672
#[tokio::test]
#[ignore]
async fn pull_list_and_delete_with_database() {
    use lapin::options::BasicPublishOptions;
    use lapin::BasicProperties;

    use crate::logging::rabbitmq;

    let database_url = std::env::var("TEST_DB_URL").expect("TEST_DB_URL is not set");
    let rabbitmq_url = std::env::var("TEST_RABBITMQ_URL").expect("TEST_RABBITMQ_URL is not set");
    let state = test_state(&database_url, &rabbitmq_url);
    crate::db::create_tables(&state.pool).await;
    let app = create_router(state);

    // Start with an empty queue and database
    let (status, _) = send(
        app.clone(),
        user_request("POST", "/logs", ADMIN_ID, "admin"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = send(
        app.clone(),
        user_request("DELETE", "/logs", ADMIN_ID, "admin"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    // One JSON log like our services send and one plain text like the professor example
    let correlation_id = format!("test-{}", chrono::Utc::now().timestamp_micros());
    let json_log = serde_json::json!({
        "timestamp": chrono::Utc::now().to_rfc3339(),
        "level": "INFO",
        "url": "http://localhost:8080/api/test",
        "correlationId": correlation_id,
        "service": "test-service",
        "message": "test message",
    })
    .to_string();
    let (connection, channel) = rabbitmq::connect(&rabbitmq_url).await.unwrap();
    for payload in [json_log.as_str(), "plain text log"] {
        channel
            .basic_publish(
                rabbitmq::EXCHANGE.into(),
                rabbitmq::ROUTING_KEY.into(),
                BasicPublishOptions::default(),
                payload.as_bytes(),
                BasicProperties::default(),
            )
            .await
            .unwrap()
            .await
            .unwrap();
    }
    connection.close(200, "done".into()).await.ok();

    let (status, body) = send(
        app.clone(),
        user_request("POST", "/logs", ADMIN_ID, "admin"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["saved"].as_u64().unwrap() >= 2);

    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let uri = format!("/logs/{today}/{today}");
    let (status, body) = send(app.clone(), user_request("GET", &uri, ADMIN_ID, "admin")).await;
    assert_eq!(status, StatusCode::OK);
    let logs = body.as_array().unwrap();
    assert!(logs
        .iter()
        .any(|log| log["correlationId"] == correlation_id.as_str()
            && log["service"] == "test-service"));
    assert!(logs.iter().any(|log| log["message"] == "plain text log"));

    let (status, body) = send(
        app.clone(),
        user_request("DELETE", "/logs", ADMIN_ID, "admin"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["deleted"].as_u64().unwrap() >= 2);

    let (_, body) = send(app, user_request("GET", &uri, ADMIN_ID, "admin")).await;
    assert_eq!(body.as_array().unwrap().len(), 0);
}
