//! `runway-site`: the site's backend. It connects to Postgres, applies the
//! migrations, and serves the JSON API under `/api` until SIGTERM. The binary
//! reads its settings and sets up the logs before it calls [`run`].

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use sqlx::postgres::PgPoolOptions;
use tokio::net::TcpListener;

mod accounts;
mod app;
mod boards;
mod catalogue;
mod csrf;
mod error;
pub mod housekeeping;
mod mail;
mod me;
mod openapi;
pub mod passwords;
mod sessions;
mod settings;
mod shutdown;
mod state;
mod throttle;
mod ui;
mod users;

pub use app::router;
pub use catalogue::CatalogueClient;
pub use settings::{Settings, SmtpTls};
pub use state::AppState;
pub use users::{Cli, Command, run_command};

/// How long the backend waits for Postgres before it exits.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);

/// Runs the service until SIGTERM.
///
/// # Errors
/// Returns an error, with the setting named where one applies, when Postgres
/// cannot be reached, the migrations fail, a setting cannot be turned into the
/// mail relay or hash cost it names, or the listener cannot be bound.
pub async fn run(settings: Settings) -> Result<()> {
    let mut shutdown = shutdown::install().context("installing the signal handler")?;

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

    let state = Arc::new(AppState::start(pool, settings).context("setting up the backend")?);
    let listener = TcpListener::bind(state.settings.listen)
        .await
        .with_context(|| format!("binding RUNWAY_SITE_LISTEN {}", state.settings.listen))?;
    let address = listener
        .local_addr()
        .context("reading the address RUNWAY_SITE_LISTEN bound")?;
    tracing::info!(
        step = "ready",
        listen = %address,
        public_url = state.settings.public_url,
        "runway-site is serving"
    );

    axum::serve(
        listener,
        router(state).into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async move { shutdown.wait().await })
    .await
    .context("serving the API")?;

    tracing::info!(step = "stopped", "runway-site stopped");
    Ok(())
}
