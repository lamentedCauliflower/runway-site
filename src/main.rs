//! `runway-site`: the site's backend. With a command it changes one User and
//! exits; otherwise it sets up the JSON logs and runs the service.

use std::process::ExitCode;

use anyhow::{Context, Result};
use clap::Parser;
use runway_site::{Cli, Command, Settings};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> ExitCode {
    let cli = Cli::parse();
    match cli.command {
        Some(command) => run_command(command).await,
        None => serve().await,
    }
}

/// Prints what one command did, or why it failed, and gives the exit code.
async fn run_command(command: Command) -> ExitCode {
    match runway_site::run_command(command).await {
        Ok(done) => {
            println!("{done}");
            ExitCode::SUCCESS
        }
        Err(err) => {
            eprintln!("runway-site: {err:#}");
            ExitCode::FAILURE
        }
    }
}

/// Runs the service until SIGTERM.
async fn serve() -> ExitCode {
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
