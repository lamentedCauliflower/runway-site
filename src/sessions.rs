//! Signing in and out, the session cookie, and the signed-in User.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use argon2::password_hash::{PasswordHash, PasswordVerifier};
use axum::Json;
use axum::extract::{ConnectInfo, Extension, Request, State};
use axum::http::header::{COOKIE, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;
use utoipa::ToSchema;

use crate::accounts::{new_token, token_hash};
use crate::error::{self, ErrorBody};
use crate::state::AppState;
use crate::throttle::client_ip;

/// The session cookie's name. The `__Host-` prefix makes a browser require
/// `Secure`, `Path=/` and no `Domain`.
pub const SESSION_COOKIE: &str = "__Host-runway-site-session";

// The User row a sign-in reads: id, email, Display name, password hash, and
// whether the User is Verified and Disabled.
type UserRow = (i64, String, String, String, bool, bool);

/// An address and password that a visitor signs in with.
#[derive(Debug, Deserialize, ToSchema)]
pub struct SignInRequest {
    /// The address of the User's account.
    pub email: String,
    /// The password, as it was chosen.
    pub password: String,
}

/// The signed-in User as the site knows them.
#[derive(Debug, Serialize, ToSchema)]
pub struct SignedInUser {
    /// The address the User signed in with.
    pub email: String,
    /// The name the site greets the User by.
    pub display_name: String,
}

/// The User a session belongs to, put in the request by [`require_session`].
#[derive(Debug, Clone, Copy)]
pub struct SessionUser {
    pub(crate) user_id: i64,
}

impl SessionUser {
    /// The User's id.
    #[must_use]
    pub fn user_id(self) -> i64 {
        self.user_id
    }
}

/// Signs a Verified User in and sets the session cookie.
///
/// # Errors
/// Returns 401 for an unknown address or a wrong password, 403 for a User who
/// is not Verified or is Disabled, and 500 when the database fails.
#[utoipa::path(
    post,
    path = "/api/sign-in",
    request_body = SignInRequest,
    responses(
        (status = 200, description = "Signed in; the session cookie is set", body = SignedInUser),
        (status = 401, description = "The address or password is wrong", body = ErrorBody),
        (status = 403, description = "The User is not Verified or is Disabled", body = ErrorBody),
        (status = 415, description = "The body is not JSON", body = ErrorBody),
        (status = 429, description = "Too many requests; Retry-After says when", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    )
)]
pub async fn sign_in(
    State(state): State<Arc<AppState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(request): Json<SignInRequest>,
) -> Response {
    let email = request.email.trim();
    let ip = client_ip(peer, &headers, &state.settings.trusted_proxies);
    if let Err(retry_after) = state.limits.sign_in(ip, email) {
        return error::too_many(retry_after);
    }
    let password: String = request.password.nfc().collect();
    let found: Result<Option<UserRow>, sqlx::Error> = sqlx::query_as(
        "SELECT u.id, u.email, u.display_name, u.password_hash,
                    EXISTS (SELECT 1 FROM site_user_verified v WHERE v.user_id = u.id),
                    EXISTS (SELECT 1 FROM site_user_disabled d WHERE d.user_id = u.id)
               FROM site_user u
              WHERE lower(u.email COLLATE \"C\") = lower($1::text COLLATE \"C\")",
    )
    .bind(email)
    .fetch_optional(&state.pool)
    .await;
    let found = match found {
        Ok(found) => found,
        Err(err) => return internal(&err, "reading the User"),
    };

    // An unknown address has no account throttle; a known one answers 429
    // before its password is read when its last failure is too recent.
    if let Some(user) = &found {
        match sign_in_wait(&state, user.0).await {
            Ok(Some(retry_after)) => return error::too_many(retry_after),
            Ok(None) => {}
            Err(err) => return internal(&err, "reading the sign-in throttle"),
        }
    }

    // An unknown address verifies the password against a dummy hash with the
    // same cost, so the answer's timing does not say whether the User exists.
    let hash = found
        .as_ref()
        .map_or(state.dummy_password_hash.as_str(), |user| user.3.as_str());
    match verify_password(&state, hash, &password).await {
        Ok(true) => {}
        Ok(false) => {
            if let Some(user) = &found
                && let Err(response) = record_failure(&state, user.0).await
            {
                return response;
            }
            return invalid_credentials();
        }
        Err(response) => return response,
    }

    let Some((user_id, email, display_name, _, verified, disabled)) = found else {
        return invalid_credentials();
    };
    if !verified {
        if let Err(response) = record_failure(&state, user_id).await {
            return response;
        }
        return error::fail(
            StatusCode::FORBIDDEN,
            "email_not_verified",
            "verify your email address before signing in",
        );
    }
    if disabled {
        if let Err(response) = record_failure(&state, user_id).await {
            return response;
        }
        return error::fail(
            StatusCode::FORBIDDEN,
            "user_disabled",
            "this account is disabled",
        );
    }

    let token = new_token();
    let Ok(lifetime) = i64::try_from(state.settings.session_lifetime_seconds) else {
        return error::internal();
    };
    let started: Result<(), sqlx::Error> = sqlx::query(
        "INSERT INTO site_session (token_hash, user_id, expires_at)
         VALUES ($1, $2, now() + $3 * interval '1 second')",
    )
    .bind(token_hash(&token))
    .bind(user_id)
    .bind(lifetime)
    .execute(&state.pool)
    .await
    .map(|_| ());
    if let Err(err) = started {
        if let Some(response) = session_refusal(&err) {
            return response;
        }
        return internal(&err, "starting a session");
    }

    let mut response = Json(SignedInUser {
        email,
        display_name,
    })
    .into_response();
    let cookie = session_cookie(&token, state.settings.session_lifetime_seconds);
    set_cookie(&mut response, &cookie);
    response
}

/// Ends the session server-side and clears the cookie.
///
/// # Errors
/// Returns 500 when the database fails.
#[utoipa::path(
    post,
    path = "/api/sign-out",
    responses(
        (status = 204, description = "Signed out; the cookie is cleared"),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn sign_out(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    let Some(token) = session_token(&headers) else {
        return error::unauthorized();
    };
    match sqlx::query("DELETE FROM site_session WHERE token_hash = $1")
        .bind(token_hash(token))
        .execute(&state.pool)
        .await
    {
        Ok(_) => {
            let mut response = StatusCode::NO_CONTENT.into_response();
            set_cookie(&mut response, &clear_session_cookie());
            response
        }
        Err(err) => internal(&err, "ending a session"),
    }
}

/// The signed-in User's address and Display name.
///
/// # Errors
/// Returns 401 when the session's User is gone, and 500 when the database
/// fails.
#[utoipa::path(
    get,
    path = "/api/me",
    responses(
        (status = 200, description = "The signed-in User", body = SignedInUser),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn me(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
) -> Response {
    let found: Result<Option<(String, String)>, sqlx::Error> =
        sqlx::query_as("SELECT email, display_name FROM site_user WHERE id = $1")
            .bind(session.user_id)
            .fetch_optional(&state.pool)
            .await;
    match found {
        Ok(Some((email, display_name))) => Json(SignedInUser {
            email,
            display_name,
        })
        .into_response(),
        Ok(None) => error::unauthorized(),
        Err(err) => internal(&err, "reading the signed-in User"),
    }
}

/// Refuses a request without a live session, and puts its User in the request.
pub async fn require_session(
    State(state): State<Arc<AppState>>,
    mut request: Request,
    next: Next,
) -> Response {
    let Some(token) = session_token(request.headers()) else {
        return error::unauthorized();
    };
    let found: Result<Option<i64>, sqlx::Error> =
        sqlx::query_scalar("SELECT site_session_user($1)")
            .bind(token_hash(token))
            .fetch_one(&state.pool)
            .await;
    match found {
        Ok(Some(user_id)) => {
            request.extensions_mut().insert(SessionUser { user_id });
            next.run(request).await
        }
        Ok(None) => error::unauthorized(),
        Err(err) => internal(&err, "checking a session"),
    }
}

pub(crate) async fn verify_password(
    state: &AppState,
    hash: &str,
    password: &str,
) -> Result<bool, Response> {
    let permit = Arc::clone(&state.hashing)
        .acquire_owned()
        .await
        .map_err(|_| error::internal())?;
    let argon2 = state.argon2.clone();
    let hash = hash.to_string();
    let password = password.to_string();
    let verified = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        PasswordHash::new(&hash)
            .map(|parsed| argon2.verify_password(password.as_bytes(), &parsed).is_ok())
    })
    .await
    .map_err(|_| error::internal())?;
    verified.map_err(|_| error::internal())
}

// The wait grows with every failure past the free ones, so guessing an
// account's password is costly in time rather than blocked: a reset still
// works, and the cap keeps the account usable.
async fn sign_in_wait(state: &AppState, user_id: i64) -> Result<Option<Duration>, sqlx::Error> {
    let row: Option<(i32, f64)> = sqlx::query_as(
        "SELECT failures,
                EXTRACT(EPOCH FROM (now() - last_failed_at))::double precision
           FROM sign_in_failure
          WHERE user_id = $1",
    )
    .bind(user_id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((failures, elapsed_seconds)) = row else {
        return Ok(None);
    };
    let free = i32::try_from(state.settings.sign_in_free_failures).unwrap_or(i32::MAX);
    if failures < free {
        return Ok(None);
    }
    let exponent = u32::try_from(failures - free).unwrap_or(u32::MAX);
    let cap_ms = state
        .settings
        .sign_in_max_delay_seconds
        .saturating_mul(1_000);
    let delay_ms = state
        .settings
        .sign_in_delay_ms
        .checked_shl(exponent)
        .unwrap_or(u64::MAX)
        .min(cap_ms);
    let delay = Duration::from_millis(delay_ms);
    let elapsed = Duration::try_from_secs_f64(elapsed_seconds).unwrap_or(Duration::ZERO);
    if delay > elapsed {
        Ok(delay.checked_sub(elapsed))
    } else {
        Ok(None)
    }
}

async fn record_failure(state: &AppState, user_id: i64) -> Result<(), Response> {
    sqlx::query(
        "INSERT INTO sign_in_failure (user_id) VALUES ($1)
         ON CONFLICT (user_id) DO UPDATE
           SET failures = sign_in_failure.failures + 1,
               last_failed_at = now()",
    )
    .bind(user_id)
    .execute(&state.pool)
    .await
    .map(|_| ())
    .map_err(|err| internal(&err, "recording a failed sign-in"))
}

fn session_refusal(err: &sqlx::Error) -> Option<Response> {
    let constraint = err.as_database_error()?.constraint()?;
    match constraint {
        "site_session_user_verified" => Some(error::fail(
            StatusCode::FORBIDDEN,
            "email_not_verified",
            "verify your email address before signing in",
        )),
        "site_session_user_enabled" => Some(error::fail(
            StatusCode::FORBIDDEN,
            "user_disabled",
            "this account is disabled",
        )),
        _ => None,
    }
}

fn invalid_credentials() -> Response {
    error::fail(
        StatusCode::UNAUTHORIZED,
        "invalid_credentials",
        "the email address or password is incorrect",
    )
}

pub(crate) fn session_cookie(token: &str, lifetime_seconds: u64) -> String {
    format!(
        "{SESSION_COOKIE}={token}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age={lifetime_seconds}"
    )
}

pub(crate) fn clear_session_cookie() -> String {
    format!("{SESSION_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0")
}

pub(crate) fn set_cookie(response: &mut Response, cookie: &str) {
    response.headers_mut().insert(
        SET_COOKIE,
        HeaderValue::from_str(cookie).expect("the session cookie is a valid header value"),
    );
}

pub(crate) fn session_token(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(COOKIE)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|header| header.split(';'))
        .find_map(|part| {
            let (name, value) = part.trim().split_once('=')?;
            (name == SESSION_COOKIE).then_some(value)
        })
}

fn internal(err: &sqlx::Error, doing: &str) -> Response {
    tracing::error!(error = %err, "the database failed while {doing}");
    error::internal()
}
