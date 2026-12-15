//! The cross-site request forgery guard for unsafe methods.
//!
//! A browser sends Fetch Metadata on every request it makes, so a present
//! `Sec-Fetch-Site` must say `same-origin`. Without it, an `Origin` header must
//! equal the public URL's origin. With neither, the caller is not a browser
//! (curl, the tests, the VM test) and there is no ambient cookie to abuse.
//! Unsafe bodies must be JSON, so a cross-site form cannot reach the API.

use std::sync::Arc;

use axum::extract::{Request, State};
use axum::http::header::{CONTENT_LENGTH, CONTENT_TYPE, ORIGIN, TRANSFER_ENCODING};
use axum::http::{HeaderMap, StatusCode, Uri};
use axum::middleware::Next;
use axum::response::Response;

use crate::error;
use crate::state::AppState;

/// Refuses a cross-site or non-JSON unsafe request.
pub async fn guard(State(state): State<Arc<AppState>>, request: Request, next: Next) -> Response {
    if request.method().is_safe() {
        return next.run(request).await;
    }

    let headers = request.headers();
    if let Some(site) = headers.get("sec-fetch-site") {
        if site.as_bytes() != b"same-origin" {
            return cross_site();
        }
    } else if let Some(origin) = headers.get(ORIGIN) {
        let origin = origin.to_str().unwrap_or_default();
        if !same_origin(origin, &state.settings.public_url) {
            return cross_site();
        }
    }

    if !is_json(headers) {
        return error::fail(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "the request body must be application/json",
        );
    }

    next.run(request).await
}

fn cross_site() -> Response {
    error::fail(
        StatusCode::FORBIDDEN,
        "cross_site_request",
        "the request did not come from the site",
    )
}

fn same_origin(origin: &str, public_url: &str) -> bool {
    let Ok(origin) = origin.parse::<Uri>() else {
        return false;
    };
    let Ok(public) = public_url.parse::<Uri>() else {
        return false;
    };
    origin.scheme_str() == public.scheme_str()
        && origin
            .authority()
            .zip(public.authority())
            .is_some_and(|(origin, public)| origin.as_str().eq_ignore_ascii_case(public.as_str()))
}

fn is_json(headers: &HeaderMap) -> bool {
    let has_body = headers
        .get(CONTENT_LENGTH)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        .is_some_and(|length| length > 0)
        || headers.contains_key(TRANSFER_ENCODING);
    headers.get(CONTENT_TYPE).map_or(!has_body, |value| {
        value.to_str().is_ok_and(|value| {
            value
                .split(';')
                .next()
                .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("application/json"))
        })
    })
}
