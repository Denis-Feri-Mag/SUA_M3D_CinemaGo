use std::time::Instant;

use axum::extract::Request;
use axum::http::{HeaderMap, HeaderValue};
use axum::middleware::Next;
use axum::response::Response;
use uuid::Uuid;

use crate::logging::logger::{self, RequestInfo, REQUEST_INFO};

pub const CORRELATION_HEADER: &str = "X-Correlation-Id";

// Runs for every request: takes the correlation id from the request (or makes a new one),
// logs method, path, status and time, and returns the id in the response header
pub async fn log_requests(request: Request, next: Next) -> Response {
    let correlation_id = read_correlation_id(request.headers());
    let request_info = RequestInfo {
        correlation_id: correlation_id.clone(),
        url: full_url(&request),
    };
    let method = request.method().clone();
    let path = request.uri().path().to_string();
    let started = Instant::now();

    let mut response = REQUEST_INFO
        .scope(request_info, async move {
            let response = next.run(request).await;
            // Docker calls /health every few seconds, that would only fill the logs
            if path != "/health" {
                let status = response.status();
                let message = format!(
                    "{method} {path} {} in {} ms",
                    status.as_u16(),
                    started.elapsed().as_millis()
                );
                if status.is_server_error() {
                    logger::error(&message);
                } else if status.is_client_error() {
                    logger::warn(&message);
                } else {
                    logger::info(&message);
                }
            }
            response
        })
        .await;

    if let Ok(header_value) = HeaderValue::from_str(&correlation_id) {
        response
            .headers_mut()
            .insert(CORRELATION_HEADER, header_value);
    }
    response
}

// Uses the id from the header if it looks fine, otherwise a new UUID
pub fn read_correlation_id(headers: &HeaderMap) -> String {
    headers
        .get(CORRELATION_HEADER)
        .and_then(|value| value.to_str().ok())
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty() && value.len() <= 100)
        .unwrap_or_else(|| Uuid::new_v4().to_string())
}

// The url like the caller sees it. Traefik removes /api, but tells us in X-Forwarded-Prefix.
fn full_url(request: &Request) -> String {
    let headers = request.headers();
    let read_header = |name: &str| {
        headers
            .get(name)
            .and_then(|value| value.to_str().ok())
            .unwrap_or("")
            .to_string()
    };

    let mut scheme = read_header("X-Forwarded-Proto");
    if scheme.is_empty() {
        scheme = "http".to_string();
    }
    let host = read_header("Host");
    let prefix = read_header("X-Forwarded-Prefix");
    let path_and_query = request
        .uri()
        .path_and_query()
        .map(|value| value.as_str())
        .unwrap_or("/");

    format!("{scheme}://{host}{prefix}{path_and_query}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;

    #[test]
    fn keeps_correlation_id_from_header() {
        let mut headers = HeaderMap::new();
        headers.insert(CORRELATION_HEADER, "abc-123".parse().unwrap());
        assert_eq!(read_correlation_id(&headers), "abc-123");
    }

    #[test]
    fn makes_new_id_when_missing_or_bad() {
        assert!(Uuid::parse_str(&read_correlation_id(&HeaderMap::new())).is_ok());
        let mut headers = HeaderMap::new();
        headers.insert(CORRELATION_HEADER, "x".repeat(200).parse().unwrap());
        assert!(Uuid::parse_str(&read_correlation_id(&headers)).is_ok());
    }

    #[test]
    fn url_puts_back_the_traefik_prefix() {
        let request = Request::builder()
            .uri("/users/me?page=1")
            .header("Host", "localhost:8080")
            .header("X-Forwarded-Prefix", "/api")
            .body(Body::empty())
            .unwrap();
        assert_eq!(
            full_url(&request),
            "http://localhost:8080/api/users/me?page=1"
        );
    }
}
