//! The settings `runway-site` reads. A setting it cannot parse exits non-zero
//! and names it.

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;

use anyhow::{Context, Result, bail};
use axum::http::Uri;

/// How the backend reaches the SMTP relay.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SmtpTls {
    /// Plain SMTP, for a relay on loopback or a test sink.
    None,
    /// SMTP that upgrades with STARTTLS.
    StartTls,
    /// SMTP wrapped in TLS from the first byte.
    Implicit,
}

impl SmtpTls {
    fn parse(value: &str) -> Result<Self> {
        match value {
            "none" => Ok(Self::None),
            "starttls" => Ok(Self::StartTls),
            "implicit" => Ok(Self::Implicit),
            other => bail!("not a TLS mode (none, starttls or implicit): {other}"),
        }
    }
}

/// Everything `runway-site` needs from its environment.
#[derive(Clone)]
pub struct Settings {
    /// `RUNWAY_SITE_LISTEN`, where the API is served. Loopback by default.
    pub listen: SocketAddr,
    /// `RUNWAY_SITE_PUBLIC_URL`, the site's public base URL.
    pub public_url: String,
    /// `RUNWAY_SITE_DATABASE_URL`, the Postgres database to use.
    pub database_url: String,
    /// `RUNWAY_SITE_LOG`, the log filter, which `main` parses before it serves.
    pub log: String,
    /// `RUNWAY_SITE_SMTP_HOST`, the relay to send mail through.
    pub smtp_host: String,
    /// `RUNWAY_SITE_SMTP_PORT`.
    pub smtp_port: u16,
    /// `RUNWAY_SITE_SMTP_TLS`.
    pub smtp_tls: SmtpTls,
    /// `RUNWAY_SITE_SMTP_USER`, when the relay needs one.
    pub smtp_user: Option<String>,
    /// `RUNWAY_SITE_SMTP_PASSWORD_FILE`, a file holding the relay's password.
    pub smtp_password_file: Option<PathBuf>,
    /// `RUNWAY_SITE_SMTP_FROM`, the From address of every mail.
    pub smtp_from: String,
    /// `RUNWAY_SITE_ARGON2_MEMORY_KIB`, Argon2id's memory cost.
    pub argon2_memory_kib: u32,
    /// `RUNWAY_SITE_ARGON2_ITERATIONS`, Argon2id's time cost.
    pub argon2_iterations: u32,
    /// `RUNWAY_SITE_ARGON2_PARALLELISM`, Argon2id's parallelism.
    pub argon2_parallelism: u32,
    /// `RUNWAY_SITE_ARGON2_CONCURRENCY`, how many hashes may run at once, so
    /// memory stays bounded.
    pub argon2_concurrency: usize,
    /// `RUNWAY_SITE_SESSION_LIFETIME_SECONDS`, how long a sign-in lasts, at
    /// most the 30 days the schema allows.
    pub session_lifetime_seconds: u64,
    /// `RUNWAY_SITE_HOUSEKEEPING_INTERVAL_SECONDS`, how often stale rows are
    /// deleted.
    pub housekeeping_interval_seconds: u64,
    /// `RUNWAY_SITE_UNVERIFIED_USER_LIFETIME_SECONDS`, how long a User may stay
    /// unverified after sign-up.
    pub unverified_user_lifetime_seconds: i64,
    /// `RUNWAY_SITE_SENT_MAIL_RETENTION_SECONDS`, how long sent mail is kept.
    pub sent_mail_retention_seconds: i64,
    /// `RUNWAY_SITE_CATALOGUE_URL`, the Catalogue API's base URL.
    pub catalogue_url: String,
    /// `RUNWAY_SITE_RENDITION_ORIGIN`, the origin the Content-Security-Policy
    /// allows for Renditions. `None` follows the Catalogue URL's origin.
    pub rendition_origin: Option<String>,
    /// `RUNWAY_SITE_CATALOGUE_KEY_FILE`, a file holding the Declared Client's
    /// key. Without one, calls carry no `Authorization` header.
    pub catalogue_key_file: Option<PathBuf>,
    /// `RUNWAY_SITE_CATALOGUE_TIMEOUT_MS`, how long one Catalogue API call may
    /// take.
    pub catalogue_timeout_ms: u64,
    /// `RUNWAY_SITE_TRUSTED_PROXIES`, the comma-separated addresses whose
    /// `X-Forwarded-For` names the client. Loopback by default.
    pub trusted_proxies: Vec<IpAddr>,
    /// `RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS`, how many requests one client IP
    /// may make to each account endpoint in the window.
    pub rate_limit_ip_requests: u32,
    /// `RUNWAY_SITE_RATE_LIMIT_IP_SECONDS`, the window those requests count
    /// in.
    pub rate_limit_ip_seconds: u64,
    /// `RUNWAY_SITE_RATE_LIMIT_ADDRESS_REQUESTS`, how many requests one email
    /// address may make to each account endpoint in the window.
    pub rate_limit_address_requests: u32,
    /// `RUNWAY_SITE_RATE_LIMIT_ADDRESS_SECONDS`, the window those requests
    /// count in.
    pub rate_limit_address_seconds: u64,
    /// `RUNWAY_SITE_SIGN_IN_FREE_FAILURES`, how many failed sign-ins on one
    /// account wait for nothing.
    pub sign_in_free_failures: u32,
    /// `RUNWAY_SITE_SIGN_IN_DELAY_MS`, the first wait after the free failures;
    /// it doubles with every further failure.
    pub sign_in_delay_ms: u64,
    /// `RUNWAY_SITE_SIGN_IN_MAX_DELAY_SECONDS`, the cap the doubling reaches.
    pub sign_in_max_delay_seconds: u64,
}

