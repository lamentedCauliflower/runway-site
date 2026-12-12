//! The settings `runway-site` reads. A setting it cannot parse exits non-zero
//! and names it.

use std::net::SocketAddr;

use anyhow::{Context, Result, bail};
use axum::http::Uri;
use tracing_subscriber::EnvFilter;

/// Everything `runway-site` needs from its environment.
pub struct Settings {
    /// `RUNWAY_SITE_LISTEN`, where the API is served. Loopback by default.
    pub listen: SocketAddr,
    /// `RUNWAY_SITE_PUBLIC_URL`, the site's public base URL.
    pub public_url: String,
    /// `RUNWAY_SITE_DATABASE_URL`, the Postgres database to use.
    pub database_url: String,
    /// `RUNWAY_SITE_LOG`, the log filter.
    pub log: String,
}

impl Settings {
    pub fn from_env() -> Result<Self> {
        let log = or_default("RUNWAY_SITE_LOG", "info");
        EnvFilter::try_new(&log)
            .with_context(|| format!("RUNWAY_SITE_LOG is not a log filter: {log}"))?;
        Ok(Self {
            listen: address("RUNWAY_SITE_LISTEN", "127.0.0.1:8080")?,
            public_url: url("RUNWAY_SITE_PUBLIC_URL", "http://127.0.0.1:8080")?,
            database_url: required("RUNWAY_SITE_DATABASE_URL")?,
            log,
        })
    }
}

fn required(name: &str) -> Result<String> {
    std::env::var(name).with_context(|| format!("missing required setting {name}"))
}

fn or_default(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_string())
}

fn address(name: &str, default: &str) -> Result<SocketAddr> {
    let value = or_default(name, default);
    value
        .parse()
        .with_context(|| format!("{name} is not an address: {value}"))
}

fn url(name: &str, default: &str) -> Result<String> {
    let value = or_default(name, default);
    let uri: Uri = value
        .parse()
        .with_context(|| format!("{name} is not a URL: {value}"))?;
    if !matches!(uri.scheme_str(), Some("http" | "https")) || uri.authority().is_none() {
        bail!("{name} is not an HTTP URL: {value}");
    }
    Ok(value)
}
