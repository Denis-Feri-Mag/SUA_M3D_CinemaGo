// Logging for this service: every log line goes to stdout and to RabbitMQ.
// The format is the same in every CinemaGo service, see "Logging" in docs/CONVENTIONS.md.

pub mod logger;
pub mod middleware;
pub mod rabbitmq;