impl Settings {
    /// The origin the UI's Content-Security-Policy allows for Renditions.
    #[must_use]
    pub fn image_origin(&self) -> String {
        self.rendition_origin
            .clone()
            .unwrap_or_else(|| catalogue_origin(&self.catalogue_url))
    }

    /// Reads every setting from the environment.
    ///
    /// # Errors
    /// Returns an error naming the setting when one is missing or cannot be
    /// parsed. `RUNWAY_SITE_LOG` is parsed by `main`, which exits non-zero and
    /// names it too.
    pub fn from_env() -> Result<Self> {
        let catalogue_url = url("RUNWAY_SITE_CATALOGUE_URL", "http://127.0.0.1:8081")?;
        let rendition_origin = match optional("RUNWAY_SITE_RENDITION_ORIGIN") {
            Some(value) => Some(rendition_origin(Some(&value), &catalogue_url)?),
            None => None,
        };
        Ok(Self {
            listen: address("RUNWAY_SITE_LISTEN", "127.0.0.1:8080")?,
            public_url: url("RUNWAY_SITE_PUBLIC_URL", "http://127.0.0.1:8080")?,
            database_url: database_url()?,
            log: or_default("RUNWAY_SITE_LOG", "info"),
            smtp_host: or_default("RUNWAY_SITE_SMTP_HOST", "127.0.0.1"),
            smtp_port: number("RUNWAY_SITE_SMTP_PORT", 25)?,
            smtp_tls: SmtpTls::parse(&or_default("RUNWAY_SITE_SMTP_TLS", "none"))
                .context("RUNWAY_SITE_SMTP_TLS is not a TLS mode")?,
            smtp_user: optional("RUNWAY_SITE_SMTP_USER"),
            smtp_password_file: optional("RUNWAY_SITE_SMTP_PASSWORD_FILE").map(PathBuf::from),
            smtp_from: or_default("RUNWAY_SITE_SMTP_FROM", "runway-site <no-reply@localhost>"),
            argon2_memory_kib: number("RUNWAY_SITE_ARGON2_MEMORY_KIB", 65_536)?,
            argon2_iterations: number("RUNWAY_SITE_ARGON2_ITERATIONS", 3)?,
            argon2_parallelism: number("RUNWAY_SITE_ARGON2_PARALLELISM", 4)?,
            argon2_concurrency: number("RUNWAY_SITE_ARGON2_CONCURRENCY", 4)?,
            session_lifetime_seconds: session_lifetime()?,
            housekeeping_interval_seconds: interval()?,
            unverified_user_lifetime_seconds: positive(
                "RUNWAY_SITE_UNVERIFIED_USER_LIFETIME_SECONDS",
                7 * 24 * 60 * 60,
            )?,
            sent_mail_retention_seconds: positive(
                "RUNWAY_SITE_SENT_MAIL_RETENTION_SECONDS",
                7 * 24 * 60 * 60,
            )?,
            catalogue_url,
            rendition_origin,
            catalogue_key_file: optional("RUNWAY_SITE_CATALOGUE_KEY_FILE").map(PathBuf::from),
            catalogue_timeout_ms: number("RUNWAY_SITE_CATALOGUE_TIMEOUT_MS", 5_000)?,
            trusted_proxies: trusted_proxies()?,
            rate_limit_ip_requests: count("RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS", 20)?,
            rate_limit_ip_seconds: positive_u64("RUNWAY_SITE_RATE_LIMIT_IP_SECONDS", 60)?,
            rate_limit_address_requests: count("RUNWAY_SITE_RATE_LIMIT_ADDRESS_REQUESTS", 5)?,
            rate_limit_address_seconds: positive_u64(
                "RUNWAY_SITE_RATE_LIMIT_ADDRESS_SECONDS",
                15 * 60,
            )?,
            sign_in_free_failures: count("RUNWAY_SITE_SIGN_IN_FREE_FAILURES", 5)?,
            sign_in_delay_ms: positive_u64("RUNWAY_SITE_SIGN_IN_DELAY_MS", 1_000)?,
            sign_in_max_delay_seconds: positive_u64(
                "RUNWAY_SITE_SIGN_IN_MAX_DELAY_SECONDS",
                15 * 60,
            )?,
        })
    }
}

