//! Signing in, the session cookie, `GET /api/me`, signing out, and the CSRF
//! guard on unsafe methods.

mod harness;

use std::time::Duration;

use harness::mail::verification_token;
use harness::{Api, TestEnv, client, fresh_env, sign_up_verify_sign_in};
use reqwest::header::{CONTENT_TYPE, COOKIE, ORIGIN, SET_COOKIE};
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

const PASSWORD: &str = "correct horse battery staple";
const COOKIE_NAME: &str = "__Host-runway-site-session";

async fn post_json(api: &Api, path: &str, body: Value) -> Response {
    client()
        .post(api.url(path))
        .json(&body)
        .send()
        .await
        .unwrap_or_else(|err| panic!("POST {path}: {err}"))
}

async fn sign_up(api: &Api, email: &str) -> Response {
    post_json(
        api,
        "/api/sign-up",
        json!({ "email": email, "display_name": "Ada", "password": PASSWORD }),
    )
    .await
}

async fn body(response: Response) -> (StatusCode, String) {
    let status = response.status();
    let text = response.text().await.expect("a response body");
    (status, text)
}

async fn connect(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

fn cookie(response: &Response) -> String {
    response
        .headers()
        .get(SET_COOKIE)
        .expect("a Set-Cookie header")
        .to_str()
        .expect("a text cookie")
        .to_string()
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "one end-to-end sign-in, me and sign-out flow"
)]
async fn sign_up_verify_sign_in_me_sign_out_and_me_again() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "ada@example.com";

    assert_eq!(sign_up(&api, email).await.status(), StatusCode::ACCEPTED);
    let mail = api.mail().wait_for(email, Duration::from_secs(10)).await;
    let token = verification_token(&mail.body);
    assert_eq!(
        post_json(&api, "/api/verify-email", json!({ "token": token }))
            .await
            .status(),
        StatusCode::OK
    );

    let signed_in = client()
        .post(api.url("/api/sign-in"))
        .json(&json!({ "email": email, "password": PASSWORD }))
        .send()
        .await
        .expect("POST /api/sign-in");
    assert_eq!(signed_in.status(), StatusCode::OK);

    let set_cookie = cookie(&signed_in);
    let (name_value, attributes) = set_cookie.split_once(';').expect("the cookie's attributes");
    let (name, session_token) = name_value.split_once('=').expect("the cookie's value");
    assert_eq!(name, COOKIE_NAME, "the __Host- cookie name");
    assert!(
        attributes
            .split(';')
            .map(str::trim)
            .any(|attribute| attribute == "Secure"),
        "Secure: {set_cookie}"
    );
    assert!(
        attributes
            .split(';')
            .map(str::trim)
            .any(|attribute| attribute == "HttpOnly"),
        "HttpOnly: {set_cookie}"
    );
    assert!(
        attributes
            .split(';')
            .map(str::trim)
            .any(|attribute| attribute == "SameSite=Lax"),
        "SameSite=Lax: {set_cookie}"
    );
    assert!(
        attributes
            .split(';')
            .map(str::trim)
            .any(|attribute| attribute == "Path=/"),
        "Path=/: {set_cookie}"
    );
    assert!(
        attributes
            .split(';')
            .map(str::trim)
            .any(|attribute| attribute == "Max-Age=2592000"),
        "the 30-day lifetime in Max-Age: {set_cookie}"
    );

    let expected_hash = hex::encode(Sha256::digest(session_token.as_bytes()));
    let pool = connect(&env).await;
    let stored: String = sqlx::query_scalar("SELECT encode(token_hash, 'hex') FROM site_session")
        .fetch_one(&pool)
        .await
        .expect("read the session");
    let token_stored: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM site_session WHERE encode(token_hash, 'hex') = $1)",
    )
    .bind(session_token)
    .fetch_one(&pool)
    .await
    .expect("look for the token itself");
    pool.close().await;
    assert_eq!(
        stored, expected_hash,
        "the database holds the token's sha256"
    );
    assert!(!token_stored, "the database does not hold the token itself");

    let me = client()
        .get(api.url("/api/me"))
        .header(COOKIE, format!("{name}={session_token}"))
        .send()
        .await
        .expect("GET /api/me");
    assert_eq!(me.status(), StatusCode::OK);
    let me: Value = me.json().await.expect("a JSON User");
    assert_eq!(me["email"], email);
    assert_eq!(me["display_name"], "Ada");

    let signed_out = client()
        .post(api.url("/api/sign-out"))
        .header(COOKIE, format!("{name}={session_token}"))
        .send()
        .await
        .expect("POST /api/sign-out");
    assert_eq!(signed_out.status(), StatusCode::NO_CONTENT);
    assert!(
        cookie(&signed_out).contains("Max-Age=0"),
        "sign-out clears the cookie"
    );

    let me = client()
        .get(api.url("/api/me"))
        .header(COOKIE, format!("{name}={session_token}"))
        .send()
        .await
        .expect("GET /api/me after sign-out");
    assert_eq!(me.status(), StatusCode::UNAUTHORIZED);
    let error: Value = me.json().await.expect("a JSON error");
    assert_eq!(error["error"]["code"], "unauthorized");

    let db = connect(&env).await;
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM site_session")
        .fetch_one(&db)
        .await
        .expect("count sessions");
    db.close().await;
    assert_eq!(sessions, 0, "sign-out ends the session server-side");
}

