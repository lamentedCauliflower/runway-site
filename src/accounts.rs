//! Signing up, verifying an email address, and changing it.
//!
//! Sign-up hashes the password and writes exactly one mail in one transaction,
//! whether or not the address already has an account, so neither the answer nor
//! the time it takes says which. A new address gets a User, not yet Verified,
//! and a verification mail; a known one gets a notice mail and no second
//! account. The link's token is mailed as is and only its sha256 is stored.
//!
//! A signed-in User changes their address by asking for a link to the new one
//! and following it. A new address that another account holds gets a notice
//! instead, and the answer is the same either way.

use std::sync::Arc;

use argon2::password_hash::rand_core::{OsRng, RngCore};
use argon2::password_hash::{PasswordHasher, SaltString};
use axum::Json;
use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use sqlx::{Postgres, Transaction};
use unicode_normalization::UnicodeNormalization;
use utoipa::ToSchema;

use crate::error::{self, ErrorBody};
use crate::passwords::{self, PASSWORD_GUIDANCE, PASSWORD_MAX, PASSWORD_MIN, Refusal, SITE_NAME};
use crate::sessions::SessionUser;
use crate::state::AppState;

/// A visitor signs up with an address, a Display name and a password.
#[derive(Debug, Deserialize, ToSchema)]
pub struct SignUpRequest {
    /// The address to verify, sent the verification mail.
    pub email: String,
    /// The name the site greets the User by, at most 50 characters.
    pub display_name: String,
    /// At least 15 Unicode code points after NFC, at most 1024.
    pub password: String,
}

/// The token from a verification link.
#[derive(Debug, Deserialize, ToSchema)]
pub struct VerifyEmailRequest {
    /// The token in the link's fragment, not its hash.
    pub token: String,
}

/// An address whose verification mail is asked for again.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ResendRequest {
    /// The address to send a fresh link to, if it has an unverified account.
    pub email: String,
}

/// A request the site has taken and will complete by mail.
#[derive(Debug, Serialize, ToSchema)]
pub struct Accepted {
    /// What the site did.
    pub status: String,
}

/// A User whose address is now Verified.
#[derive(Debug, Serialize, ToSchema)]
pub struct Verified {
    /// What the site did.
    pub status: String,
}

/// An address a signed-in User asks to move their account to.
#[derive(Debug, Deserialize, ToSchema)]
pub struct EmailChangeRequest {
    /// The new address, mailed a link if no account holds it.
    pub email: String,
}

/// The token from an email-change link.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ConfirmEmailChangeRequest {
    /// The token in the link's fragment, not its hash.
    pub token: String,
}

/// A User whose address has changed.
#[derive(Debug, Serialize, ToSchema)]
pub struct EmailChanged {
    /// What the site did.
    pub status: String,
    /// The address the account now has.
    pub email: String,
}

/// Signs a visitor up, or tells an address that someone tried.
///
/// # Errors
/// Returns 422 when the address, the Display name or the password is refused,
/// and 500 when the database fails.
#[utoipa::path(
    post,
    path = "/api/sign-up",
    request_body = SignUpRequest,
    responses(
        (status = 202, description = "The request was taken; a mail follows", body = Accepted),
        (status = 422, description = "A field was refused", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    )
)]
pub async fn sign_up(
    State(state): State<Arc<AppState>>,
    Json(request): Json<SignUpRequest>,
) -> Response {
    let email = request.email.trim();
    if !valid_email(email) {
        return error::fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_email",
            "the email address is not valid",
        );
    }
    let Some(display_name) = valid_display_name(&request.display_name) else {
        return error::fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_display_name",
            "the display name must be 1 to 50 characters with no control characters",
        );
    };
    let Some(password) = valid_password(&request.password) else {
        return too_long(&request.password);
    };
    if let Some(refusal) = passwords::refusal(&state.blocklist, &password, email) {
        return too_common(refusal);
    }
    if password.chars().count() < PASSWORD_MIN {
        return too_short(&request.password);
    }

    let hash = match hash_password(&state, password).await {
        Ok(hash) => hash,
        Err(response) => return response,
    };

    match store_sign_up(&state, email, &display_name, &hash).await {
        Ok(()) => accepted(),
        Err(err) => internal(&err, "signing up"),
    }
}