// A manual `Debug`, because a derived one would print the database URL, which
// may carry a password, and the SMTP password file.
impl std::fmt::Debug for Settings {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Settings")
            .field("listen", &self.listen)
            .field("public_url", &self.public_url)
            .field("database_url", &"<redacted>")
            .field("log", &self.log)
            .field("smtp_host", &self.smtp_host)
            .field("smtp_port", &self.smtp_port)
            .field("smtp_tls", &self.smtp_tls)
            .field("smtp_user", &self.smtp_user)
            .field("smtp_password_file", &self.smtp_password_file)
            .field("smtp_from", &self.smtp_from)
            .field("argon2_memory_kib", &self.argon2_memory_kib)
            .field("argon2_iterations", &self.argon2_iterations)
            .field("argon2_parallelism", &self.argon2_parallelism)
            .field("argon2_concurrency", &self.argon2_concurrency)
            .field("session_lifetime_seconds", &self.session_lifetime_seconds)
            .field(
                "housekeeping_interval_seconds",
                &self.housekeeping_interval_seconds,
            )
            .field(
                "unverified_user_lifetime_seconds",
                &self.unverified_user_lifetime_seconds,
            )
            .field(
                "sent_mail_retention_seconds",
                &self.sent_mail_retention_seconds,
            )
            .field("catalogue_url", &self.catalogue_url)
            .field("rendition_origin", &self.rendition_origin)
            .field("catalogue_key_file", &self.catalogue_key_file)
            .field("catalogue_timeout_ms", &self.catalogue_timeout_ms)
            .field("trusted_proxies", &self.trusted_proxies)
            .field("rate_limit_ip_requests", &self.rate_limit_ip_requests)
            .field("rate_limit_ip_seconds", &self.rate_limit_ip_seconds)
            .field(
                "rate_limit_address_requests",
                &self.rate_limit_address_requests,
            )
            .field(
                "rate_limit_address_seconds",
                &self.rate_limit_address_seconds,
            )
            .field("sign_in_free_failures", &self.sign_in_free_failures)
            .field("sign_in_delay_ms", &self.sign_in_delay_ms)
            .field("sign_in_max_delay_seconds", &self.sign_in_max_delay_seconds)
            .finish()
    }
}

