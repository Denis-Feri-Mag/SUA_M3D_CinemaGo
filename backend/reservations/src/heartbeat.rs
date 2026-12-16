// Sends heartbeats to the heartbeat services in the cloud (Naloga 5).
// Every HEARTBEAT_URL_* that is set gets a POST <url>/heartbeat on start and then every 30 seconds.
// A heartbeat service that is down only gives a warning, this service keeps running.

use std::env;
use std::time::{Duration, Instant};

use serde_json::json;
use sqlx::PgPool;

use crate::logging::logger;

const HEARTBEAT_URL_VARIABLES: [&str; 4] = [
    "HEARTBEAT_URL_DENIS",
    "HEARTBEAT_URL_MATEA",
    "HEARTBEAT_URL_MILA",
    "HEARTBEAT_URL_MARIJA",
];

const SEND_EVERY: Duration = Duration::from_secs(30);

// Starts the background task. Does nothing when no HEARTBEAT_URL_* is set.
pub fn start(service_name: &'static str, pool: PgPool) {
    let heartbeat_urls = read_heartbeat_urls();
    if heartbeat_urls.is_empty() {
        return;
    }

    tokio::spawn(async move {
        // Longer timeout, a free cloud service can be asleep and needs some time to wake up
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .build()
            .expect("could not create http client");
        logger::info(&format!(
            "sending heartbeats to {} heartbeat service(s)",
            heartbeat_urls.len()
        ));

        loop {
            send_heartbeat(&http_client, &pool, service_name, &heartbeat_urls).await;
            tokio::time::sleep(SEND_EVERY).await;
        }
    });
}

// The urls that are set, without empty ones and without a slash at the end
fn read_heartbeat_urls() -> Vec<String> {
    HEARTBEAT_URL_VARIABLES
        .iter()
        .filter_map(|variable_name| env::var(variable_name).ok())
        .map(|url| url.trim().trim_end_matches('/').to_string())
        .filter(|url| !url.is_empty())
        .collect()
}

async fn send_heartbeat(
    http_client: &reqwest::Client,
    pool: &PgPool,
    service_name: &str,
    heartbeat_urls: &[String],
) {
    // Simple self check: ask the database, the time it takes is the response time
    let started = Instant::now();
    let database_answers = sqlx::query("SELECT 1").execute(pool).await.is_ok();
    let response_time_ms = started.elapsed().as_millis() as u64;
    let status = if database_answers { "UP" } else { "DOWN" };

    let body = json!({
        "imeStoritve": service_name,
        "status": status,
        "odzivniCasMs": response_time_ms,
    });

    for heartbeat_url in heartbeat_urls {
        let url = format!("{heartbeat_url}/heartbeat");
        match http_client.post(&url).json(&body).send().await {
            Ok(response) if response.status().is_success() => {}
            Ok(response) => logger::warn(&format!(
                "heartbeat to {url} answered {}",
                response.status().as_u16()
            )),
            Err(request_error) => logger::warn(&format!(
                "could not send heartbeat to {url}: {request_error}"
            )),
        }
    }
}
