use std::sync::OnceLock;

use chrono::{DateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use tokio::sync::mpsc::UnboundedSender;
use uuid::Uuid;

use crate::logging::rabbitmq;

// Correlation id and url of the request that is running right now.
// The middleware sets it, so every log and outgoing call during the request can read it.
#[derive(Clone)]
pub struct RequestInfo {
    pub correlation_id: String,
    pub url: String,
}

tokio::task_local! {
    pub static REQUEST_INFO: RequestInfo;
}

static SERVICE_NAME: OnceLock<String> = OnceLock::new();
static RABBITMQ_SENDER: OnceLock<UnboundedSender<String>> = OnceLock::new();

// The JSON message that is sent to RabbitMQ
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LogMessage {
    pub timestamp: String,
    pub level: String,
    pub url: String,
    pub correlation_id: String,
    pub service: String,
    pub message: String,
}

// Called once in main. Without a RabbitMQ url the logs only go to stdout.
pub fn init(service_name: &str, rabbitmq_url: Option<String>) {
    SERVICE_NAME.set(service_name.to_string()).ok();
    if let Some(url) = rabbitmq_url {
        RABBITMQ_SENDER.set(rabbitmq::start_publisher(url)).ok();
    }
}

pub fn info(message: &str) {
    write_log("INFO", message, true);
}

pub fn warn(message: &str) {
    write_log("WARN", message, true);
}

pub fn error(message: &str) {
    write_log("ERROR", message, true);
}

// For problems with RabbitMQ itself, sending those to RabbitMQ would not work
pub fn warn_stdout_only(message: &str) {
    write_log("WARN", message, false);
}

// Correlation id of the current request, outgoing calls send it on.
// Outside of a request (for example on startup) a new one is made.
// The logs service calls nobody, so it does not use it.
#[allow(dead_code)]
pub fn correlation_id() -> String {
    REQUEST_INFO
        .try_with(|request_info| request_info.correlation_id.clone())
        .unwrap_or_else(|_| Uuid::new_v4().to_string())
}

fn write_log(level: &str, message: &str, send_to_rabbitmq: bool) {
    let now = Utc::now();
    let (correlation_id, url) = REQUEST_INFO
        .try_with(|request_info| {
            (
                request_info.correlation_id.clone(),
                request_info.url.clone(),
            )
        })
        .unwrap_or(("-".to_string(), "-".to_string()));

    let log_message = LogMessage {
        timestamp: now.to_rfc3339_opts(SecondsFormat::Millis, true),
        level: level.to_string(),
        url,
        correlation_id,
        service: SERVICE_NAME
            .get()
            .cloned()
            .unwrap_or("unknown-service".to_string()),
        message: message.to_string(),
    };

    println!("{}", format_line(&log_message, now));

    // Only puts the message in a channel, a background task sends it to RabbitMQ
    if !send_to_rabbitmq {
        return;
    }
    if let Some(sender) = RABBITMQ_SENDER.get() {
        if let Ok(json) = serde_json::to_string(&log_message) {
            sender.send(json).ok();
        }
    }
}

// 2026-12-09 10:30:00,123 INFO http://localhost:8080/api/users/me Correlation: 4f1c... [users-service] - GET /users/me 200 in 12 ms
pub fn format_line(log_message: &LogMessage, time: DateTime<Utc>) -> String {
    format!(
        "{} {} {} Correlation: {} [{}] - {}",
        time.format("%Y-%m-%d %H:%M:%S,%3f"),
        log_message.level,
        log_message.url,
        log_message.correlation_id,
        log_message.service,
        log_message.message
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn line_has_the_agreed_format() {
        let time = Utc.with_ymd_and_hms(2026, 12, 9, 10, 30, 0).unwrap();
        let log_message = LogMessage {
            timestamp: "2026-12-09T10:30:00.000Z".to_string(),
            level: "INFO".to_string(),
            url: "http://localhost:8080/api/users/me".to_string(),
            correlation_id: "123".to_string(),
            service: "users-service".to_string(),
            message: "GET /users/me 200 in 12 ms".to_string(),
        };
        assert_eq!(
            format_line(&log_message, time),
            "2026-12-09 10:30:00,000 INFO http://localhost:8080/api/users/me Correlation: 123 [users-service] - GET /users/me 200 in 12 ms"
        );
    }

    #[test]
    fn json_uses_camel_case() {
        let log_message = LogMessage {
            timestamp: "2026-12-09T10:30:00.000Z".to_string(),
            level: "WARN".to_string(),
            url: "-".to_string(),
            correlation_id: "abc".to_string(),
            service: "users-service".to_string(),
            message: "test".to_string(),
        };
        let json = serde_json::to_value(&log_message).unwrap();
        assert_eq!(json["correlationId"], "abc");
        assert_eq!(json["level"], "WARN");
    }

    #[tokio::test]
    async fn correlation_id_comes_from_the_request() {
        let request_info = RequestInfo {
            correlation_id: "from-request".to_string(),
            url: "http://localhost/test".to_string(),
        };
        let found = REQUEST_INFO
            .scope(request_info, async { correlation_id() })
            .await;
        assert_eq!(found, "from-request");
        // Outside a request a new UUID is made
        assert!(Uuid::parse_str(&correlation_id()).is_ok());
    }
}