// The schema caps a session at 30 days, so a longer setting is refused here
// rather than failing every sign-in on the database's check.
fn session_lifetime() -> Result<u64> {
    const MAX: u64 = 30 * 24 * 60 * 60;
    let name = "RUNWAY_SITE_SESSION_LIFETIME_SECONDS";
    let seconds = number(name, MAX)?;
    if !(1..=MAX).contains(&seconds) {
        bail!("{name} must be between 1 and {MAX} seconds, 30 days");
    }
    Ok(seconds)
}

// A pass interval of zero would spin the task, so it is at least one second.
fn interval() -> Result<u64> {
    let name = "RUNWAY_SITE_HOUSEKEEPING_INTERVAL_SECONDS";
    let seconds: u64 = number(name, 60 * 60)?;
    if seconds == 0 {
        bail!("{name} must be at least 1 second");
    }
    Ok(seconds)
}

fn positive(name: &str, default: i64) -> Result<i64> {
    let value = number(name, default)?;
    if value < 1 {
        bail!("{name} must be at least 1 second");
    }
    Ok(value)
}

fn count(name: &str, default: u32) -> Result<u32> {
    let value = number(name, default)?;
    if value == 0 {
        bail!("{name} must be at least 1");
    }
    Ok(value)
}

fn positive_u64(name: &str, default: u64) -> Result<u64> {
    let value = number(name, default)?;
    if value == 0 {
        bail!("{name} must be at least 1");
    }
    Ok(value)
}

// The header names one address per proxy hop, so only an address the operator
// names is believed.
fn trusted_proxies() -> Result<Vec<IpAddr>> {
    const NAME: &str = "RUNWAY_SITE_TRUSTED_PROXIES";
    let value = std::env::var(NAME).unwrap_or_else(|_| "127.0.0.1,::1".to_string());
    value
        .split(',')
        .map(str::trim)
        .filter(|address| !address.is_empty())
        .map(|address| {
            address
                .parse()
                .with_context(|| format!("{NAME} is not an IP address: {address}"))
        })
        .collect()
}

fn required(name: &str) -> Result<String> {
    std::env::var(name).with_context(|| format!("missing required setting {name}"))
}

/// `RUNWAY_SITE_DATABASE_URL` alone, for a command that needs no other setting.
///
/// # Errors
/// Returns an error naming the setting when it is missing.
pub(crate) fn database_url() -> Result<String> {
    required("RUNWAY_SITE_DATABASE_URL")
}

fn optional(name: &str) -> Option<String> {
    std::env::var(name).ok().filter(|value| !value.is_empty())
}

fn or_default(name: &str, default: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| default.to_string())
}

