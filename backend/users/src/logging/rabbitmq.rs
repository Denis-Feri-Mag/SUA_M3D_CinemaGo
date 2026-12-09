use std::time::{Duration, Instant};

use lapin::options::{
    BasicPublishOptions, ExchangeDeclareOptions, QueueBindOptions, QueueDeclareOptions,
};
use lapin::types::FieldTable;
use lapin::{BasicProperties, Channel, Connection, ConnectionProperties, ExchangeKind};
use tokio::sync::mpsc::{self, UnboundedSender};
use tokio::time::timeout;

use crate::logging::logger;

// Same names in every service, see docs/CONVENTIONS.md
pub const EXCHANGE: &str = "cinemago-logs";
pub const QUEUE: &str = "cinemago-logs-queue";
pub const ROUTING_KEY: &str = "log";

// Wait this long before trying to connect again after a failure
const RECONNECT_DELAY: Duration = Duration::from_secs(5);
// Without a limit a connect to a stopped container can hang for minutes
const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);

// Connects and makes sure the exchange, the queue and the binding exist.
// Every service does this, so it does not matter who starts first.
pub async fn connect(rabbitmq_url: &str) -> Result<(Connection, Channel), lapin::Error> {
    let connection = timeout(
        CONNECT_TIMEOUT,
        Connection::connect(rabbitmq_url, ConnectionProperties::default()),
    )
    .await
    .map_err(|_| lapin::Error::from(std::io::Error::from(std::io::ErrorKind::TimedOut)))??;
    let channel = connection.create_channel().await?;

    channel
        .exchange_declare(
            EXCHANGE.into(),
            ExchangeKind::Direct,
            ExchangeDeclareOptions {
                durable: true,
                ..ExchangeDeclareOptions::default()
            },
            FieldTable::default(),
        )
        .await?;
    channel
        .queue_declare(
            QUEUE.into(),
            QueueDeclareOptions::durable(),
            FieldTable::default(),
        )
        .await?;
    channel
        .queue_bind(
            QUEUE.into(),
            EXCHANGE.into(),
            ROUTING_KEY.into(),
            QueueBindOptions::default(),
            FieldTable::default(),
        )
        .await?;

    Ok((connection, channel))
}

// Starts a background task that sends every log to RabbitMQ.
// Requests never wait for RabbitMQ. If it is down the log is only on stdout.
pub fn start_publisher(rabbitmq_url: String) -> UnboundedSender<String> {
    let (sender, mut receiver) = mpsc::unbounded_channel::<String>();

    tokio::spawn(async move {
        let mut open_connection: Option<(Connection, Channel)> = None;
        let mut last_try: Option<Instant> = None;

        while let Some(json) = receiver.recv().await {
            // Two tries, because an old connection can be broken without us knowing it yet
            for _ in 0..2 {
                if open_connection.is_none() {
                    let can_retry = last_try.is_none_or(|time| time.elapsed() >= RECONNECT_DELAY);
                    if !can_retry {
                        break;
                    }
                    last_try = Some(Instant::now());
                    match connect(&rabbitmq_url).await {
                        Ok(connection) => open_connection = Some(connection),
                        Err(connect_error) => {
                            logger::warn_stdout_only(&format!(
                                "could not connect to RabbitMQ: {connect_error}"
                            ));
                            break;
                        }
                    }
                }

                if let Some((_, channel)) = &open_connection {
                    match publish(channel, &json).await {
                        Ok(()) => break,
                        Err(publish_error) => {
                            logger::warn_stdout_only(&format!(
                                "could not send log to RabbitMQ: {publish_error}"
                            ));
                            open_connection = None;
                        }
                    }
                }
            }
        }
    });

    sender
}

async fn publish(channel: &Channel, json: &str) -> Result<(), lapin::Error> {
    // delivery mode 2 = the message is saved to disk
    let properties = BasicProperties::default()
        .with_content_type("application/json".into())
        .with_delivery_mode(2);
    channel
        .basic_publish(
            EXCHANGE.into(),
            ROUTING_KEY.into(),
            BasicPublishOptions::default(),
            json.as_bytes(),
            properties,
        )
        .await?;
    Ok(())
}
