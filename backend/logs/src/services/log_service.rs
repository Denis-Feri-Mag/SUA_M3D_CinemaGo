// Business rules of the logs service: pull logs from RabbitMQ, search them by date, delete them.

use chrono::{DateTime, Duration, NaiveDate, NaiveDateTime, Utc};
use lapin::options::{BasicAckOptions, BasicGetOptions};
use lapin::Channel;
use serde_json::Value;

use crate::auth::current_user::CurrentUser;
use crate::db::log_repository;
use crate::errors::ApiError;
use crate::logging::logger;
use crate::logging::rabbitmq::{self, QUEUE};
use crate::models::log::NewLog;
use crate::models::responses::LogResponse;
use crate::state::AppState;

// Takes every message from the queue and saves it.
// A message is acked only after it is saved, so if the insert fails it stays in the queue.
pub async fn pull_logs(state: &AppState, current_user: &CurrentUser) -> Result<u64, ApiError> {
    check_admin(current_user)?;

    let (connection, channel) = rabbitmq::connect(&state.rabbitmq_url).await?;
    let result = save_all_messages(state, &channel).await;
    // Close also after an error, RabbitMQ then puts the not acked message back in the queue
    connection.close(200, "done".into()).await.ok();

    let saved_count = result?;
    logger::info(&format!(
        "admin {} saved {saved_count} logs from RabbitMQ",
        current_user.id
    ));
    Ok(saved_count)
}

// basic_get takes one message, None means the queue is empty
async fn save_all_messages(state: &AppState, channel: &Channel) -> Result<u64, ApiError> {
    let mut saved_count = 0;
    while let Some(message) = channel
        .basic_get(QUEUE.into(), BasicGetOptions::default())
        .await?
    {
        let log = parse_message(&message.delivery.data);
        log_repository::insert_log(&state.pool, &log).await?;
        message.delivery.ack(BasicAckOptions::default()).await?;
        saved_count += 1;
    }
    Ok(saved_count)
}

pub async fn get_logs(
    state: &AppState,
    current_user: &CurrentUser,
    date_from: &str,
    date_to: &str,
) -> Result<Vec<LogResponse>, ApiError> {
    check_admin(current_user)?;
    let (from, to) = parse_date_range(date_from, date_to)?;
    let rows = log_repository::get_logs_between(&state.pool, from, to).await?;
    Ok(rows.into_iter().map(LogResponse::from_row).collect())
}

pub async fn delete_logs(state: &AppState, current_user: &CurrentUser) -> Result<u64, ApiError> {
    check_admin(current_user)?;
    let deleted_count = log_repository::delete_all_logs(&state.pool).await?;
    logger::info(&format!(
        "admin {} deleted {deleted_count} saved logs",
        current_user.id
    ));
    Ok(deleted_count)
}

fn check_admin(current_user: &CurrentUser) -> Result<(), ApiError> {
    if current_user.is_admin() {
        Ok(())
    } else {
        Err(ApiError::forbidden())
    }
}

// Normally the message is our JSON. A plain text line is saved too,
// we take what we can from it and nothing is thrown away.
pub fn parse_message(data: &[u8]) -> NewLog {
    let text = String::from_utf8_lossy(data).to_string();

    if let Ok(Value::Object(fields)) = serde_json::from_str::<Value>(&text) {
        let read_field = |name: &str| fields.get(name).and_then(|value| value.as_str());
        return NewLog {
            timestamp: read_field("timestamp")
                .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
                .map(|value| value.with_timezone(&Utc))
                .unwrap_or_else(Utc::now),
            level: read_field("level").unwrap_or("INFO").to_uppercase(),
            url: read_field("url").unwrap_or("-").to_string(),
            correlation_id: read_field("correlationId").unwrap_or("-").to_string(),
            service: read_field("service").unwrap_or("unknown").to_string(),
            message: read_field("message").unwrap_or(&text).to_string(),
        };
    }

    if let Some(log) = parse_log_line(&text) {
        return log;
    }

    NewLog {
        timestamp: Utc::now(),
        level: "INFO".to_string(),
        url: "-".to_string(),
        correlation_id: "-".to_string(),
        service: "unknown".to_string(),
        message: text,
    }
}

// A line in the stdout format:
// 2026-12-09 10:30:00,123 INFO http://localhost:8080/api/users/me Correlation: 123 [users-service] - message
fn parse_log_line(text: &str) -> Option<NewLog> {
    let (start, message) = text.split_once(" - ")?;
    let parts: Vec<&str> = start.split_whitespace().collect();
    if parts.len() != 7 || parts[4] != "Correlation:" {
        return None;
    }
    let date_and_time = format!("{} {}", parts[0], parts[1]);
    let timestamp = NaiveDateTime::parse_from_str(&date_and_time, "%Y-%m-%d %H:%M:%S,%3f").ok()?;

    Some(NewLog {
        timestamp: timestamp.and_utc(),
        level: parts[2].to_uppercase(),
        url: parts[3].to_string(),
        correlation_id: parts[5].to_string(),
        service: parts[6].trim_matches(|c| c == '[' || c == ']').to_string(),
        message: message.to_string(),
    })
}

