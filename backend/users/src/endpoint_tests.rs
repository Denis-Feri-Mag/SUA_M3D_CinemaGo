// Endpoint tests that send requests straight to the router.
// Most of them stop before the database, so the pool is lazy and never connects.
// The test marked #[ignore] needs the dev database, see the README.

use axum::body::Body;
use axum::http::{Request, StatusCode};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;

use sqlx::postgres::PgPoolOptions;
use tower::ServiceExt;

use crate::rate_limit::RateLimiter;
use crate::routes::create_router;
use crate::state::AppState;

fn test_state(database_url: &str) -> AppState {
    AppState {
        pool: PgPoolOptions::new().connect_lazy(database_url).unwrap(),
        jwt_secret: "test-secret".to_string(),
        notifications_url: "http://localhost:1".to_string(),
        // Nothing listens here, so /users/me gets an empty reservation list
        reservations_url: "http://127.0.0.1:1".to_string(),
        access_token_minutes: 15,
        http_client: reqwest::Client::new(),
        cache: None,
        cache_ttl_seconds: 300,
        // Off here, rate_limit_returns_429 turns it on
        rate_limiter: Arc::new(RateLimiter::new(0, 60)),
    }
}

fn app_without_database() -> axum::Router {
    create_router(test_state("postgres://nobody@localhost:1/none"))
}

async fn send(app: axum::Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let body_bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&body_bytes).unwrap_or(Value::Null);
    (status, body)
}

fn json_request(method: &str, uri: &str, body: Value) -> Request<Body> {
    Request::builder()
        .method(method)
        .uri(uri)
        .header("Content-Type", "application/json")
        .body(Body::from(body.to_string()))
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
async fn verify_without_token_returns_401() {
    let request = Request::get("/auth/verify").body(Body::empty()).unwrap();
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);
    assert_eq!(body["error"], "missing or invalid token");
}

#[tokio::test]
async fn register_with_short_password_returns_400() {
    let request = json_request(
        "POST",
        "/users/register",
        json!({ "name": "Test", "email": "test@example.com", "password": "1" }),
    );
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body["error"].is_string());
}

#[tokio::test]
async fn rate_limit_returns_429() {
    let mut state = test_state("postgres://nobody@localhost:1/none");
    state.rate_limiter = Arc::new(RateLimiter::new(2, 60));
    let app = create_router(state);

    // Bad JSON stops before the database, the limit still counts it
    for _ in 0..2 {
        let request = json_request("POST", "/users/login", json!("not an object"));
        let (status, _) = send(app.clone(), request).await;
        assert_ne!(status, StatusCode::TOO_MANY_REQUESTS);
    }

    let request = json_request("POST", "/users/login", json!("not an object"));
    let response = app.oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(response.headers().contains_key("retry-after"));
}

#[tokio::test]
async fn openapi_lists_the_endpoints() {
    let request = Request::get("/openapi.json").body(Body::empty()).unwrap();
    let (status, body) = send(app_without_database(), request).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["paths"]["/users/register"].is_object());
    assert!(body["paths"]["/auth/verify"].is_object());
}

#[tokio::test]
async fn every_endpoint_has_a_summary_and_errors() {
    let request = Request::get("/openapi.json").body(Body::empty()).unwrap();
    let (_, body) = send(app_without_database(), request).await;
    for (path, operations) in body["paths"].as_object().unwrap() {
        for (method, operation) in operations.as_object().unwrap() {
            assert!(
                operation["summary"].is_string(),
                "{method} {path} has no summary"
            );
            assert!(
                operation["description"].is_string(),
                "{method} {path} has no description"
            );
            if path != "/health" {
                assert!(
                    operation["responses"]["500"].is_object(),
                    "{method} {path} has no 500"
                );
            }
        }
    }
}

#[tokio::test]
async fn reservations_service_down_gives_empty_list() {
    let state = test_state("postgres://nobody@localhost:1/none");
    let reservations =
        crate::clients::reservations::get_reservations_of_user(&state, uuid::Uuid::nil(), "user")
            .await;
    assert!(reservations.is_empty());
}

// Needs the dev database: TEST_DB_URL=postgres://m3d_users:changeme@localhost:5432/m3d_users cargo test -- --ignored
#[tokio::test]
#[ignore]
async fn register_login_and_get_user_with_database() {
    let database_url = std::env::var("TEST_DB_URL").expect("TEST_DB_URL is not set");
    let state = test_state(&database_url);
    crate::db::create_tables(&state.pool).await;
    let app = create_router(state);

    // Unique email so the test can run more than once
    let email = format!("test{}@example.com", chrono::Utc::now().timestamp_micros());
    let register = json_request(
        "POST",
        "/users/register",
        json!({ "name": "Test", "email": email, "password": "secret123" }),
    );
    let (status, user) = send(app.clone(), register).await;
    assert_eq!(status, StatusCode::CREATED);
    assert!(user.get("passwordHash").is_none());

    let login = json_request(
        "POST",
        "/users/login",
        json!({ "email": email, "password": "secret123" }),
    );
    let (status, login_body) = send(app.clone(), login).await;
    assert_eq!(status, StatusCode::OK);
    assert!(login_body["token"].is_string());
    assert!(login_body["refreshToken"].is_string());

    // The reservations service is not running here, so the list is empty
    let get_me = Request::get("/users/me")
        .header(
            "Authorization",
            format!("Bearer {}", login_body["token"].as_str().unwrap()),
        )
        .body(Body::empty())
        .unwrap();
    let (status, me_body) = send(app.clone(), get_me).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(me_body["email"], email);
    assert_eq!(me_body["reservations"], json!([]));

    let get_user = Request::get(format!("/users/{}", user["id"].as_str().unwrap()))
        .body(Body::empty())
        .unwrap();
    let (status, found_user) = send(app, get_user).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(found_user["email"], email);
}

#[tokio::test]
async fn correlation_id_is_returned_in_the_response() {
    let request = Request::get("/auth/verify")
        .header("X-Correlation-Id", "test-correlation-1")
        .body(Body::empty())
        .unwrap();
    let response = app_without_database().oneshot(request).await.unwrap();
    assert_eq!(response.headers()["x-correlation-id"], "test-correlation-1");
}

#[tokio::test]
async fn correlation_id_is_made_when_missing() {
    let request = Request::get("/health").body(Body::empty()).unwrap();
    let response = app_without_database().oneshot(request).await.unwrap();
    let correlation_id = response.headers()["x-correlation-id"].to_str().unwrap();
    assert!(uuid::Uuid::parse_str(correlation_id).is_ok());
}
