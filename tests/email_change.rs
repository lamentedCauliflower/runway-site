//! The email-change seam: a signed-in User asks to move their account to a new
//! address, follows the link mailed there, and the old address gets a notice. A
//! taken address answers like a free one but is mailed a notice instead of a
//! link, and another User's, an expired or a used token changes nothing.

mod harness;

use std::time::Duration;

use harness::{Api, TestEnv, client, fresh_env, sign_up_verify_sign_in, signed_in_user};
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

const PASSWORD: &str = "correct horse battery staple";

async fn body(response: Response) -> (StatusCode, String) {
    let status = response.status();
    let text = response.text().await.expect("a response body");
    (status, text)
}

fn token(body: &str) -> String {
    body.split("#token=")
        .nth(1)
        .and_then(|rest| rest.split(['\r', '\n', ' ', ')']).next())
        .expect("the mail holds an email-change link")
        .to_string()
}

async fn pool(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

async fn me(api: &Api, user: &harness::SignedInUser) -> String {
    let response = user
        .client
        .get(api.url("/api/me"))
        .send()
        .await
        .expect("GET /api/me");
    assert_eq!(response.status(), StatusCode::OK);
    let me: Value = response.json().await.expect("a JSON User");
    me["email"]
        .as_str()
        .expect("the User's email address")
        .to_string()
}

#[tokio::test]
async fn confirming_moves_the_address_and_notifies_the_old_one() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let old_email = "old@example.com";
    let new_email = "new@example.com";
    let user = sign_up_verify_sign_in(&api, old_email, "Ada", PASSWORD).await;
    let old_mails = api.mail().to(old_email).await.len();

    let requested = user
        .client
        .post(api.url("/api/me/email"))
        .json(&json!({ "email": new_email }))
        .send()
        .await
        .expect("POST /api/me/email");
    let (status, response) = body(requested).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{response}");

    let mail = api
        .mail()
        .wait_for(new_email, Duration::from_secs(10))
        .await;
    assert!(
        mail.body
            .contains(&format!("{}/confirm-email#token=", api.base_url)),
        "the link is built from the public URL: {}",
        mail.body
    );
    let token = token(&mail.body);

    let confirmed = user
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token }))
        .send()
        .await
        .expect("POST /api/me/email/confirm");
    let (status, response) = body(confirmed).await;
    assert_eq!(status, StatusCode::OK, "{response}");
    assert_eq!(me(&api, &user).await, new_email);

    let notices = api
        .mail()
        .wait_for_count(old_email, old_mails + 1, Duration::from_secs(10))
        .await;
    assert!(
        notices
            .iter()
            .any(|mail| mail.subject.to_ascii_lowercase().contains("changed")),
        "the old address gets the notice: {notices:?}"
    );

    let new_sign_in = client()
        .post(api.url("/api/sign-in"))
        .json(&json!({ "email": new_email, "password": PASSWORD }))
        .send()
        .await
        .expect("sign in with the new address");
    assert_eq!(new_sign_in.status(), StatusCode::OK);

    let old_sign_in = client()
        .post(api.url("/api/sign-in"))
        .json(&json!({ "email": old_email, "password": PASSWORD }))
        .send()
        .await
        .expect("sign in with the old address");
    assert_eq!(old_sign_in.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn a_taken_address_answers_like_a_free_one_and_gets_a_notice() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let taken_email = "taken@example.com";
    let free_email = "free@example.com";
    let owner = sign_up_verify_sign_in(&api, taken_email, "Owner", PASSWORD).await;
    let _ = owner;
    let requester = signed_in_user(&api).await;
    let taken_mails = api.mail().to(taken_email).await.len();

    let taken = requester
        .client
        .post(api.url("/api/me/email"))
        .json(&json!({ "email": taken_email }))
        .send()
        .await
        .expect("request the taken address");
    let taken = body(taken).await;
    assert_eq!(taken.0, StatusCode::ACCEPTED);

    let notices = api
        .mail()
        .wait_for_count(taken_email, taken_mails + 1, Duration::from_secs(10))
        .await;
    let notice = notices.last().expect("the notice to the taken address");
    assert!(
        notice.body.to_ascii_lowercase().contains("tried"),
        "the taken address is told someone tried: {notice:?}"
    );
    assert!(
        !notice.body.contains("#token="),
        "the notice carries no link: {notice:?}"
    );

    let free = requester
        .client
        .post(api.url("/api/me/email"))
        .json(&json!({ "email": free_email }))
        .send()
        .await
        .expect("request the free address");
    let free = body(free).await;

    assert_eq!(taken.0, free.0, "the status is the same");
    assert_eq!(taken.1, free.1, "the body is the same");
    let mail = api
        .mail()
        .wait_for(free_email, Duration::from_secs(10))
        .await;
    assert!(
        mail.body.contains("#token="),
        "the free address gets the link: {mail:?}"
    );
}

