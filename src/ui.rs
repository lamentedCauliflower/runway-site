//! The site's UI, the repository's `ui/`, served at `/` beside `/api`: a file
//! of it by name, and `index.html` for every other path whose last segment has
//! no dot, so a deep link or a mail link opens the UI's page. A release build
//! embeds the folder; a debug build reads it from disk on each request, so a
//! reload shows an edit.

use axum::body::Body;
use axum::extract::{Request, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};
use axum::http::{HeaderName, HeaderValue, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use rust_embed::RustEmbed;

use crate::state::AppState;

/// The hardening headers every response outside `/api` carries, on its 404 and
/// 405 too.
pub async fn harden(
    State(state): State<std::sync::Arc<AppState>>,
    request: Request,
    next: Next,
) -> Response {
    let mut response = next.run(request).await;
    let policy = HeaderValue::from_str(&csp(&state.settings.image_origin()))
        .expect("the origin is a bare http(s) origin, so the CSP is a valid header value");
    let headers = response.headers_mut();
    headers.insert(HeaderName::from_static("content-security-policy"), policy);
    headers.insert(
        HeaderName::from_static("x-content-type-options"),
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        HeaderName::from_static("referrer-policy"),
        HeaderValue::from_static("no-referrer"),
    );
    response
}

fn csp(origin: &str) -> String {
    format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' {origin}; \
         font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; \
         form-action 'self'; frame-ancestors 'none'"
    )
}

/// The UI's files. The folder is anchored to `CARGO_MANIFEST_DIR`.
#[derive(RustEmbed)]
#[folder = "ui/"]
struct Ui;

/// The `GET`/`HEAD` service for every path outside `/api`.
pub async fn serve(request: Request) -> Response {
    let Some(path) = file_path(request.uri().path()) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Some(file) = Ui::get(&path) else {
        return StatusCode::NOT_FOUND.into_response();
    };

    let etag = hex::encode(file.metadata.sha256_hash());
    let mut response = if revalidated(&request, &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let Ok(content_type) = HeaderValue::from_str(&content_type(file.metadata.mimetype()))
        else {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        };
        ([(CONTENT_TYPE, content_type)], Body::from(file.data)).into_response()
    };
    let (Ok(etag), cache) = (
        HeaderValue::from_str(&format!("\"{etag}\"")),
        HeaderValue::from_static("no-cache"),
    ) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let headers = response.headers_mut();
    headers.insert(ETAG, etag);
    headers.insert(CACHE_CONTROL, cache);
    response
}

/// The `ui/` file the request's raw path names, or `index.html` for a path
/// whose last segment has no dot, or `None` when the path leaves `ui/`.
///
/// The URI arrives percent-encoded and unnormalised, so each segment is decoded
/// before it is checked: `.`, `..`, and any decoded slash or backslash answer
/// nothing.
fn file_path(raw: &str) -> Option<String> {
    let path = raw.strip_prefix('/').unwrap_or(raw);
    if path.is_empty() {
        return Some(String::from("index.html"));
    }

    let segments = path.split('/').map(decode).collect::<Option<Vec<_>>>()?;
    if segments
        .iter()
        .any(|segment| segment == "." || segment == ".." || segment.contains(['/', '\\', '\0']))
    {
        return None;
    }

    let last = segments.last()?;
    if last.contains('.') {
        Some(segments.join("/"))
    } else {
        Some(String::from("index.html"))
    }
}

/// Percent-decodes one path segment, or `None` when it is not UTF-8 or a `%`
/// does not start two hex digits.
fn decode(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut rest = bytes;
    while let Some((&byte, tail)) = rest.split_first() {
        if byte == b'%' {
            let hex = std::str::from_utf8(tail.get(..2)?).ok()?;
            decoded.push(u8::from_str_radix(hex, 16).ok()?);
            rest = tail.get(2..)?;
        } else {
            decoded.push(byte);
            rest = tail;
        }
    }
    String::from_utf8(decoded).ok()
}

/// Whether the request's `If-None-Match` list names the `ETag`, by the weak
/// comparison RFC 9110 gives it.
fn revalidated(request: &Request, etag: &str) -> bool {
    request
        .headers()
        .get(IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| {
            value.split(',').any(|candidate| {
                let candidate = candidate.trim();
                let candidate = candidate.strip_prefix("W/").unwrap_or(candidate);
                candidate == "*" || candidate.trim_matches('"') == etag
            })
        })
}

/// The content type, with the UTF-8 charset on the types that are text.
fn content_type(mimetype: &str) -> String {
    let text = mimetype.starts_with("text/")
        || matches!(
            mimetype,
            "application/javascript"
                | "application/json"
                | "application/manifest+json"
                | "image/svg+xml"
        );
    if text {
        format!("{mimetype}; charset=utf-8")
    } else {
        mimetype.to_string()
    }
}
