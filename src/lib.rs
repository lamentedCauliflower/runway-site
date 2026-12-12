//! `runway-site`: the site's backend. It reads its settings, applies the
//! migrations, and serves the JSON API under `/api` until SIGTERM.

use std::process::ExitCode;
use std::time::Duration;

use anyhow::{Context, Result};
use sqlx::postgres::PgPoolOptions;
use tokio::net::TcpListener;
use tracing_subscriber::EnvFilter;

mod app;
mod error;
mod openapi;
mod settings;
mod shutdown;

use settings::Settings;

/// How long the backend waits for Postgres before it exits.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// Runs the service: a setting it cannot parse exits non-zero and names it.
pub async fn run() -> ExitCode {
    let settings = match Settings::from_env() {
        Ok(settings) => settings,
        Err(err) => {
            eprintln!("runway-site: {err:#}");
            return ExitCode::FAILURE;
        }
    };
    match init_logging(&settings.log) {
        Ok(()) => {}
        Err(err) => {
            eprintln!("runway-site: {err:#}");
            return ExitCode::FAILURE;
        }
    }

    match serve(settings).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            tracing::error!(error = format!("{err:#}"), "runway-site failed");
            ExitCode::FAILURE
        }
    }
}

/// JSON logs, filtered by `RUNWAY_SITE_LOG`.
fn init_logging(level: &str) -> Result<()> {
    let filter = EnvFilter::try_new(level)
        .with_context(|| format!("RUNWAY_SITE_LOG is not a log filter: {level}"))?;
    tracing_subscriber::fmt()
        .json()
        .with_env_filter(filter)
        .init();
    Ok(())
}

async fn serve(settings: Settings) -> Result<()> {
    let mut shutdown = shutdown::install().context("installing the signal handlers")?;

    tracing::info!(step = "connect", "connecting to Postgres");
    let pool = tokio::time::timeout(
        CONNECT_TIMEOUT,
        PgPoolOptions::new()
            .max_connections(5)
            .connect(&settings.database_url),
    )
    .await
    .context("connecting to RUNWAY_SITE_DATABASE_URL took too long")?
    .context("connecting to RUNWAY_SITE_DATABASE_URL")?;

    tracing::info!(step = "migrate", "applying the embedded migrations");
    sqlx::migrate!()
        .run(&pool)
        .await
        .context("applying the migrations")?;

    let listener = TcpListener::bind(settings.listen)
        .await
        .with_context(|| format!("binding RUNWAY_SITE_LISTEN {}", settings.listen))?;
    let address = listener
        .local_addr()
        .context("reading the address RUNWAY_SITE_LISTEN bound")?;
    tracing::info!(
        step = "ready",
        listen = %address,
        public_url = settings.public_url,
        "runway-site is serving"
    );

    axum::serve(listener, app::router())
        .with_graceful_shutdown(async move { shutdown.wait().await })
        .await
        .context("serving the API")?;

    tracing::info!(step = "stopped", "runway-site stopped");
    Ok(())
}