#[tokio::test]
async fn another_users_token_and_a_used_token_fail() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let alice = signed_in_user(&api).await;
    let bob = signed_in_user(&api).await;
    let new_email = "alice-new@example.com";

    assert_eq!(
        alice
            .client
            .post(api.url("/api/me/email"))
            .json(&json!({ "email": new_email }))
            .send()
            .await
            .expect("POST /api/me/email")
            .status(),
        StatusCode::ACCEPTED
    );
    let mail = api
        .mail()
        .wait_for(new_email, Duration::from_secs(10))
        .await;
    let token = token(&mail.body);

    let another = bob
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token }))
        .send()
        .await
        .expect("another User confirms");
    let (status, response) = body(another).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "another User's token is refused: {response}"
    );
    assert_eq!(me(&api, &alice).await, alice.email, "nothing changed");

    let confirmed = alice
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token }))
        .send()
        .await
        .expect("the owner confirms");
    assert_eq!(confirmed.status(), StatusCode::OK);
    assert_eq!(me(&api, &alice).await, new_email);

    let used = alice
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token }))
        .send()
        .await
        .expect("the used token is followed again");
    let (status, response) = body(used).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "a used token is refused: {response}"
    );
    assert_eq!(me(&api, &alice).await, new_email);
}

#[tokio::test]
async fn an_address_taken_meanwhile_fails_cleanly() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;
    let new_email = "meanwhile@example.com";

    assert_eq!(
        user.client
            .post(api.url("/api/me/email"))
            .json(&json!({ "email": new_email }))
            .send()
            .await
            .expect("POST /api/me/email")
            .status(),
        StatusCode::ACCEPTED
    );
    let mail = api
        .mail()
        .wait_for(new_email, Duration::from_secs(10))
        .await;
    let token = token(&mail.body);

    // Another visitor takes the address before the link is followed. A pending
    // change does not hold the address, so the sign-up works.
    let sign_up_response = client()
        .post(api.url("/api/sign-up"))
        .json(&json!({
            "email": new_email,
            "display_name": "Bea",
            "password": PASSWORD,
        }))
        .send()
        .await
        .expect("POST /api/sign-up");
    assert_eq!(sign_up_response.status(), StatusCode::ACCEPTED);

    let confirmed = user
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token }))
        .send()
        .await
        .expect("POST /api/me/email/confirm");
    let (status, response) = body(confirmed).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{response}");
    let error: Value = serde_json::from_str(&response).expect("a JSON error");
    assert_eq!(error["error"]["code"], "email_taken");
    assert_eq!(
        me(&api, &user).await,
        user.email,
        "the change leaves the old address in place"
    );
}

#[tokio::test]
async fn a_new_link_replaces_the_earlier_one() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;

    for address in ["first@example.com", "second@example.com"] {
        assert_eq!(
            user.client
                .post(api.url("/api/me/email"))
                .json(&json!({ "email": address }))
                .send()
                .await
                .expect("POST /api/me/email")
                .status(),
            StatusCode::ACCEPTED
        );
    }
    let first = api
        .mail()
        .wait_for("first@example.com", Duration::from_secs(10))
        .await;
    let second = api
        .mail()
        .wait_for("second@example.com", Duration::from_secs(10))
        .await;

    let old = user
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token(&first.body) }))
        .send()
        .await
        .expect("follow the old link");
    assert_eq!(old.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(me(&api, &user).await, user.email);

    let fresh = user
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token(&second.body) }))
        .send()
        .await
        .expect("follow the fresh link");
    assert_eq!(fresh.status(), StatusCode::OK);
    assert_eq!(me(&api, &user).await, "second@example.com");
}

#[tokio::test]
async fn an_expired_token_fails() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;
    let new_email = "expired-new@example.com";

    assert_eq!(
        user.client
            .post(api.url("/api/me/email"))
            .json(&json!({ "email": new_email }))
            .send()
            .await
            .expect("POST /api/me/email")
            .status(),
        StatusCode::ACCEPTED
    );
    let mail = api
        .mail()
        .wait_for(new_email, Duration::from_secs(10))
        .await;
    let token = token(&mail.body);
    let hash = Sha256::digest(token.as_bytes()).to_vec();

    // The app never issues an expired link, so the test writes one the way an
    // old deployment could have left it.
    let pool = pool(&env).await;
    sqlx::query(
        "DELETE FROM email_change_link
          WHERE user_id = (SELECT id FROM site_user WHERE email = $1)",
    )
    .bind(&user.email)
    .execute(&pool)
    .await
    .expect("clear the fresh link");
    sqlx::query(
        "INSERT INTO email_change_link
             (token_hash, user_id, new_email, created_at, expires_at)
         SELECT $1, id, $2, now() - interval '2 days', now() - interval '1 day'
           FROM site_user
          WHERE email = $3",
    )
    .bind(hash)
    .bind(new_email)
    .bind(&user.email)
    .execute(&pool)
    .await
    .expect("insert an expired link");
    pool.close().await;

    let confirmed = user
        .client
        .post(api.url("/api/me/email/confirm"))
        .json(&json!({ "token": token }))
        .send()
        .await
        .expect("POST /api/me/email/confirm");
    let (status, response) = body(confirmed).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "an expired token is refused: {response}"
    );
    assert_eq!(me(&api, &user).await, user.email);
}

#[tokio::test]
async fn the_openapi_document_covers_the_email_change_paths() {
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

    for path in ["/api/me/email", "/api/me/email/confirm"] {
        assert!(
            document["paths"].get(path).is_some(),
            "the document covers {path}: {}",
            document["paths"]
        );
    }
    for schema in [
        "EmailChangeRequest",
        "ConfirmEmailChangeRequest",
        "EmailChanged",
    ] {
        assert!(
            document["components"]["schemas"].get(schema).is_some(),
            "the document has {schema}"
        );
    }
}