// Dates like 2026-12-09 (UTC) or full times like 2026-12-09T10:30:00Z.
// A date as dateTo means the whole day. Returns (from, to), to is not included.
pub fn parse_date_range(
    date_from: &str,
    date_to: &str,
) -> Result<(DateTime<Utc>, DateTime<Utc>), ApiError> {
    let from = if let Ok(date) = NaiveDate::parse_from_str(date_from, "%Y-%m-%d") {
        date.and_hms_opt(0, 0, 0).unwrap().and_utc()
    } else if let Ok(time) = DateTime::parse_from_rfc3339(date_from) {
        time.with_timezone(&Utc)
    } else {
        return Err(ApiError::bad_request(
            "dateFrom must be a date like 2026-12-09 or a time like 2026-12-09T10:30:00Z",
        ));
    };

    let to = if let Ok(date) = NaiveDate::parse_from_str(date_to, "%Y-%m-%d") {
        // Start of the next day
        date.and_hms_opt(0, 0, 0).unwrap().and_utc() + Duration::days(1)
    } else if let Ok(time) = DateTime::parse_from_rfc3339(date_to) {
        // The exact time is included too
        time.with_timezone(&Utc) + Duration::microseconds(1)
    } else {
        return Err(ApiError::bad_request(
            "dateTo must be a date like 2026-12-09 or a time like 2026-12-09T10:30:00Z",
        ));
    };

    if from >= to {
        return Err(ApiError::bad_request("dateFrom must be before dateTo"));
    }
    Ok((from, to))
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn reads_json_message() {
        let json = r#"{"timestamp":"2026-12-09T10:30:00.123Z","level":"warn","url":"http://localhost:8080/api/users/me","correlationId":"abc","service":"users-service","message":"hello"}"#;
        let log = parse_message(json.as_bytes());
        assert_eq!(log.level, "WARN");
        assert_eq!(log.correlation_id, "abc");
        assert_eq!(log.service, "users-service");
        assert_eq!(log.message, "hello");
        assert_eq!(
            log.timestamp,
            Utc.with_ymd_and_hms(2026, 12, 9, 10, 30, 0).unwrap() + Duration::milliseconds(123)
        );
    }

    #[test]
    fn json_with_missing_fields_gets_defaults() {
        let log = parse_message(br#"{"message":"only a message"}"#);
        assert_eq!(log.level, "INFO");
        assert_eq!(log.url, "-");
        assert_eq!(log.service, "unknown");
        assert_eq!(log.message, "only a message");
    }

    #[test]
    fn reads_log_line() {
        let line = "2026-12-09 10:30:00,123 ERROR http://localhost:8080/api/movies Correlation: 123 [movies-service] - database error - timeout";
        let log = parse_message(line.as_bytes());
        assert_eq!(log.level, "ERROR");
        assert_eq!(log.url, "http://localhost:8080/api/movies");
        assert_eq!(log.correlation_id, "123");
        assert_eq!(log.service, "movies-service");
        assert_eq!(log.message, "database error - timeout");
    }

    #[test]
    fn plain_text_is_kept() {
        let log = parse_message(b"Hello from the professor example");
        assert_eq!(log.message, "Hello from the professor example");
        assert_eq!(log.service, "unknown");
    }

    #[test]
    fn date_to_includes_the_whole_day() {
        let (from, to) = parse_date_range("2026-12-09", "2026-12-09").unwrap();
        assert_eq!(from, Utc.with_ymd_and_hms(2026, 12, 9, 0, 0, 0).unwrap());
        assert_eq!(to, Utc.with_ymd_and_hms(2026, 12, 10, 0, 0, 0).unwrap());
    }

    #[test]
    fn accepts_full_times() {
        let (from, to) =
            parse_date_range("2026-12-09T10:00:00Z", "2026-12-09T11:00:00+01:00").unwrap();
        assert_eq!(from, Utc.with_ymd_and_hms(2026, 12, 9, 10, 0, 0).unwrap());
        assert!(to > Utc.with_ymd_and_hms(2026, 12, 9, 10, 0, 0).unwrap());
    }

    #[test]
    fn rejects_bad_dates() {
        assert!(parse_date_range("yesterday", "2026-12-09").is_err());
        assert!(parse_date_range("2026-12-09", "2026-13-01").is_err());
        assert!(parse_date_range("2026-12-10", "2026-12-09").is_err());
    }
}
