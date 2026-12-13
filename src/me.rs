//! The signed-in User's own account: the Display name, the password, and
//! deleting the account.
//!
//! Changing the password and deleting the account both ask for the current
//! password again, so a session left open on another machine cannot be used to
//! take the account over or to destroy it. Replacing the password hash ends
//! every session of the User in the same transaction (migration 0002's
//! trigger), so the browser that made the change is given a fresh session in
//! that transaction, and a notice mail goes out with it.

use std::sync::Arc;

use axum::Json;
use axum::extract::{Extension, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::Deserialize;
use sqlx::{Postgres, Transaction};
use unicode_normalization::UnicodeNormalization;
use utoipa::ToSchema;

use crate::accounts::{self, enqueue_mail, new_token, token_hash};
use crate::error::{self, ErrorBody};
use crate::sessions::{
    self, SessionUser, SignedInUser, clear_session_cookie, session_cookie, set_cookie,
};
use crate::state::AppState;

/// A new Display name for the signed-in User.
#[derive(Debug, Deserialize, ToSchema)]
pub struct DisplayNameRequest {
    /// The name the site greets the User by, 1 to 50 characters with no
    /// control characters, trimmed and NFC-normalised.
    pub display_name: String,
}

/// A new password, with the current one to prove it is the User's account.
#[derive(Debug, Deserialize, ToSchema)]
pub struct ChangePasswordRequest {
    /// The password the User signs in with now.
    pub current_password: String,
    /// The password to use from now on: at least 15 Unicode code points after
    /// NFC, at most 1024, and not on the blocklist.
    pub new_password: String,
}

/// The password that confirms deleting the account.
#[derive(Debug, Deserialize, ToSchema)]
pub struct DeleteAccountRequest {
    /// The password the User signs in with.
    pub password: String,
}

/// The account as it is read before a change: email, Display name and hash.
type AccountRow = (String, String, String);

/// Changes the signed-in User's Display name.
///
/// # Errors
/// Returns 401 when the session's User is gone, 422 when the name is refused,
/// and 500 when the database fails.
#[utoipa::path(
    patch,
    path = "/api/me",
    request_body = DisplayNameRequest,
    responses(
        (status = 200, description = "The signed-in User, renamed", body = SignedInUser),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 422, description = "The Display name is refused", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn change_display_name(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Json(request): Json<DisplayNameRequest>,
) -> Response {
    let Some(display_name) = accounts::valid_display_name(&request.display_name) else {
        return error::fail(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_display_name",
            "the display name must be 1 to 50 characters with no control characters",
        );
    };
    let changed: Result<Option<String>, sqlx::Error> =
        sqlx::query_scalar("UPDATE site_user SET display_name = $1 WHERE id = $2 RETURNING email")
            .bind(&display_name)
            .bind(session.user_id())
            .fetch_optional(&state.pool)
            .await;
    match changed {
        Ok(Some(email)) => Json(SignedInUser {
            email,
            display_name,
        })
        .into_response(),
        Ok(None) => error::unauthorized(),
        Err(err) => internal(&err, "renaming the User"),
    }
}

/// Changes the signed-in User's password, ends their other sessions, gives this
/// browser a fresh session and mails a notice.
///
/// # Errors
/// Returns 401 when the session's User is gone, 422 when the current password
/// is wrong or the new one is refused, and 500 when the database fails.
#[utoipa::path(
    put,
    path = "/api/me/password",
    request_body = ChangePasswordRequest,
    responses(
        (status = 200, description = "The password is changed; a fresh session cookie is set", body = SignedInUser),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 422, description = "The current password is wrong or the new one is refused", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn change_password(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Json(request): Json<ChangePasswordRequest>,
) -> Response {
    let (email, display_name, hash) = match read_account(&state, session.user_id()).await {
        Ok(Some(account)) => account,
        Ok(None) => return error::unauthorized(),
        Err(response) => return response,
    };

    let current: String = request.current_password.nfc().collect();
    match sessions::verify_password(&state, &hash, &current).await {
        Ok(true) => {}
        Ok(false) => return wrong_password(),
        Err(response) => return response,
    }
    let password = match accounts::checked_password(&state, &request.new_password, &email) {
        Ok(password) => password,
        Err(response) => return response,
    };
    let hash = match accounts::hash_password(&state, password).await {
        Ok(hash) => hash,
        Err(response) => return response,
    };
    let Ok(lifetime) = i64::try_from(state.settings.session_lifetime_seconds) else {
        return error::internal();
    };

    let fresh = new_token();
    let changed = store_password_change(
        &state,
        session.user_id(),
        &email,
        &hash,
        token_hash(&fresh),
        lifetime,
    )
    .await;
    if let Err(err) = changed {
        return internal(&err, "changing the password");
    }

    let mut response = Json(SignedInUser {
        email,
        display_name,
    })
    .into_response();
    set_cookie(
        &mut response,
        &session_cookie(&fresh, state.settings.session_lifetime_seconds),
    );
    response
}

/// Deletes the signed-in User and everything of theirs, and clears the cookie.
///
/// # Errors
/// Returns 401 when the session's User is gone, 422 when the password is wrong,
/// and 500 when the database fails.
#[utoipa::path(
    delete,
    path = "/api/me",
    request_body = DeleteAccountRequest,
    responses(
        (status = 204, description = "The account is deleted; the cookie is cleared"),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 422, description = "The password is wrong", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn delete_account(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Json(request): Json<DeleteAccountRequest>,
) -> Response {
    let hash = match read_account(&state, session.user_id()).await {
        Ok(Some((_, _, hash))) => hash,
        Ok(None) => return error::unauthorized(),
        Err(response) => return response,
    };

    let password: String = request.password.nfc().collect();
    match sessions::verify_password(&state, &hash, &password).await {
        Ok(true) => {}
        Ok(false) => return wrong_password(),
        Err(response) => return response,
    }

    // One statement: the foreign keys' cascades delete the User's sessions,
    // Links, failures, Likes, Boards and Saves in the same transaction.
    let deleted = sqlx::query("DELETE FROM site_user WHERE id = $1")
        .bind(session.user_id())
        .execute(&state.pool)
        .await;
    match deleted {
        Ok(result) if result.rows_affected() == 1 => {
            let mut response = StatusCode::NO_CONTENT.into_response();
            set_cookie(&mut response, &clear_session_cookie());
            response
        }
        Ok(_) => error::unauthorized(),
        Err(err) => internal(&err, "deleting the User"),
    }
}

async fn read_account(state: &AppState, user_id: i64) -> Result<Option<AccountRow>, Response> {
    let found: Result<Option<AccountRow>, sqlx::Error> =
        sqlx::query_as("SELECT email, display_name, password_hash FROM site_user WHERE id = $1")
            .bind(user_id)
            .fetch_optional(&state.pool)
            .await;
    found.map_err(|err| internal(&err, "reading the signed-in User"))
}

// The password hash, the fresh session and the notice commit together, so a
// browser never loses its session because the mail or the session insert
// failed. Replacing the hash ends every session, this browser's too, so the
// insert after it gives this browser the one it keeps.
async fn store_password_change(
    state: &AppState,
    user_id: i64,
    email: &str,
    password_hash: &str,
    fresh_token_hash: Vec<u8>,
    lifetime: i64,
) -> Result<(), sqlx::Error> {
    let public_url = state.settings.public_url.trim_end_matches('/');
    let mut tx = state.pool.begin().await?;
    sqlx::query("UPDATE site_user SET password_hash = $1 WHERE id = $2")
        .bind(password_hash)
        .bind(user_id)
        .execute(&mut *tx)
        .await?;
    start_session(&mut tx, user_id, &fresh_token_hash, lifetime).await?;
    enqueue_mail(
        &mut tx,
        email,
        "notice",
        "Your runway-site password was changed",
        format!(
            "Your runway-site password was changed, and every other browser signed in to your \
             account was signed out.\n\n\
             If you did not change it, reset your password at \
             {public_url}/reset-password straight away.\n"
        ),
    )
    .await?;
    tx.commit().await
}

async fn start_session(
    tx: &mut Transaction<'_, Postgres>,
    user_id: i64,
    token_hash: &[u8],
    lifetime: i64,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        "INSERT INTO site_session (token_hash, user_id, expires_at)
         VALUES ($1, $2, now() + $3 * interval '1 second')",
    )
    .bind(token_hash)
    .bind(user_id)
    .bind(lifetime)
    .execute(&mut **tx)
    .await
    .map(|_| ())
}

fn wrong_password() -> Response {
    error::fail(
        StatusCode::UNPROCESSABLE_ENTITY,
        "wrong_password",
        "the password is incorrect",
    )
}

fn internal(err: &sqlx::Error, doing: &str) -> Response {
    tracing::error!(error = %err, "the database failed while {doing}");
    error::internal()
}
