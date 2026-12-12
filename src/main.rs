//! `runway-site`: the site's backend. It sets up the JSON logs, then runs the
//! service.

use std::process::ExitCode;

use anyhow::{Context, Result};
use runway_site::Settings;
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    let settings = match Settings::from_env() {
        Ok(settings) => settings,
        Err(err) => {
            eprintln!("runway-site: {err:#}");
            return ExitCode::FAILURE;
        }
    };
    if let Err(err) = init_logging(&settings.log) {
        eprintln!("runway-site: {err:#}");
        return ExitCode::FAILURE;
    }

    match runway_site::run(settings).await {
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
