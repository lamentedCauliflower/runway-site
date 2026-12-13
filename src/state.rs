//! What every handler shares: the database pool, the settings, and the bound
//! on concurrent password hashes.

use std::sync::Arc;

use anyhow::{Context, Result};
use argon2::password_hash::{PasswordHasher, SaltString, rand_core::OsRng};
use argon2::{Algorithm, Argon2, Params, Version};
use sqlx::PgPool;
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;

use crate::catalogue::CatalogueClient;
use crate::housekeeping;
use crate::mail::Mailer;
use crate::passwords::Blocklist;
use crate::settings::Settings;
use crate::throttle::Limits;

/// The backend's state, cloned by a handle into every request.
pub struct AppState {
    /// The Postgres pool.
    pub pool: PgPool,
    /// The settings the process started with.
    pub settings: Arc<Settings>,
    /// How many Argon2id hashes may run at once, so memory stays bounded.
    pub hashing: Arc<Semaphore>,
    /// The bundled blocklist of common and breached passwords.
    pub blocklist: Blocklist,
    /// The password hash's algorithm and cost, fixed at start.
    pub argon2: Argon2<'static>,
    /// The Catalogue API's client.
    pub catalogue: CatalogueClient,
    /// The in-memory limits on the account paths.
    pub limits: Limits,
    /// A hash of a value no password will match, verified for an unknown
    /// address so that its timing matches a known one.
    pub dummy_password_hash: String,
    mailer: JoinHandle<()>,
    housekeeping: JoinHandle<()>,
}

impl AppState {
    /// Build the state and start the outbox sender.
    ///
    /// # Errors
    /// Returns an error when the SMTP settings cannot be used.
    pub fn start(pool: PgPool, settings: Settings) -> Result<Self> {
        let params = Params::new(
            settings.argon2_memory_kib,
            settings.argon2_iterations,
            settings.argon2_parallelism,
            None,
        )
        .map_err(|err| {
            anyhow::anyhow!("RUNWAY_SITE_ARGON2_* is not a valid Argon2id cost: {err}")
        })?;
        let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
        let salt = SaltString::generate(&mut OsRng);
        let dummy_password_hash = argon2
            .hash_password(b"a value no User's password matches", &salt)
            .map_err(|err| anyhow::anyhow!("hashing the dummy password: {err}"))?
            .to_string();
        let settings = Arc::new(settings);
        let mailer = Mailer::new(pool.clone(), &settings)
            .context("preparing the mail relay")?
            .spawn();
        let housekeeping = housekeeping::spawn(pool.clone(), Arc::clone(&settings));
        let catalogue =
            CatalogueClient::new(&settings).context("preparing the Catalogue API client")?;
        let limits = Limits::new(&settings);
        let hashing = Arc::new(Semaphore::new(settings.argon2_concurrency.max(1)));
        let started = std::time::Instant::now();
        let blocklist = Blocklist::load();
        tracing::info!(
            step = "blocklist",
            entries = blocklist.len(),
            elapsed_ms = started.elapsed().as_millis(),
            "loaded the password blocklist"
        );
        Ok(Self {
            pool,
            settings,
            hashing,
            blocklist,
            argon2,
            catalogue,
            limits,
            dummy_password_hash,
            mailer,
            housekeeping,
        })
    }
}

impl Drop for AppState {
    fn drop(&mut self) {
        self.mailer.abort();
        self.housekeeping.abort();
    }
}
