//! The API's error shape: JSON with a stable code and a message, as
//! `{"error": {"code": "…", "message": "…"}}`.

use axum::Json;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use utoipa::ToSchema;

/// The shape every failed request answers with.
#[derive(Debug, serde::Serialize, ToSchema)]
pub struct ErrorBody {
    /// The failure the request answered with.
    pub error: ErrorDetail,
}

/// The stable code and developer-facing sentence a failed request answers
/// with.
#[derive(Debug, serde::Serialize, ToSchema)]
pub struct ErrorDetail {
    /// A stable code, such as `unauthorized`.
    pub code: String,
    /// A sentence for a developer, not for an end user.
    pub message: String,
}

/// Every `/api` path except the `OpenAPI` document, until sign-in arrives.
pub fn unauthorized() -> Response {
    let body = ErrorBody {
        error: ErrorDetail {
            code: "unauthorized".to_string(),
            message: "sign-in is required".to_string(),
        },
    };
    (StatusCode::UNAUTHORIZED, Json(body)).into_response()
}
