//! The password reset seam: the mailed link replaces the password, ends the
//! User's sessions, works once and for an hour, and the new password passes the
//! policy sign-up applies. A request answers the same for every address, and
//! only an address with an account is mailed.

mod harness;

use std::time::Duration;

use harness::mail::link_token;
use harness::{Api, TestEnv, client, fresh_env, sign_up_verify_sign_in};
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

const OLD_PASSWORD: &str = "correct horse battery staple";
const NEW_PASSWORD: &str = "zq7Xv!mN2pLw#8RtY";
const LISTED_PASSWORD: &str = "password1234567";

async fn post_json(api: &Api, path: &str, body: Value) -> Response {
    client()
        .post(api.url(path))
        .json(&body)
        .send()
        .await
        .unwrap_or_else(|err| panic!("POST {path}: {err}"))
}

async fn body(response: Response) -> (StatusCode, String) {
    let status = response.status();
    let text = response.text().await.expect("a response body");
    (status, text)
}

async fn request_reset(api: &Api, email: &str) -> (StatusCode, String) {
    body(post_json(api, "/api/password-reset", json!({ "email": email })).await).await
}

async fn confirm(api: &Api, token: &str, password: &str) -> (StatusCode, String) {
    body(
        post_json(
            api,
            "/api/password-reset/confirm",
            json!({ "token": token, "new_password": password }),
        )
        .await,
    )
    .await
}

async fn sign_in(api: &Api, email: &str, password: &str) -> StatusCode {
    post_json(
        api,
        "/api/sign-in",
        json!({ "email": email, "password": password }),
    )
    .await
    .status()
}

async fn pool(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

fn parsed(response_body: &str) -> Value {
    serde_json::from_str(response_body).expect("a JSON body")
}

/// The token in the newest reset mail to `email`, waiting until `count` mails
/// have arrived.
async fn mailed_reset_token(api: &Api, email: &str, count: usize) -> String {
    let mails = api
        .mail()
        .wait_for_count(email, count, Duration::from_secs(10))
        .await;
    link_token(&mails.last().expect("the newest mail").body)
}

#[tokio::test]
async fn the_mailed_link_replaces_the_password_and_ends_the_sessions() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "ada@example.com";

    let signed_in = sign_up_verify_sign_in(&api, email, "Ada", OLD_PASSWORD).await;

    let (status, _) = request_reset(&api, email).await;
    assert_eq!(status, StatusCode::ACCEPTED);

    // The verification mail, then the reset mail.
    let mails = api
        .mail()
        .wait_for_count(email, 2, Duration::from_secs(10))
        .await;
    let reset = mails.last().expect("the reset mail");
    assert!(
        reset.subject.contains("Reset"),
        "a reset mail: {}",
        reset.subject
    );
    assert!(
        reset
            .body
            .contains(&format!("{}/reset-password#token=", api.base_url)),
        "the link is built from the public URL: {}",
        reset.body
    );
    let token = link_token(&reset.body);

    let (status, _) = confirm(&api, &token, NEW_PASSWORD).await;
    assert_eq!(status, StatusCode::OK);

    // The notice, so a User notices a reset they did not make.
    let mails = api
        .mail()
        .wait_for_count(email, 3, Duration::from_secs(10))
        .await;
    assert!(
        mails
            .iter()
            .any(|mail| mail.subject.contains("was changed")),
        "a notice that the password changed: {mails:?}"
    );

    // The session open before the reset is gone.
    let me = signed_in
        .client
        .get(api.url("/api/me"))
        .send()
        .await
        .expect("GET /api/me with the old session");
    assert_eq!(
        me.status(),
        StatusCode::UNAUTHORIZED,
        "the old session ended"
    );

    assert_eq!(
        sign_in(&api, email, OLD_PASSWORD).await,
        StatusCode::UNAUTHORIZED,
        "the old password fails"
    );
    assert_eq!(
        sign_in(&api, email, NEW_PASSWORD).await,
        StatusCode::OK,
        "the new password signs in"
    );

    // A token works once.
    let (status, response) = confirm(&api, &token, NEW_PASSWORD).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(parsed(&response)["error"]["code"], "invalid_token");
}

#[tokio::test]
async fn a_known_and_an_unknown_address_answer_the_same_and_only_the_known_is_mailed() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "ada@example.com";

    sign_up_verify_sign_in(&api, email, "Ada", OLD_PASSWORD).await;
    let before = api.mail().to(email).await.len();

    let known = request_reset(&api, email).await;
    let unknown = request_reset(&api, "nobody@example.com").await;
    let invalid = request_reset(&api, "not-an-address").await;
    assert_eq!(
        known, unknown,
        "a known and an unknown address answer the same"
    );
    assert_eq!(known, invalid, "an invalid address answers the same too");

    api.mail()
        .wait_for_count(email, before + 1, Duration::from_secs(10))
        .await;

    // Give the sender time to show it sends nothing to the unknown address.
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert!(
        api.mail().to("nobody@example.com").await.is_empty(),
        "an unknown address gets no mail"
    );
    assert_eq!(
        api.mail().to(email).await.len(),
        before + 1,
        "the known address gets exactly one reset mail"
    );
}

