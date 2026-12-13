//! Deleting what the site no longer needs: unverified Users after their
//! lifetime, expired sessions and links, and sent mail past its retention.
//!
//! [Run one pass][sweep] in a transaction, so a failure deletes nothing, and
//! [spawn] it on the configured interval.

use std::sync::Arc;
use std::time::Duration;

use anyhow::{Context, Result};
use sqlx::PgPool;
use tokio::task::JoinHandle;

use crate::settings::Settings;

/// What one pass deleted, for its log line.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Deleted {
    /// Users not Verified within their lifetime, with everything that cascades.
    pub users: u64,
    /// Sessions past `expires_at`.
    pub sessions: u64,
    /// Verification, password reset and email change links past `expires_at`.
    pub links: u64,
    /// Sent mail older than its retention.
    pub mail: u64,
}

/// How long a pass keeps what it can still use.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Retention {
    /// How long a User may stay unverified after sign-up.
    pub unverified_user: Duration,
    /// How long sent mail is kept.
    pub sent_mail: Duration,
}

impl Retention {
    /// The retentions `settings` names. It refuses a value below one second,
    /// so neither is negative.
    #[must_use]
    pub fn from_settings(settings: &Settings) -> Self {
        let seconds = |seconds: i64| Duration::from_secs(seconds.unsigned_abs());
        Self {
            unverified_user: seconds(settings.unverified_user_lifetime_seconds),
            sent_mail: seconds(settings.sent_mail_retention_seconds),
        }
    }
}

/// Deletes one pass of stale rows in one transaction.
///
/// A User is deleted when their sign-up is older than
/// `retention.unverified_user` and they are not Verified, and a sent mail when
/// its `sent_at` is older than `retention.sent_mail`. Pending mail is kept.
///
/// # Errors
/// Returns an error when the database fails; nothing is deleted then.
pub async fn sweep(pool: &PgPool, retention: Retention) -> Result<Deleted> {
    let mut tx = pool.begin().await.context("opening a housekeeping pass")?;

    let users = sqlx::query(
        "DELETE FROM site_user u
          WHERE u.signed_up_at < now() - $1 * interval '1 second'
            AND NOT EXISTS (
              SELECT 1 FROM site_user_verified v WHERE v.user_id = u.id
            )",
    )
    .bind(retention.unverified_user.as_secs_f64())
    .execute(&mut *tx)
    .await
    .context("deleting unverified Users")?
    .rows_affected();

    let sessions = sqlx::query("DELETE FROM site_session WHERE expires_at <= now()")
        .execute(&mut *tx)
        .await
        .context("deleting expired sessions")?
        .rows_affected();

    let mut links = 0;
    for table in [
        "email_verification_link",
        "password_reset_link",
        "email_change_link",
    ] {
        links += sqlx::query(sqlx::AssertSqlSafe(format!(
            "DELETE FROM {table} WHERE expires_at <= now()"
        )))
        .execute(&mut *tx)
        .await
        .with_context(|| format!("deleting expired {table} rows"))?
        .rows_affected();
    }

    let mail = sqlx::query(
        "DELETE FROM mail m
          WHERE EXISTS (
              SELECT 1 FROM mail_sent s
               WHERE s.mail_id = m.id
                 AND s.sent_at < now() - $1 * interval '1 second'
            )",
    )
    .bind(retention.sent_mail.as_secs_f64())
    .execute(&mut *tx)
    .await
    .context("deleting old sent mail")?
    .rows_affected();

    tx.commit()
        .await
        .context("committing a housekeeping pass")?;

    let deleted = Deleted {
        users,
        sessions,
        links,
        mail,
    };
    tracing::info!(
        users = deleted.users,
        sessions = deleted.sessions,
        links = deleted.links,
        mail = deleted.mail,
        "housekeeping deleted stale rows"
    );
    Ok(deleted)
}

/// Runs a pass now, then one every `housekeeping_interval` until stopped.
#[must_use]
pub fn spawn(pool: PgPool, settings: Arc<Settings>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let interval = Duration::from_secs(settings.housekeeping_interval_seconds);
        let retention = Retention::from_settings(&settings);
        loop {
            if let Err(err) = sweep(&pool, retention).await {
                tracing::warn!(error = %err, "a housekeeping pass failed");
            }
            tokio::time::sleep(interval).await;
        }
    })
}
