//! The HTTP side of `runway-site`: the `OpenAPI` document is public, every other
//! `/api` path answers 401, and everything outside `/api` is the frontend's.

use axum::http::StatusCode;
use axum::routing::{any, get};
use axum::{Json, Router};
use utoipa::openapi::OpenApi;

use crate::error;
use crate::openapi;

/// The whole backend. `/api/openapi.json` is public; the rest of `/api` waits
/// for sign-in, which a later ticket adds. Everything else is a 404 until the
/// frontend is served from the same origin.
pub fn router() -> Router {
    let api = Router::new()
        .route("/openapi.json", get(document))
        .fallback(any(unauthorized));

    Router::new()
        .nest("/api", api)
        // `nest` sends the empty rest path to the top-level fallback, so the
        // API root needs a route of its own in both spellings.
        .route("/api", any(unauthorized))
        .route("/api/", any(unauthorized))
        .fallback(not_found)
}

async fn document() -> Json<OpenApi> {
    Json(openapi::document())
}

async fn unauthorized() -> axum::response::Response {
    error::unauthorized()
}

async fn not_found() -> StatusCode {
    StatusCode::NOT_FOUND
}