#[tokio::test]
async fn an_unknown_or_expired_token_is_refused() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "ada@example.com";

    sign_up_verify_sign_in(&api, email, "Ada", OLD_PASSWORD).await;

    let (status, response) = confirm(&api, "no such token", NEW_PASSWORD).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(parsed(&response)["error"]["code"], "invalid_token");

    let (status, _) = request_reset(&api, email).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let token = mailed_reset_token(&api, email, 2).await;

    // The link tables refuse an UPDATE, so the expired link replaces the fresh
    // one: the same token, issued two hours ago.
    let pool = pool(&env).await;
    let hash = Sha256::digest(token.as_bytes()).to_vec();
    sqlx::query("DELETE FROM password_reset_link WHERE token_hash = $1")
        .bind(&hash)
        .execute(&pool)
        .await
        .expect("delete the fresh link");
    sqlx::query(
        "INSERT INTO password_reset_link (token_hash, user_id, created_at, expires_at)
         SELECT $1, u.id, now() - interval '2 hours', now() - interval '1 hour'
           FROM site_user u
          WHERE lower(u.email COLLATE \"C\") = lower($2::text COLLATE \"C\")",
    )
    .bind(&hash)
    .bind(email)
    .execute(&pool)
    .await
    .expect("write an expired link");
    pool.close().await;

    let (status, response) = confirm(&api, &token, NEW_PASSWORD).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "an expired link");
    assert_eq!(parsed(&response)["error"]["code"], "invalid_token");
    assert_eq!(
        sign_in(&api, email, OLD_PASSWORD).await,
        StatusCode::OK,
        "an expired link changes nothing"
    );
}

#[tokio::test]
async fn a_refused_password_says_why_and_leaves_the_link_working() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "ada@example.com";

    sign_up_verify_sign_in(&api, email, "Ada", OLD_PASSWORD).await;
    assert_eq!(request_reset(&api, email).await.0, StatusCode::ACCEPTED);
    let token = mailed_reset_token(&api, email, 2).await;

    let (status, response) = confirm(&api, &token, "too short").await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let error = parsed(&response);
    assert_eq!(error["error"]["code"], "password_too_short");
    assert!(
        error["error"]["guidance"].is_string(),
        "the refusal carries the guidance: {error}"
    );

    let (status, response) = confirm(&api, &token, LISTED_PASSWORD).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let error = parsed(&response);
    assert_eq!(error["error"]["code"], "password_too_common");
    assert!(
        error["error"]["guidance"].is_string(),
        "the refusal carries the guidance: {error}"
    );

    assert_eq!(
        sign_in(&api, email, OLD_PASSWORD).await,
        StatusCode::OK,
        "a refusal changes nothing"
    );

    let (status, _) = confirm(&api, &token, NEW_PASSWORD).await;
    assert_eq!(status, StatusCode::OK, "the refused attempts left the link");
    assert_eq!(sign_in(&api, email, NEW_PASSWORD).await, StatusCode::OK);
}

#[tokio::test]
async fn a_reset_for_an_unverified_user_verifies_them() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "ada@example.com";

    // Following the mailed link proves the address, so a reset stands in for
    // the verification mail the User never followed.
    assert_eq!(
        post_json(
            &api,
            "/api/sign-up",
            json!({ "email": email, "display_name": "Ada", "password": OLD_PASSWORD }),
        )
        .await
        .status(),
        StatusCode::ACCEPTED
    );
    let verification = api.mail().wait_for(email, Duration::from_secs(10)).await;
    let verification_token = link_token(&verification.body);
    assert_eq!(
        sign_in(&api, email, OLD_PASSWORD).await,
        StatusCode::FORBIDDEN,
        "an unverified User cannot sign in yet"
    );

    assert_eq!(request_reset(&api, email).await.0, StatusCode::ACCEPTED);
    let token = mailed_reset_token(&api, email, 2).await;
    assert_eq!(confirm(&api, &token, NEW_PASSWORD).await.0, StatusCode::OK);
    assert_eq!(
        sign_in(&api, email, NEW_PASSWORD).await,
        StatusCode::OK,
        "the reset verified the address"
    );

    // The verification mail a Verified User cannot follow any more is a used
    // link, not a server fault.
    let (status, body) = body(
        post_json(
            &api,
            "/api/verify-email",
            json!({ "token": verification_token }),
        )
        .await,
    )
    .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(parsed(&body)["error"]["code"], "invalid_token");
}

#[tokio::test]
async fn the_openapi_document_covers_the_password_reset() {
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

    for path in ["/api/password-reset", "/api/password-reset/confirm"] {
        assert!(
            document["paths"].get(path).is_some(),
            "the document covers {path}: {}",
            document["paths"]
        );
    }
    for schema in [
        "PasswordResetRequest",
        "ConfirmPasswordResetRequest",
        "PasswordReset",
    ] {
        assert!(
            document["components"]["schemas"].get(schema).is_some(),
            "the document describes {schema}"
        );
    }
}
