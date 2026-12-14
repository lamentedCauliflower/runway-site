//! The UI served at `/` from the binary, over HTTP: the files, the index
//! fallback for every page path, the `ETag` revalidation, the 404s and 405, and
//! the debug build reading `ui/` from disk on each request.

mod harness;

use std::io::{Read, Write};
use std::time::{SystemTime, UNIX_EPOCH};

use harness::{Api, client, fresh_env};
use reqwest::StatusCode;
use reqwest::header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_NONE_MATCH};

/// The file as it is on disk, which is what the debug build serves.
fn disk(path: &str) -> String {
    std::fs::read_to_string(path).expect("the UI file is in the repository")
}

/// A file written into `ui/` for one test, removed when the test ends however
/// it ends.
struct TempUiFile(String);

impl Drop for TempUiFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn header<'a>(response: &'a reqwest::Response, name: &reqwest::header::HeaderName) -> &'a str {
    response
        .headers()
        .get(name)
        .unwrap_or_else(|| panic!("the response carries {name}"))
        .to_str()
        .expect("a text header")
}

fn csp(origin: &str) -> String {
    format!(
        "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' {origin}; \
         font-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; \
         form-action 'self'; frame-ancestors 'none'"
    )
}

fn csp_header() -> reqwest::header::HeaderName {
    reqwest::header::HeaderName::from_static("content-security-policy")
}

fn assert_hardened(response: &reqwest::Response, origin: &str) {
    assert_eq!(header(response, &csp_header()), csp(origin));
    assert_eq!(
        header(
            response,
            &reqwest::header::HeaderName::from_static("x-content-type-options")
        ),
        "nosniff"
    );
    assert_eq!(
        header(
            response,
            &reqwest::header::HeaderName::from_static("referrer-policy")
        ),
        "no-referrer"
    );
}

async fn get(api: &Api, path: &str) -> reqwest::Response {
    client()
        .get(api.url(path))
        .send()
        .await
        .expect("a request outside /api")
}

#[tokio::test]
async fn every_response_outside_api_carries_the_hardening_headers() {
    let env = fresh_env().await;
    let api = Api::start_with(&env, |settings| {
        settings.catalogue_url = "https://catalogue.example.com/v1".to_string();
    })
    .await;
    let origin = "https://catalogue.example.com";

    for path in ["/", "/designers/1", "/style.css"] {
        let response = get(&api, path).await;
        assert_eq!(response.status(), StatusCode::OK, "{path}");
        assert_hardened(&response, origin);
    }

    let response = get(&api, "/").await;
    let etag = header(&response, &ETAG).to_string();
    let response = client()
        .get(api.url("/"))
        .header(IF_NONE_MATCH, &etag)
        .send()
        .await
        .expect("a revalidating request");
    assert_eq!(response.status(), StatusCode::NOT_MODIFIED);
    assert_hardened(&response, origin);

    let response = get(&api, "/missing.css").await;
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_hardened(&response, origin);

    let response = client().post(api.url("/")).send().await.expect("POST /");
    assert_eq!(response.status(), StatusCode::METHOD_NOT_ALLOWED);
    assert_hardened(&response, origin);
}

#[tokio::test]
async fn a_configured_rendition_origin_is_allowed_for_images() {
    let env = fresh_env().await;
    let api = Api::start_with(&env, |settings| {
        settings.rendition_origin = Some("https://images.runway.test:8443".to_string());
    })
    .await;

    let response = get(&api, "/").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_hardened(&response, "https://images.runway.test:8443");
}

/// One request with the raw path sent exactly as written, since a URL parser
/// would normalise `..` and an escaped dot away before it reached the server.
fn raw(api: &Api, method: &str, path: &str) -> String {
    let address = api
        .base_url
        .strip_prefix("http://")
        .expect("the harness serves plain HTTP");
    let mut stream = std::net::TcpStream::connect(address).expect("connect to the API");
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(10)))
        .expect("a read timeout");
    let request =
        format!("{method} {path} HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n");
    stream
        .write_all(request.as_bytes())
        .expect("write the request");
    // The status line and headers are enough; the connection close need not
    // arrive before the test reads.
    let mut response = Vec::new();
    let mut buffer = [0; 1024];
    while !response.windows(4).any(|window| window == b"\r\n\r\n") {
        let read = stream.read(&mut buffer).expect("read the response");
        assert!(read > 0, "the server closed before the headers");
        response.extend_from_slice(&buffer[..read]);
    }
    String::from_utf8(response).expect("a text response")
}

