//! The walking skeleton's HTTP seam: the `OpenAPI` document and the account
//! paths are public, every other `/api` path is 401 with a JSON error, and paths
//! outside `/api` fall through to the UI, which `tests/ui.rs` owns. Also the
//! start-up settings and migrations.

mod harness;

use harness::{Api, Process, client, fresh_env, migration_state, start_output};
use reqwest::StatusCode;
use serde_json::Value;

#[tokio::test]
async fn the_openapi_document_parses_without_sign_in() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let response = client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json");
    assert_eq!(response.status(), StatusCode::OK);
    assert!(
        response
            .headers()
            .get(reqwest::header::HeaderName::from_static(
                "content-security-policy"
            ))
            .is_none(),
        "an API response carries no CSP"
    );
    let text = response.text().await.expect("the document");
    oas3::from_json(&text).expect("the document parses as OpenAPI 3");
    let document: Value = serde_json::from_str(&text).expect("the document is JSON");
    assert!(
        document["openapi"]
            .as_str()
            .is_some_and(|version| version.starts_with("3.")),
        "the document names OpenAPI 3: {}",
        document["openapi"]
    );
}

#[tokio::test]
async fn any_other_api_path_answers_401_with_a_json_error() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    for (method, path) in [
        ("GET", "/api"),
        ("GET", "/api/"),
        ("GET", "/api/images"),
        ("GET", "/api/me"),
        ("POST", "/api/sign-out"),
    ] {
        let response = client()
            .request(method.parse().expect("an HTTP method"), api.url(path))
            .send()
            .await
            .expect("a request under /api");
        assert_eq!(
            response.status(),
            StatusCode::UNAUTHORIZED,
            "{method} {path}"
        );
        assert!(
            response
                .headers()
                .get(reqwest::header::HeaderName::from_static(
                    "content-security-policy"
                ))
                .is_none(),
            "{method} {path}: an API response carries no CSP"
        );
        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .expect("a content type")
            .to_str()
            .expect("a content type")
            .to_string();
        assert!(
            content_type.starts_with("application/json"),
            "{method} {path}: {content_type}"
        );
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "unauthorized", "{method} {path}");
    }
}

#[tokio::test]
async fn a_setting_it_cannot_parse_exits_non_zero_and_names_it() {
    let env = fresh_env().await;
    let output = start_output(&env, &[("RUNWAY_SITE_LISTEN", "not-an-address")]).await;

    assert!(!output.status.success(), "the start exits non-zero");
    let written = format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        written.contains("RUNWAY_SITE_LISTEN"),
        "the failure names the setting: {written}"
    );
}

#[tokio::test]
async fn migrations_apply_at_start_and_again_without_change() {
    let env = fresh_env().await;

    let first = Process::start(&env).await;
    let first_status = first.sigterm().await;
    assert!(first_status.success(), "SIGTERM stops it cleanly");
    let before = migration_state(&env).await;
    assert!(
        before.split(';').count() >= 7,
        "the first start applied every migration: {before}"
    );

    let second = Process::start(&env).await;
    assert!(second.sigterm().await.success(), "the second stop is clean");
    let after = migration_state(&env).await;
    assert_eq!(before, after, "the second start changed no migration row");
}
