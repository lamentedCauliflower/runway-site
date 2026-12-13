//! The API's error shape: JSON with a stable code and a message, as
//! `{"error": {"code": "…", "message": "…"}}`.

use axum::Json;
use axum::http::header::RETRY_AFTER;
use axum::http::{HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use utoipa::ToSchema;

/// The shape every failed request answers with.
#[derive(Debug, serde::Serialize, ToSchema)]
pub struct ErrorBody {
    /// The failure the request answered with.
    pub error: ErrorDetail,
}

/// The stable code and the sentence saying what failed.
#[derive(Debug, serde::Serialize, ToSchema)]
pub struct ErrorDetail {
    /// A stable code, such as `unauthorized`.
    pub code: String,
    /// A sentence saying what failed, worded for the User when the request is
    /// refused.
    pub message: String,
    /// The advice that goes with a refusal, such as how to choose a password.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[schema(nullable)]
    pub guidance: Option<String>,
}

fn body(code: &str, message: impl Into<String>, guidance: Option<&str>) -> ErrorBody {
    ErrorBody {
        error: ErrorDetail {
            code: code.to_string(),
            message: message.into(),
            guidance: guidance.map(ToString::to_string),
        },
    }
}

/// A failure with a stable code, a sentence and optional guidance.
pub fn fail(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(body(code, message, None))).into_response()
}

/// A refused request that tells the User how to do better.
pub fn refuse(code: &str, message: &str, guidance: &str) -> Response {
    (
        StatusCode::UNPROCESSABLE_ENTITY,
        Json(body(code, message, Some(guidance))),
    )
        .into_response()
}

/// A request over a limit, with how long to wait in `Retry-After`.
pub fn too_many(retry_after: std::time::Duration) -> Response {
    // The header counts whole seconds, rounded up, and a wait under one still
    // says 1.
    let seconds = retry_after.as_secs() + u64::from(retry_after.subsec_nanos() > 0);
    let seconds = seconds.max(1);
    let mut response = fail(
        StatusCode::TOO_MANY_REQUESTS,
        "too_many_requests",
        "too many requests; try again later",
    );
    response.headers_mut().insert(
        RETRY_AFTER,
        HeaderValue::from_str(&seconds.to_string()).expect("a whole number is a header value"),
    );
    response
}

/// A failure the caller cannot fix.
pub fn internal() -> Response {
    fail(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "the request could not be completed",
    )
}

/// The refusal for every `/api` path but the public ones: the `OpenAPI`
/// document, sign-up, verification, sign-in and password reset.
pub fn unauthorized() -> Response {
    fail(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "sign-in is required",
    )
}
