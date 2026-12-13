//! The `disable-user` and `enable-user` commands: the Operator bars a User from
//! signing in, or lets them back, against the configured database. Disabling
//! inserts the User's `site_user_disabled` row, whose trigger ends their
//! sessions in the same statement; their Likes and Boards are untouched.

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

use crate::CONNECT_TIMEOUT;
use crate::settings;

/// The command line. With no command, `runway-site` serves the API.
#[derive(Debug, Parser)]
#[command(
    name = "runway-site",
    about = "The runway-site backend: with no command it serves the API until SIGTERM",
    version
)]
pub struct Cli {
    /// A command to run instead of serving the API.
    #[command(subcommand)]
    pub command: Option<Command>,
}

/// A command that acts on one User, prints what it did and exits.
#[derive(Debug, Subcommand)]
pub enum Command {
    /// Bar the User from signing in and end their sessions; their Likes and Boards stay.
    DisableUser {
        /// The User's email address, in any case.
        #[arg(value_name = "email")]
        email: String,
    },
    /// Let a Disabled User sign in again.
    EnableUser {
        /// The User's email address, in any case.
        #[arg(value_name = "email")]
        email: String,
    },
}

/// Runs `command` against the configured database, returning the line to print.
///
/// # Errors
/// Returns an error naming the setting when `RUNWAY_SITE_DATABASE_URL` is
/// missing or Postgres cannot be reached in time, when no User has the address,
/// or when the database fails.
pub async fn run_command(command: Command) -> Result<String> {
    let pool = tokio::time::timeout(
        CONNECT_TIMEOUT,
        PgPoolOptions::new()
            .max_connections(1)
            .connect(&settings::database_url()?),
    )
    .await
    .context("connecting to RUNWAY_SITE_DATABASE_URL took too long")?
    .context("connecting to RUNWAY_SITE_DATABASE_URL")?;
    let done = command.run(&pool).await;
    pool.close().await;
    done
}

impl Command {
    /// Applies the command against `pool`, returning the line to print.
    ///
    /// # Errors
    /// Returns an error when no User has the address, or when the database
    /// fails.
    async fn run(self, pool: &PgPool) -> Result<String> {
        match self {
            Self::DisableUser { email } => disable(pool, email.trim()).await,
            Self::EnableUser { email } => enable(pool, email.trim()).await,
        }
    }
}

async fn disable(pool: &PgPool, email: &str) -> Result<String> {
    let user_id = user_id(pool, email).await?;
    let inserted = sqlx::query(
        "INSERT INTO site_user_disabled (user_id) VALUES ($1)
         ON CONFLICT (user_id) DO NOTHING",
    )
    .bind(user_id)
    .execute(pool)
    .await
    .context("disabling the User")?
    .rows_affected();
    Ok(if inserted == 1 {
        format!("user {email} is now disabled")
    } else {
        format!("user {email} was already disabled")
    })
}

async fn enable(pool: &PgPool, email: &str) -> Result<String> {
    let user_id = user_id(pool, email).await?;
    let deleted = sqlx::query("DELETE FROM site_user_disabled WHERE user_id = $1")
        .bind(user_id)
        .execute(pool)
        .await
        .context("enabling the User")?
        .rows_affected();
    Ok(if deleted == 1 {
        format!("user {email} is now enabled")
    } else {
        format!("user {email} was not disabled")
    })
}

// The schema folds addresses without regard to case, so the command does too.
async fn user_id(pool: &PgPool, email: &str) -> Result<i64> {
    let found: Option<i64> = sqlx::query_scalar(
        "SELECT id FROM site_user
          WHERE lower(email COLLATE \"C\") = lower($1::text COLLATE \"C\")",
    )
    .bind(email)
    .fetch_optional(pool)
    .await
    .context("looking up the User")?;
    found.with_context(|| format!("no User has the email address {email}"))
}