/// Makes the User whose verification token this is Verified.
///
/// # Errors
/// Returns 422 for a token that is unknown, used or expired, and 500 when the
/// database fails.
#[utoipa::path(
    post,
    path = "/api/verify-email",
    request_body = VerifyEmailRequest,
    responses(
        (status = 200, description = "The address is Verified", body = Verified),
        (status = 422, description = "The token is unknown, used or expired", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    )
)]
pub async fn verify_email(
    State(state): State<Arc<AppState>>,
    Json(request): Json<VerifyEmailRequest>,
) -> Response {
    let token = request.token.trim();
    if token.is_empty() {
        return invalid_token();
    }
    let verified: Result<bool, sqlx::Error> =
        sqlx::query_scalar("SELECT follow_email_verification_link($1)")
            .bind(token_hash(token))
            .fetch_one(&state.pool)
            .await;
    match verified {
        Ok(true) => (
            StatusCode::OK,
            Json(Verified {
                status: "verified".to_string(),
            }),
        )
            .into_response(),
        Ok(false) => invalid_token(),
        Err(err) => internal(&err, "following a verification link"),
    }
}

/// Sends a fresh verification link to an unverified User's address, answering
/// the same for every address.
///
/// # Errors
/// Returns 500 when the database fails.
#[utoipa::path(
    post,
    path = "/api/verify-email/resend",
    request_body = ResendRequest,
    responses(
        (status = 202, description = "The request was taken; a mail follows only for an unverified account", body = Accepted),
        (status = 500, description = "The request failed", body = ErrorBody)
    )
)]
pub async fn resend(
    State(state): State<Arc<AppState>>,
    Json(request): Json<ResendRequest>,
) -> Response {
    let email = request.email.trim();
    match store_resend(&state, email).await {
        Ok(()) => accepted(),
        Err(err) => internal(&err, "resending a verification mail"),
    }
}