#[tokio::test]
async fn an_unknown_address_and_a_wrong_password_answer_the_same() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "ada@example.com";
    let user = sign_up_verify_sign_in(&api, email, "Ada", PASSWORD).await;
    let _ = user;

    let unknown = body(
        post_json(
            &api,
            "/api/sign-in",
            json!({ "email": "nobody@example.com", "password": PASSWORD }),
        )
        .await,
    )
    .await;
    let wrong = body(
        post_json(
            &api,
            "/api/sign-in",
            json!({ "email": email, "password": "not the right password" }),
        )
        .await,
    )
    .await;

    assert_eq!(unknown.0, StatusCode::UNAUTHORIZED);
    assert_eq!(wrong.0, StatusCode::UNAUTHORIZED);
    assert_eq!(unknown.1, wrong.1, "the status and body are identical");

    let pool = connect(&env).await;
    let failures: i32 = sqlx::query_scalar(
        "SELECT f.failures
           FROM sign_in_failure f
           JOIN site_user u ON u.id = f.user_id
          WHERE lower(u.email COLLATE \"C\") = lower($1::text COLLATE \"C\")",
    )
    .bind(email)
    .fetch_one(&pool)
    .await
    .expect("read the failed count");
    pool.close().await;
    assert_eq!(failures, 1, "a failed sign-in is counted");
}

#[tokio::test]
async fn an_unverified_user_cannot_sign_in() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "unverified@example.com";
    assert_eq!(sign_up(&api, email).await.status(), StatusCode::ACCEPTED);
    api.mail().wait_for(email, Duration::from_secs(10)).await;

    let response = post_json(
        &api,
        "/api/sign-in",
        json!({ "email": email, "password": PASSWORD }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let error: Value = response.json().await.expect("a JSON error");
    assert_eq!(error["error"]["code"], "email_not_verified");
}

#[tokio::test]
async fn a_disabled_user_cannot_sign_in() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "disabled@example.com";
    let user = sign_up_verify_sign_in(&api, email, "Ada", PASSWORD).await;
    let _ = user;

    let pool = connect(&env).await;
    sqlx::query(
        "INSERT INTO site_user_disabled (user_id)
         SELECT id FROM site_user WHERE email = $1",
    )
    .bind(email)
    .execute(&pool)
    .await
    .expect("Disable the User");
    pool.close().await;

    let response = post_json(
        &api,
        "/api/sign-in",
        json!({ "email": email, "password": PASSWORD }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::FORBIDDEN);
    let error: Value = response.json().await.expect("a JSON error");
    assert_eq!(error["error"]["code"], "user_disabled");
}

#[tokio::test]
async fn a_session_past_its_lifetime_is_refused() {
    let env = fresh_env().await;
    let api = Api::start_with(&env, |settings| {
        settings.session_lifetime_seconds = 10;
    })
    .await;
    let user = sign_up_verify_sign_in(&api, "short@example.com", "Ada", PASSWORD).await;
    assert!(
        user.set_cookie
            .split(';')
            .map(str::trim)
            .any(|attribute| attribute == "Max-Age=10"),
        "the cookie's Max-Age is the configured lifetime: {}",
        user.set_cookie
    );

    let me = user
        .client
        .get(api.url("/api/me"))
        .send()
        .await
        .expect("GET /api/me while live");
    assert_eq!(me.status(), StatusCode::OK);

    tokio::time::sleep(Duration::from_secs(11)).await;
    let me = user
        .client
        .get(api.url("/api/me"))
        .send()
        .await
        .expect("GET /api/me after the lifetime");
    assert_eq!(me.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn cross_site_foreign_origin_and_form_bodies_are_refused() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let body = json!({ "email": "ada@example.com", "password": PASSWORD });

    let cross_site = client()
        .post(api.url("/api/sign-in"))
        .header("Sec-Fetch-Site", "same-site")
        .json(&body)
        .send()
        .await
        .expect("a cross-site sign-in");
    assert_eq!(cross_site.status(), StatusCode::FORBIDDEN);

    let foreign_origin = client()
        .post(api.url("/api/sign-in"))
        .header(ORIGIN, "https://evil.example")
        .json(&body)
        .send()
        .await
        .expect("a foreign-origin sign-in");
    assert_eq!(foreign_origin.status(), StatusCode::FORBIDDEN);

    let form = client()
        .post(api.url("/api/sign-in"))
        .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body("email=ada%40example.com&password=whatever")
        .send()
        .await
        .expect("a form-encoded sign-in");
    assert_eq!(form.status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // A same-origin JSON request reaches the handler: these credentials are
    // wrong, so it answers 401 rather than 403 or 415.
    let same_origin = client()
        .post(api.url("/api/sign-in"))
        .header("Sec-Fetch-Site", "same-origin")
        .header(ORIGIN, api.base_url.as_str())
        .json(&body)
        .send()
        .await
        .expect("a same-origin sign-in");
    assert_eq!(same_origin.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn the_openapi_document_covers_sessions_and_names_the_cookie() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let document: Value = client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json")
        .json()
        .await
        .expect("a JSON document");

    for path in ["/api/sign-in", "/api/sign-out", "/api/me"] {
        assert!(
            document["paths"].get(path).is_some(),
            "the document covers {path}: {}",
            document["paths"]
        );
    }
    let scheme = &document["components"]["securitySchemes"]["session"];
    assert_eq!(
        scheme["type"], "apiKey",
        "the session cookie scheme is described"
    );
    assert_eq!(scheme["name"], COOKIE_NAME, "the scheme names the cookie");
    let description = scheme["description"]
        .as_str()
        .expect("the scheme has a description");
    assert!(
        description.contains("HttpOnly"),
        "the scheme describes the cookie's attributes: {description}"
    );
}