fn number<T>(name: &str, default: T) -> Result<T>
where
    T: std::str::FromStr,
    T::Err: std::fmt::Display,
{
    let Some(value) = optional(name) else {
        return Ok(default);
    };
    value
        .parse()
        .map_err(|err| anyhow::anyhow!("{name} is not a number: {value}: {err}"))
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

// The scheme and authority of a URL the backend has already checked, so the
// default Rendition origin follows the Catalogue URL even when it carries a
// path.
fn catalogue_origin(value: &str) -> String {
    match value.parse::<Uri>() {
        Ok(uri) => match (uri.scheme_str(), uri.authority()) {
            (Some(scheme), Some(authority)) => {
                let host = authority
                    .as_str()
                    .rsplit_once('@')
                    .map_or(authority.as_str(), |(_, host)| host);
                format!("{scheme}://{host}")
            }
            _ => value.to_string(),
        },
        Err(_) => value.to_string(),
    }
}

// A bare origin is scheme, host and optional port and nothing else. The CSP
// cannot allow a path, query or fragment, and a trailing slash is not bare.
fn rendition_origin(configured: Option<&str>, catalogue_url: &str) -> Result<String> {
    const NAME: &str = "RUNWAY_SITE_RENDITION_ORIGIN";
    let Some(value) = configured else {
        return Ok(catalogue_origin(catalogue_url));
    };
    let uri: Uri = value
        .parse()
        .with_context(|| format!("{NAME} is not a URL: {value}"))?;
    let (Some(scheme), Some(authority)) = (uri.scheme_str(), uri.authority()) else {
        bail!("{NAME} is not a bare origin: {value}");
    };
    if authority.as_str().contains('@') {
        bail!("{NAME} must not include userinfo");
    }
    if !matches!(scheme, "http" | "https") {
        bail!("{NAME} is not an HTTP origin: {value}");
    }
    // `http::Uri` coerces an absolute URL's empty path to `/`, so bareness is
    // decided on the raw value: the origin rebuilt from the scheme and authority
    // is all of it, with no path, query, fragment or trailing slash.
    let origin = format!("{scheme}://{authority}");
    if origin != value {
        bail!("{NAME} is not a bare origin: {value}");
    }
    Ok(origin)
}

#[cfg(test)]
mod tests {
    use super::rendition_origin;

    #[test]
    fn the_default_rendition_origin_follows_the_catalogue_urls_origin() {
        for (catalogue, origin) in [
            (
                "https://catalogue.example.com:8443/v1?x=1",
                "https://catalogue.example.com:8443",
            ),
            ("http://127.0.0.1:8081", "http://127.0.0.1:8081"),
        ] {
            match rendition_origin(None, catalogue) {
                Ok(value) => assert_eq!(value, origin, "{catalogue}"),
                Err(err) => panic!("{catalogue}: {err}"),
            }
        }
    }

    #[test]
    fn a_default_rendition_origin_from_a_catalogue_url_with_userinfo_omits_it() {
        match rendition_origin(None, "https://user:pass@catalogue.example.com:8443/v1") {
            Ok(value) => assert_eq!(value, "https://catalogue.example.com:8443"),
            Err(err) => panic!("{err}"),
        }
    }

    #[test]
    fn a_rendition_origin_with_userinfo_is_refused_without_echoing_a_password() {
        for (value, secret) in [
            ("https://user@images.example.com", None),
            ("https://user:pass@images.example.com", Some("pass")),
        ] {
            match rendition_origin(Some(value), "https://catalogue.example.com") {
                Ok(origin) => panic!("{value} was accepted as {origin}"),
                Err(err) => {
                    let message = err.to_string();
                    assert!(
                        message.contains("RUNWAY_SITE_RENDITION_ORIGIN"),
                        "{value}: {message}"
                    );
                    if let Some(secret) = secret {
                        assert!(!message.contains(secret), "{value}: {message}");
                    }
                }
            }
        }
    }

    #[test]
    fn a_rendition_origin_with_a_path_or_query_or_fragment_is_refused() {
        for value in [
            "https://images.example.com/v1",
            "https://images.example.com/",
            "https://images.example.com?x=1",
            "https://images.example.com#x",
        ] {
            match rendition_origin(Some(value), "https://catalogue.example.com") {
                Ok(origin) => panic!("{value} was accepted as {origin}"),
                Err(err) => assert!(
                    err.to_string().contains("RUNWAY_SITE_RENDITION_ORIGIN"),
                    "{value}: {err}"
                ),
            }
        }
    }

    #[test]
    fn a_bare_http_rendition_origin_is_accepted_as_written() {
        for origin in [
            "https://images.example.com",
            "https://images.example.com:8443",
            "http://127.0.0.1:9000",
        ] {
            match rendition_origin(Some(origin), "https://catalogue.example.com") {
                Ok(value) => assert_eq!(value, origin),
                Err(err) => panic!("{origin} was refused: {err}"),
            }
        }
    }

    #[test]
    fn a_rendition_origin_with_a_non_http_scheme_is_refused() {
        match rendition_origin(
            Some("ftp://images.example.com"),
            "https://catalogue.example.com",
        ) {
            Ok(origin) => panic!("the non-HTTP origin was accepted as {origin}"),
            Err(err) => assert!(
                err.to_string().contains("RUNWAY_SITE_RENDITION_ORIGIN"),
                "{err}"
            ),
        }
    }
}