/// Asks to move the signed-in User's account to a new address.
///
/// The answer is the same whether or not another account holds the address. A
/// free address gets an email-change link; a taken one gets a notice instead,
/// and no link.
///
/// # Errors
/// Returns 422 when the address is not valid, and 500 when the database fails.
#[utoipa::path(
    post,
    path = "/api/me/email",
    request_body = EmailChangeRequest,
    responses(
        (status = 202, description = "The request was taken; a mail follows", body = Accepted),
        (status = 422, description = "The address was refused", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn request_email_change(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Json(request): Json<EmailChangeRequest>,
) -> Response {
    let email = request.email.trim();
    if !valid_email(email) {
        return error::fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_email",
            "the email address is not valid",
        );
    }
    match store_email_change_request(&state, session.user_id, email).await {
        Ok(()) => accepted(),
        Err(err) => internal(&err, "requesting an email change"),
    }
}

/// Confirms an email change with the token from the link mailed to the new
/// address.
///
/// The link must belong to the signed-in User. A successful change mails a
/// notice to the old address.
///
/// # Errors
/// Returns 422 for a token that is unknown, used, expired or another User's, or
/// for an address taken meanwhile, and 500 when the database fails.
#[utoipa::path(
    post,
    path = "/api/me/email/confirm",
    request_body = ConfirmEmailChangeRequest,
    responses(
        (status = 200, description = "The address changed", body = EmailChanged),
        (status = 422, description = "The token or the address was refused", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn confirm_email_change(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Json(request): Json<ConfirmEmailChangeRequest>,
) -> Response {
    let token = request.token.trim();
    if token.is_empty() {
        return invalid_token();
    }
    match apply_email_change(&state, session.user_id, token).await {
        Ok(Some(email)) => (
            StatusCode::OK,
            Json(EmailChanged {
                status: "changed".to_string(),
                email,
            }),
        )
            .into_response(),
        Ok(None) => invalid_token(),
        Err(err) if is_email_taken(&err) => error::fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "email_taken",
            "the email address is no longer available",
        ),
        Err(err) => internal(&err, "confirming an email change"),
    }
}

fn accepted() -> Response {
    (
        StatusCode::ACCEPTED,
        Json(Accepted {
            status: "accepted".to_string(),
        }),
    )
        .into_response()
}

fn invalid_token() -> Response {
    error::fail(
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid_token",
        "the link is unknown, used or expired",
    )
}

fn internal(err: &sqlx::Error, doing: &str) -> Response {
    // The error may name a column or a table but never a value, so it is safe
    // to log; the response says nothing more.
    tracing::error!(error = %err, "the database failed while {doing}");
    error::internal()
}

// A refusal names the reason and carries the guidance NIST asks to show.
fn too_short(raw: &str) -> Response {
    let length = raw.nfc().count();
    error::refuse(
        "password_too_short",
        &format!(
            "the password must be at least {PASSWORD_MIN} characters, counted after normalisation; it has {length}"
        ),
        PASSWORD_GUIDANCE,
    )
}

fn too_long(raw: &str) -> Response {
    let length = raw.nfc().count();
    error::refuse(
        "password_too_long",
        &format!("the password must be at most {PASSWORD_MAX} characters; it has {length}"),
        PASSWORD_GUIDANCE,
    )
}

fn too_common(refusal: Refusal) -> Response {
    let message = match refusal {
        Refusal::Listed => {
            "the password is too common or has appeared in a data breach; choose a different one"
                .to_string()
        }
        Refusal::SiteName => {
            format!("the password must not be the site's name, {SITE_NAME}")
        }
        Refusal::Email => {
            "the password must not be your email address or its local part".to_string()
        }
    };
    error::refuse("password_too_common", &message, PASSWORD_GUIDANCE)
}

// The password as it is hashed: NFC, with the length counted after it, so a
// typed and a decomposed form of one password are one password.
fn valid_password(raw: &str) -> Option<String> {
    let password: String = raw.nfc().collect();
    (password.chars().count() <= PASSWORD_MAX).then_some(password)
}

fn valid_display_name(raw: &str) -> Option<String> {
    let name: String = raw.trim().nfc().collect();
    let length = name.chars().count();
    ((1..=50).contains(&length) && !name.chars().any(char::is_control)).then_some(name)
}

// A resend that overlaps another for the same User finds the other's link
// already there, or a Verification that landed first; either way the answer
// stays the same. The lookup takes no lock: a user-row lock here would invert
// the order `follow_email_verification_link` takes (link row, then User) and
// deadlock with it.
fn already_handled(err: &sqlx::Error) -> bool {
    err.as_database_error().is_some_and(|db| {
        matches!(
            db.constraint(),
            Some(
                "email_verification_link_user_id_key" | "email_verification_link_user_not_verified"
            )
        )
    })
}

// The address as the schema's domain accepts it: ASCII, one @, a bounded local
// part and domain labels that do not start or end with a hyphen.
fn valid_email(address: &str) -> bool {
    let Some((local, domain)) = address.rsplit_once('@') else {
        return false;
    };
    let local_ok = (1..=64).contains(&local.len())
        && local
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "!#$%&'*+-/=?^_`{|}~.".contains(c));
    let domain_ok = domain.split('.').all(|label| {
        (1..=63).contains(&label.len())
            && label.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
            && !label.starts_with('-')
            && !label.ends_with('-')
    }) && !domain.is_empty();
    address.len() <= 254 && local_ok && domain_ok
}

async fn hash_password(state: &AppState, password: String) -> Result<String, Response> {
    let permit = Arc::clone(&state.hashing)
        .acquire_owned()
        .await
        .map_err(|_| error::internal())?;
    let argon2 = state.argon2.clone();
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let salt = SaltString::generate(&mut OsRng);
        argon2
            .hash_password(password.as_bytes(), &salt)
            .map(|hash| hash.to_string())
    })
    .await
    .map_err(|_| error::internal())?
    .map_err(|_| error::internal())
}

