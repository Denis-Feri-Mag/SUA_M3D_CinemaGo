use std::env;

// Settings read from env variables (or .env when running locally)
pub struct Config {
    pub port: String,
    pub database_url: String,
    pub screenings_url: String,
    pub notifications_url: String,
    pub rabbitmq_url: Option<String>,
}

impl Config {
    pub fn from_env() -> Config {
        dotenvy::dotenv().ok();

        Config {
            port: env::var("PORT").unwrap_or("8080".to_string()),
            database_url: env::var("DB_URL").expect("DB_URL is not set"),
            screenings_url: env::var("SCREENINGS_URL")
                .unwrap_or("http://screenings:8080".to_string()),
            notifications_url: env::var("NOTIFICATIONS_URL")
                .unwrap_or("http://notifications:8080".to_string()),
            // Empty = logs only go to stdout
            rabbitmq_url: env::var("RABBITMQ_URL")
                .ok()
                .filter(|value| !value.trim().is_empty()),
        }
    }
}
