//! Sending the outbox: a task that claims due mail, sends it through the SMTP
//! relay, and records what happened.
//!
//! A mail is claimed with `FOR UPDATE SKIP LOCKED` in one transaction and its
//! outcome recorded in that transaction, so two senders never send one mail
//! twice and a relay outage loses nothing. A failure keeps the mail waiting
//! with a growing delay. Logs name the mail's id, never its recipient or body,
//! so a link's token and an address stay out of them.

use std::path::Path;
use std::time::Duration;

use anyhow::{Context, Result};
use lettre::message::Mailbox;
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use sqlx::PgPool;
use tokio::task::JoinHandle;

use crate::settings::{Settings, SmtpTls};

/// How often the sender looks for due mail.
const POLL: Duration = Duration::from_millis(100);

/// The first delay after a failed attempt; each later one doubles it.
const RETRY_BASE: Duration = Duration::from_secs(1);

/// The longest delay between attempts.
const RETRY_CAP: Duration = Duration::from_mins(15);

/// How many mails one claim takes.
const BATCH: i64 = 10;

/// The outbox sender: one relay, one From address and the pool it reads.
pub struct Mailer {
    pool: PgPool,
    transport: AsyncSmtpTransport<Tokio1Executor>,
    from: Mailbox,
}

impl Mailer {
    /// Build the relay from the settings.
    ///
    /// # Errors
    /// Returns an error naming the setting when the From address, the password
    /// file or the TLS parameters cannot be read or parsed.
    pub fn new(pool: PgPool, settings: &Settings) -> Result<Self> {
        let from: Mailbox = settings.smtp_from.parse().with_context(|| {
            format!(
                "RUNWAY_SITE_SMTP_FROM is not an address: {}",
                settings.smtp_from
            )
        })?;

        let builder = match settings.smtp_tls {
            SmtpTls::None => {
                AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&settings.smtp_host)
            }
            SmtpTls::StartTls => AsyncSmtpTransport::<Tokio1Executor>::relay(&settings.smtp_host)
                .with_context(|| {
                format!(
                    "RUNWAY_SITE_SMTP_HOST is not usable with STARTTLS: {}",
                    settings.smtp_host
                )
            })?,
            SmtpTls::Implicit => {
                let tls = TlsParameters::new(settings.smtp_host.clone()).with_context(|| {
                    format!(
                        "RUNWAY_SITE_SMTP_HOST is not usable with implicit TLS: {}",
                        settings.smtp_host
                    )
                })?;
                AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&settings.smtp_host)
                    .tls(Tls::Wrapper(tls))
            }
        }
        .port(settings.smtp_port)
        .timeout(Some(Duration::from_secs(10)));

        let builder = match &settings.smtp_user {
            Some(user) => {
                let password = settings
                    .smtp_password_file
                    .as_deref()
                    .map(read_password)
                    .transpose()?
                    .unwrap_or_default();
                builder.credentials(Credentials::new(user.clone(), password))
            }
            None => builder,
        };

        Ok(Self {
            pool,
            transport: builder.build(),
            from,
        })
    }

    /// Run the sender until the process stops.
    pub fn spawn(self) -> JoinHandle<()> {
        tokio::spawn(async move {
            loop {
                if let Err(err) = self.deliver_due().await {
                    tracing::warn!(error = %err, "the outbox could not be read");
                }
                tokio::time::sleep(POLL).await;
            }
        })
    }

    async fn deliver_due(&self) -> Result<()> {
        let mut tx = self.pool.begin().await.context("opening the outbox")?;
        let rows: Vec<(i64, String, String, String, i32)> = sqlx::query_as(
            "SELECT p.mail_id, m.recipient, m.subject, p.body, p.attempts
               FROM mail_pending p
               JOIN mail m ON m.id = p.mail_id
              WHERE p.next_attempt_at <= now()
              ORDER BY p.next_attempt_at
              LIMIT $1
              FOR UPDATE OF p SKIP LOCKED",
        )
        .bind(BATCH)
        .fetch_all(&mut *tx)
        .await
        .context("claiming due mail")?;

        for (id, recipient, subject, body, attempts) in rows {
            match self.send(&recipient, &subject, &body).await {
                Ok(()) => {
                    sqlx::query("INSERT INTO mail_sent (mail_id) VALUES ($1)")
                        .bind(id)
                        .execute(&mut *tx)
                        .await
                        .context("recording a sent mail")?;
                    tracing::info!(mail = id, "mail sent");
                }
                Err(err) => {
                    let delay = retry_delay(attempts);
                    sqlx::query(
                        "UPDATE mail_pending
                            SET attempts = attempts + 1, next_attempt_at = now() + $2
                          WHERE mail_id = $1",
                    )
                    .bind(id)
                    .bind(delay)
                    .execute(&mut *tx)
                    .await
                    .context("recording a failed attempt")?;
                    sqlx::query(
                        "INSERT INTO mail_failure (mail_id, last_error) VALUES ($1, $2)
                         ON CONFLICT (mail_id) DO UPDATE
                           SET last_error = excluded.last_error, failed_at = now()",
                    )
                    .bind(id)
                    .bind(format!("{err:#}"))
                    .execute(&mut *tx)
                    .await
                    .context("recording a failure")?;
                    tracing::warn!(mail = id, attempts, "mail failed; it will be retried");
                }
            }
        }

        tx.commit().await.context("committing the outbox batch")?;
        Ok(())
    }

    async fn send(&self, recipient: &str, subject: &str, body: &str) -> Result<()> {
        let message = Message::builder()
            .from(self.from.clone())
            .to(recipient
                .parse()
                .with_context(|| "a queued recipient is not an address")?)
            .subject(subject)
            .body(body.to_string())
            .context("building a queued mail")?;
        self.transport
            .send(message)
            .await
            .context("the SMTP relay refused the mail")?;
        Ok(())
    }
}

/// The delay before the next attempt after `attempts` failures so far.
fn retry_delay(attempts: i32) -> Duration {
    let doublings = u32::try_from(attempts).unwrap_or(u32::MAX).min(20);
    (RETRY_BASE * 2u32.saturating_pow(doublings)).min(RETRY_CAP)
}

/// The relay's password: the whole file, without its final newline.
fn read_password(path: &Path) -> Result<String> {
    let password = std::fs::read_to_string(path).with_context(|| {
        format!(
            "RUNWAY_SITE_SMTP_PASSWORD_FILE cannot be read: {}",
            path.display()
        )
    })?;
    Ok(password.trim_end_matches(['\r', '\n']).to_string())
}