async fn store_sign_up(
    state: &AppState,
    email: &str,
    display_name: &str,
    password_hash: &str,
) -> Result<(), sqlx::Error> {
    let public_url = state.settings.public_url.trim_end_matches('/');
    let mut tx = state.pool.begin().await?;

    let user_id: Option<i64> = sqlx::query_scalar(
        "INSERT INTO site_user (email, display_name, password_hash)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING
         RETURNING id",
    )
    .bind(email)
    .bind(display_name)
    .bind(password_hash)
    .fetch_optional(&mut *tx)
    .await?;

    match user_id {
        Some(user_id) => issue_verification(&mut tx, user_id, email, public_url).await?,
        None => {
            // The address already has an account: it gets the notice, and no
            // second User is made.
            enqueue_mail(
                &mut tx,
                email,
                "notice",
                "Someone tried to sign up with your runway-site address",
                "Someone tried to sign up for runway-site with this email address.\n\n\
                 You already have an account here, so no new account was made. If it was \
                 not you, no action is needed.\n"
                    .to_string(),
            )
            .await?;
        }
    }

    tx.commit().await
}

async fn store_resend(state: &AppState, email: &str) -> Result<(), sqlx::Error> {
    let public_url = state.settings.public_url.trim_end_matches('/');
    let mut tx = state.pool.begin().await?;

    let user_id: Option<i64> = if valid_email(email) {
        sqlx::query_scalar(
            "SELECT u.id
               FROM site_user u
              WHERE lower(u.email COLLATE \"C\") = lower($1::text COLLATE \"C\")
                AND NOT EXISTS (
                  SELECT 1 FROM site_user_verified v WHERE v.user_id = u.id
                )",
        )
        .bind(email)
        .fetch_optional(&mut *tx)
        .await?
    } else {
        None
    };

    if let Some(user_id) = user_id {
        match issue_verification(&mut tx, user_id, email, public_url).await {
            Ok(()) => {}
            Err(err) if already_handled(&err) => {
                // The other request already mailed the link that wins.
                tx.rollback().await?;
                return Ok(());
            }
            Err(err) => return Err(err),
        }
    }

    tx.commit().await
}

// A taken address only gets the notice, and any earlier pending change stays
// as it was. A free address replaces the earlier link, so the newest mail is
// the one that works.
async fn store_email_change_request(
    state: &AppState,
    user_id: i64,
    email: &str,
) -> Result<(), sqlx::Error> {
    let public_url = state.settings.public_url.trim_end_matches('/');
    let mut tx = state.pool.begin().await?;

    let taken: bool = sqlx::query_scalar(
        "SELECT EXISTS (
           SELECT 1 FROM site_user
            WHERE lower(email COLLATE \"C\") = lower($1::text COLLATE \"C\")
         )",
    )
    .bind(email)
    .fetch_one(&mut *tx)
    .await?;

    if taken {
        enqueue_mail(
            &mut tx,
            email,
            "notice",
            "Someone tried to move a runway-site account to your address",
            "Someone tried to change a runway-site account's email address to this one.\n\n\
             This address already belongs to an account, so nothing was changed. If it was \
             not you, no action is needed.\n"
                .to_string(),
        )
        .await?;
    } else {
        match issue_email_change(&mut tx, user_id, email, public_url).await {
            Ok(()) => {}
            Err(err) if link_replaced(&err) => {
                // An overlapping request already issued the link that wins.
                tx.rollback().await?;
                return Ok(());
            }
            Err(err) => return Err(err),
        }
    }

    tx.commit().await
}

async fn issue_email_change(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i64,
    email: &str,
    public_url: &str,
) -> Result<(), sqlx::Error> {
    let token = new_token();
    sqlx::query("DELETE FROM email_change_link WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
         VALUES ($1, $2, $3, now() + interval '24 hours')",
    )
    .bind(token_hash(&token))
    .bind(user_id)
    .bind(email)
    .execute(&mut **tx)
    .await?;
    enqueue_mail(
        tx,
        email,
        "email_change",
        "Confirm your new runway-site email address",
        format!(
            "Follow this link to change your runway-site account's email address to this one:\n\n\
             {public_url}/confirm-email#token={token}\n\n\
             The link works for 24 hours. If you did not ask for this, ignore this mail.\n"
        ),
    )
    .await
}

// The link must be this User's, unused and unexpired before the function marks
// it, and the function checks the last two again in its own statement. The old
// address is read in the same transaction, so its notice goes with the change.
async fn apply_email_change(
    state: &AppState,
    user_id: i64,
    token: &str,
) -> Result<Option<String>, sqlx::Error> {
    let mut tx = state.pool.begin().await?;

    let old_email: Option<String> = sqlx::query_scalar("SELECT email FROM site_user WHERE id = $1")
        .bind(user_id)
        .fetch_optional(&mut *tx)
        .await?;
    let Some(old_email) = old_email else {
        tx.rollback().await?;
        return Ok(None);
    };

    let new_email: Option<String> = sqlx::query_scalar(
        "SELECT l.new_email::text
           FROM email_change_link l
          WHERE l.token_hash = $1
            AND l.user_id = $2
            AND NOT l.used
            AND l.expires_at > now()",
    )
    .bind(token_hash(token))
    .bind(user_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(new_email) = new_email else {
        tx.rollback().await?;
        return Ok(None);
    };

    let changed: bool = sqlx::query_scalar("SELECT follow_email_change_link($1)")
        .bind(token_hash(token))
        .fetch_one(&mut *tx)
        .await?;
    if !changed {
        tx.rollback().await?;
        return Ok(None);
    }

    enqueue_mail(
        &mut tx,
        &old_email,
        "notice",
        "Your runway-site email address changed",
        format!(
            "Your runway-site account's email address was changed to {new_email}.\n\n\
             Sign in with the new address from now on. If you did not ask for this change, \
             contact the site's operator.\n"
        ),
    )
    .await?;

    tx.commit().await?;
    Ok(Some(new_email))
}

fn is_email_taken(err: &sqlx::Error) -> bool {
    err.as_database_error()
        .and_then(sqlx::error::DatabaseError::constraint)
        == Some("site_user_email_key")
}

fn link_replaced(err: &sqlx::Error) -> bool {
    err.as_database_error()
        .and_then(sqlx::error::DatabaseError::constraint)
        == Some("email_change_link_user_id_key")
}

// The newest link replaces the older, so an old mail stops working at once.
async fn issue_verification(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i64,
    email: &str,
    public_url: &str,
) -> Result<(), sqlx::Error> {
    let token = new_token();
    sqlx::query("DELETE FROM email_verification_link WHERE user_id = $1")
        .bind(user_id)
        .execute(&mut **tx)
        .await?;
    sqlx::query(
        "INSERT INTO email_verification_link (token_hash, user_id, expires_at)
         VALUES ($1, $2, now() + interval '24 hours')",
    )
    .bind(token_hash(&token))
    .bind(user_id)
    .execute(&mut **tx)
    .await?;
    enqueue_mail(
        tx,
        email,
        "verification",
        "Verify your runway-site email address",
        format!(
            "Follow this link to verify your email address for runway-site:\n\n\
             {public_url}/verify-email#token={token}\n\n\
             The link works for 24 hours. If you did not sign up, ignore this mail.\n"
        ),
    )
    .await
}

async fn enqueue_mail(
    tx: &mut Transaction<'_, Postgres>,
    recipient: &str,
    purpose: &str,
    subject: &str,
    body: String,
) -> Result<(), sqlx::Error> {
    let mail_id: i64 = sqlx::query_scalar(
        "INSERT INTO mail (recipient, purpose, subject)
         VALUES ($1, $2::mail_purpose, $3)
         RETURNING id",
    )
    .bind(recipient)
    .bind(purpose)
    .bind(subject)
    .fetch_one(&mut **tx)
    .await?;
    sqlx::query("INSERT INTO mail_pending (mail_id, body) VALUES ($1, $2)")
        .bind(mail_id)
        .bind(body)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(crate) fn new_token() -> String {
    let mut bytes = [0u8; 32];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}

pub(crate) fn token_hash(token: &str) -> Vec<u8> {
    Sha256::digest(token.as_bytes()).to_vec()
}