#[tokio::test]
async fn the_index_answers_at_the_root_and_at_every_page_path() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let index = disk("ui/index.html");

    for path in [
        "/",
        "/designers/1",
        "/verify-email",
        "/reset-password",
        "/confirm-email",
    ] {
        let response = get(&api, path).await;
        assert_eq!(response.status(), StatusCode::OK, "{path}");
        assert_eq!(
            header(&response, &CONTENT_TYPE),
            "text/html; charset=utf-8",
            "{path}"
        );
        assert_eq!(header(&response, &CACHE_CONTROL), "no-cache", "{path}");
        let etag = header(&response, &ETAG).to_string();
        assert!(
            etag.starts_with('"') && etag.ends_with('"'),
            "{path} answers a strong ETag: {etag}"
        );
        assert_eq!(response.text().await.expect("the body"), index, "{path}");
    }
}

#[tokio::test]
async fn a_file_answers_its_own_content_and_content_type() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let response = get(&api, "/style.css").await;
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(header(&response, &CONTENT_TYPE), "text/css; charset=utf-8");
    assert_eq!(header(&response, &CACHE_CONTROL), "no-cache");
    assert_eq!(
        response.text().await.expect("the body"),
        disk("ui/style.css")
    );
}

#[tokio::test]
async fn a_matching_if_none_match_answers_304_with_the_etag() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let response = get(&api, "/").await;
    let etag = header(&response, &ETAG).to_string();

    for condition in [
        etag.clone(),
        format!("W/{etag}"),
        format!("\"unrelated\", {etag}"),
        String::from("*"),
    ] {
        let response = client()
            .get(api.url("/"))
            .header(IF_NONE_MATCH, &condition)
            .send()
            .await
            .expect("a revalidating request");
        assert_eq!(
            response.status(),
            StatusCode::NOT_MODIFIED,
            "If-None-Match: {condition}"
        );
        assert_eq!(header(&response, &ETAG), etag, "{condition}");
        assert_eq!(header(&response, &CACHE_CONTROL), "no-cache", "{condition}");
        assert_eq!(
            response.bytes().await.expect("the body").len(),
            0,
            "a 304 has no body: {condition}"
        );
    }
}

#[tokio::test]
async fn a_head_answers_the_headers_without_a_body() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let response = client().head(api.url("/")).send().await.expect("HEAD /");
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(header(&response, &CONTENT_TYPE), "text/html; charset=utf-8");
    assert_eq!(
        response.bytes().await.expect("the body").len(),
        0,
        "HEAD has no body"
    );
}

#[tokio::test]
async fn a_missing_file_with_a_dot_is_404_not_the_page() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    for path in ["/missing.css", "/scripts/app.js", "/fonts/none.woff2"] {
        let response = get(&api, path).await;
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(
            response.text().await.expect("the body"),
            "",
            "{path} answers a bare 404"
        );
    }
}

// A blocking raw request needs a second runtime worker to answer it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_path_that_leaves_the_ui_is_404_even_when_escaped() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    for path in [
        "/../Cargo.toml",
        "/%2e%2e/Cargo.toml",
        "/..%2FCargo.toml",
        "/%2e%2e%2fCargo.toml",
        "/%2e%2e",
        "/styles/%2E%2E/Cargo.toml",
        "/..%5CCargo.toml",
        "/%2Fetc%2Fpasswd",
        "/./style.css",
        "/%2e/style.css",
    ] {
        let response = raw(&api, "GET", path);
        assert!(
            response.starts_with("HTTP/1.1 404"),
            "{path} answers 404: {}",
            response.lines().next().unwrap_or_default()
        );
    }
}

#[tokio::test]
async fn another_method_outside_api_is_405() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    for (method, path) in [
        ("POST", "/"),
        ("PUT", "/style.css"),
        ("DELETE", "/designers/1"),
    ] {
        let response = client()
            .request(method.parse().expect("an HTTP method"), api.url(path))
            .send()
            .await
            .expect("a request outside /api");
        assert_eq!(
            response.status(),
            StatusCode::METHOD_NOT_ALLOWED,
            "{method} {path}"
        );
        assert!(
            header(&response, &reqwest::header::ALLOW).contains("GET"),
            "{method} {path} names GET"
        );
    }
}

#[tokio::test]
async fn a_debug_build_reads_the_folder_from_disk_on_each_request() {
    if !cfg!(debug_assertions) {
        // A release build embeds the folder; the disk read is the debug build's.
        return;
    }
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let unique = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("the clock reads past the Unix epoch")
        .as_nanos();
    let name = format!("tmp-{unique}-{}.css", std::process::id());
    let file = TempUiFile(format!("ui/{name}"));
    std::fs::write(&file.0, "first").expect("write a UI file");

    let first = get(&api, &format!("/{name}")).await;
    assert_eq!(first.status(), StatusCode::OK);
    let first_etag = header(&first, &ETAG).to_string();
    assert_eq!(first.text().await.expect("the body"), "first");

    std::fs::write(&file.0, "second").expect("edit the UI file");
    let second = get(&api, &format!("/{name}")).await;
    assert_eq!(second.status(), StatusCode::OK);
    assert_ne!(
        header(&second, &ETAG),
        first_etag,
        "the ETag follows the edit"
    );
    assert_eq!(second.text().await.expect("the body"), "second");
}
