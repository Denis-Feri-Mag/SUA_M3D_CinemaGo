use std::env;

// Settings read from env variables (or .env when running locally)
pub struct Config {
    pub port: String,
    pub database_url: String,
    pub rabbitmq_url: String,
    // Empty = no grafana_reader user
    pub grafana_db_password: Option<String>,
}

impl Config {
    pub fn from_env() -> Config {
        dotenvy::dotenv().ok();

        Config {
            port: env::var("PORT").unwrap_or("8080".to_string()),
            database_url: env::var("DB_URL").expect("DB_URL is not set"),
            rabbitmq_url: env::var("RABBITMQ_URL").expect("RABBITMQ_URL is not set"),
            grafana_db_password: env::var("GRAFANA_DB_PASSWORD")
                .ok()
                .filter(|value| !value.trim().is_empty()),
        }
    }
}
