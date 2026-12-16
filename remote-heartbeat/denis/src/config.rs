use std::env;

// Settings read from env variables (or .env when running locally)
pub struct Config {
    pub port: String,
    pub database_url: String,
    pub timeout_seconds: i64,
}

impl Config {
    pub fn from_env() -> Config {
        dotenvy::dotenv().ok();

        Config {
            port: env::var("PORT").unwrap_or("8080".to_string()),
            database_url: env::var("DATABASE_URL").expect("DATABASE_URL is not set"),
            timeout_seconds: env::var("HEARTBEAT_TIMEOUT_SECONDS")
                .unwrap_or("60".to_string())
                .parse()
                .expect("HEARTBEAT_TIMEOUT_SECONDS must be a number"),
        }
    }
}
