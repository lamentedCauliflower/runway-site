//! The account seam: sign-up answers the same for a known and an unknown
//! address, the verification mail's link makes the User Verified, resend issues
//! a fresh link, and a password is counted in code points after NFC.

mod harness;

use std::time::Duration;

use harness::mail::verification_token;
use harness::{Api, TestEnv, client, fresh_env};
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

const PASSWORD: &str = "correct horse battery staple";

async fn post_json(api: &Api, path: &str, body: Value) -> Response {
    client()
        .post(api.url(path))
        .json(&body)
        .send()
        .await
        .unwrap_or_else(|err| panic!("POST {path}: {err}"))
}

async fn sign_up(api: &Api, email: &str, password: &str) -> Response {
    post_json(
        api,
        "/api/sign-up",
        json!({ "email": email, "display_name": "Ada", "password": password }),
    )
    .await
}

async fn body(response: Response) -> (StatusCode, String) {
    let status = response.status();
    let text = response.text().await.expect("a response body");
    (status, text)
}

async fn pool(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

async fn verified(env: &TestEnv, email: &str) -> bool {
    let pool = pool(env).await;
    let found: bool = sqlx::query_scalar(
        "SELECT EXISTS (
           SELECT 1 FROM site_user_verified v
             JOIN site_user u ON u.id = v.user_id
            WHERE lower(u.email COLLATE \"C\") = lower($1::text COLLATE \"C\")
         )",
    )
    .bind(email)
    .fetch_one(&pool)
    .await
    .expect("read site_user_verified");
    pool.close().await;
    found
}

async fn user_count(env: &TestEnv) -> i64 {
    let pool = pool(env).await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM site_user")
        .fetch_one(&pool)
        .await
        .expect("count Users");
    pool.close().await;
    count
}

#[tokio::test]
async fn sign_up_mails_a_link_that_makes_the_user_verified() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let (status, _) = body(sign_up(&api, "ada@example.com", PASSWORD).await).await;
    assert_eq!(status, StatusCode::ACCEPTED);
    assert!(!verified(&env, "ada@example.com").await);

    let mail = api
        .mail()
        .wait_for("ada@example.com", Duration::from_secs(10))
        .await;
    assert!(
        mail.subject.contains("Verify"),
        "a verification mail: {}",
        mail.subject
    );
    assert!(
        mail.body
            .contains(&format!("{}/verify-email#token=", api.base_url)),
        "the link is built from the public URL: {}",
        mail.body
    );

    let token = verification_token(&mail.body);
    let (status, _) =
        body(post_json(&api, "/api/verify-email", json!({ "token": token })).await).await;
    assert_eq!(status, StatusCode::OK);
    assert!(verified(&env, "ada@example.com").await);

    // A used token is final.
    let (status, response) =
        body(post_json(&api, "/api/verify-email", json!({ "token": token })).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let error: Value = serde_json::from_str(&response).expect("a JSON error");
    assert_eq!(error["error"]["code"], "invalid_token");
}

#[tokio::test]
async fn sign_up_on_a_known_address_answers_the_same_and_mails_a_notice() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let first = body(sign_up(&api, "ada@example.com", PASSWORD).await).await;
    let second = body(sign_up(&api, "ada@example.com", PASSWORD).await).await;

    assert_eq!(first.0, second.0, "the status is the same");
    assert_eq!(first.1, second.1, "the body is the same");
    assert_eq!(user_count(&env).await, 1, "no second account is made");

    let mails = api
        .mail()
        .wait_for_count("ada@example.com", 2, Duration::from_secs(10))
        .await;
    assert!(
        mails
            .iter()
            .any(|mail| mail.subject.contains("Someone tried")),
        "the known address gets the notice: {mails:?}"
    );
    assert!(
        !verified(&env, "ada@example.com").await,
        "the notice does not verify"
    );
}

#[tokio::test]
async fn resend_answers_the_same_for_known_unknown_and_verified_and_only_the_unverified_is_mailed()
{
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    // A verified address, and an unverified one.
    for email in ["verified@example.com", "waiting@example.com"] {
        assert_eq!(
            sign_up(&api, email, PASSWORD).await.status(),
            StatusCode::ACCEPTED
        );
    }
    let mail = api
        .mail()
        .wait_for("verified@example.com", Duration::from_secs(10))
        .await;
    let token = verification_token(&mail.body);
    let (status, _) =
        body(post_json(&api, "/api/verify-email", json!({ "token": token })).await).await;
    assert_eq!(status, StatusCode::OK);

    api.mail()
        .wait_for("waiting@example.com", Duration::from_secs(10))
        .await;
    let before_waiting = api.mail().to("waiting@example.com").await.len();
    let before_verified = api.mail().to("verified@example.com").await.len();

    let unknown = body(
        post_json(
            &api,
            "/api/verify-email/resend",
            json!({ "email": "nobody@example.com" }),
        )
        .await,
    )
    .await;
    let waiting = body(
        post_json(
            &api,
            "/api/verify-email/resend",
            json!({ "email": "waiting@example.com" }),
        )
        .await,
    )
    .await;
    let verified = body(
        post_json(
            &api,
            "/api/verify-email/resend",
            json!({ "email": "verified@example.com" }),
        )
        .await,
    )
    .await;

    assert_eq!(unknown, waiting, "unknown and unverified answer the same");
    assert_eq!(waiting, verified, "unverified and verified answer the same");

    let mails = api
        .mail()
        .wait_for_count(
            "waiting@example.com",
            before_waiting + 1,
            Duration::from_secs(10),
        )
        .await;
    assert_eq!(
        mails.len(),
        before_waiting + 1,
        "the unverified address gets a fresh link"
    );
    let fresh = mails.last().expect("the fresh mail");
    let fresh_token = verification_token(&fresh.body);
    assert_ne!(fresh_token, token, "the fresh link replaces the old one");

    // Give the sender time to show it sends nothing to the other two.
    tokio::time::sleep(Duration::from_millis(600)).await;
    assert_eq!(
        api.mail().to("verified@example.com").await.len(),
        before_verified,
        "a verified address gets no mail"
    );
    assert!(
        api.mail().to("nobody@example.com").await.is_empty(),
        "an unknown address gets no mail"
    );

    // The old link stops working; the fresh one works.
    let (status, _) =
        body(post_json(&api, "/api/verify-email", json!({ "token": token })).await).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "the old link is gone"
    );
    let (status, _) =
        body(post_json(&api, "/api/verify-email", json!({ "token": fresh_token })).await).await;
    assert_eq!(status, StatusCode::OK, "the fresh link works");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_resends_all_answer_the_same_and_leave_a_working_link() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let email = "busy@example.com";

    assert_eq!(
        sign_up(&api, email, PASSWORD).await.status(),
        StatusCode::ACCEPTED
    );
    api.mail().wait_for(email, Duration::from_secs(10)).await;

    let mut resends = Vec::new();
    for _ in 0..24 {
        let url = api.url("/api/verify-email/resend");
        resends.push(tokio::spawn(async move {
            client()
                .post(url)
                .json(&json!({ "email": email }))
                .send()
                .await
                .expect("POST /api/verify-email/resend")
                .status()
        }));
    }
    for resend in resends {
        assert_eq!(
            resend.await.expect("a resend task"),
            StatusCode::ACCEPTED,
            "an overlapping resend answers like the others"
        );
    }

    // The link that is left is the one a User can still follow; its token is
    // only in the mail, so match the stored hash against the captured mails.
    let pool = pool(&env).await;
    let stored: String = sqlx::query_scalar(
        "SELECT encode(l.token_hash, 'hex')
           FROM email_verification_link l
           JOIN site_user u ON u.id = l.user_id
          WHERE lower(u.email COLLATE \"C\") = lower($1::text COLLATE \"C\")",
    )
    .bind(email)
    .fetch_one(&pool)
    .await
    .expect("read the link that is left");
    pool.close().await;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    let token = loop {
        if let Some(token) = api
            .mail()
            .to(email)
            .await
            .into_iter()
            .map(|mail| verification_token(&mail.body))
            .find(|token| hex::encode(Sha256::digest(token.as_bytes())) == stored)
        {
            break token;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "the sink got no mail for the link that is left"
        );
        tokio::time::sleep(Duration::from_millis(50)).await;
    };

    let (status, _) =
        body(post_json(&api, "/api/verify-email", json!({ "token": token })).await).await;
    assert_eq!(status, StatusCode::OK, "the leftover link still verifies");
    assert!(verified(&env, email).await);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_verification_and_a_resend_at_the_same_moment_never_fail() {
    // Following a link and asking for a fresh one touch the same link and User
    // rows; whichever order they land in, each answers as it does alone, never
    // with a deadlock's 500.
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    for round in 0..24 {
        let email = format!("race-{round}@example.com");
        assert_eq!(
            sign_up(&api, &email, PASSWORD).await.status(),
            StatusCode::ACCEPTED
        );
        let mail = api.mail().wait_for(&email, Duration::from_secs(10)).await;
        let token = verification_token(&mail.body);

        let verify_url = api.url("/api/verify-email");
        let resend_url = api.url("/api/verify-email/resend");
        let resend_email = email.clone();
        let (verify, resend) = tokio::join!(
            tokio::spawn(async move {
                client()
                    .post(verify_url)
                    .json(&json!({ "token": token }))
                    .send()
                    .await
                    .expect("POST /api/verify-email")
                    .status()
            }),
            tokio::spawn(async move {
                client()
                    .post(resend_url)
                    .json(&json!({ "email": resend_email }))
                    .send()
                    .await
                    .expect("POST /api/verify-email/resend")
                    .status()
            }),
        );
        let verify = verify.expect("the verify task");
        let resend = resend.expect("the resend task");

        assert!(
            matches!(verify, StatusCode::OK | StatusCode::UNPROCESSABLE_ENTITY),
            "a verification overlapping a resend answers 200 or 422, not {verify}"
        );
        assert_eq!(
            resend,
            StatusCode::ACCEPTED,
            "a resend overlapping a verification answers 202"
        );
    }
}

#[tokio::test]
async fn an_expired_token_fails() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    assert_eq!(
        sign_up(&api, "ada@example.com", PASSWORD).await.status(),
        StatusCode::ACCEPTED
    );
    // The app never issues an expired link, so the test writes one the way an
    // old deployment could have left it.
    let token = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let hash = Sha256::digest(token.as_bytes()).to_vec();
    let pool = pool(&env).await;
    sqlx::query("DELETE FROM email_verification_link")
        .execute(&pool)
        .await
        .expect("clear the fresh link");
    sqlx::query(
        "INSERT INTO email_verification_link (token_hash, user_id, created_at, expires_at)
         SELECT $1, id, now() - interval '2 days', now() - interval '1 day'
           FROM site_user",
    )
    .bind(hash)
    .execute(&pool)
    .await
    .expect("insert an expired link");
    pool.close().await;

    let (status, response) =
        body(post_json(&api, "/api/verify-email", json!({ "token": token })).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let error: Value = serde_json::from_str(&response).expect("a JSON error");
    assert_eq!(error["error"]["code"], "invalid_token");
    assert!(!verified(&env, "ada@example.com").await);
}

#[tokio::test]
async fn an_unknown_token_fails() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let (status, response) =
        body(post_json(&api, "/api/verify-email", json!({ "token": "deadbeef" })).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let error: Value = serde_json::from_str(&response).expect("a JSON error");
    assert_eq!(error["error"]["code"], "invalid_token");
}

#[tokio::test]
async fn passwords_are_counted_in_code_points_after_nfc() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    // 14 code points are refused, with the reason and the guidance.
    let (status, response) = body(sign_up(&api, "short@example.com", &"a".repeat(14)).await).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    let error: Value = serde_json::from_str(&response).expect("a JSON error");
    assert_eq!(error["error"]["code"], "password_too_short");
    assert!(
        error["error"]["guidance"]
            .as_str()
            .is_some_and(|guidance| guidance.contains("password manager")),
        "the refusal carries the guidance: {error}"
    );

    // 15 code points are accepted. (Fifteen "a"s are refused: they are on
    // the blocklist, which the passwords tests cover.)
    assert_eq!(
        sign_up(&api, "fifteen@example.com", "Zt4!wQ8#nL2@vR6")
            .await
            .status(),
        StatusCode::ACCEPTED
    );

    // 15 before NFC but 14 after: "e" and its combining acute are one after
    // NFC, so the password is refused.
    let before_only = format!("{}e\u{301}", "a".repeat(13));
    assert_eq!(before_only.chars().count(), 15);
    let (status, _) = body(sign_up(&api, "before@example.com", &before_only).await).await;
    assert_eq!(
        status,
        StatusCode::UNPROCESSABLE_ENTITY,
        "counted after NFC"
    );

    // 14 plain code points plus the decomposed pair is 15 after NFC.
    let after_only = format!("{}e\u{301}", "a".repeat(14));
    assert_eq!(after_only.chars().count(), 16);
    assert_eq!(
        sign_up(&api, "after@example.com", &after_only)
            .await
            .status(),
        StatusCode::ACCEPTED
    );

    // 64 characters and non-ASCII passwords work.
    assert_eq!(
        sign_up(&api, "long@example.com", &"p".repeat(64))
            .await
            .status(),
        StatusCode::ACCEPTED
    );
    assert_eq!(
        sign_up(&api, "unicode@example.com", "pässwörd-üñïçødé-kühe")
            .await
            .status(),
        StatusCode::ACCEPTED
    );
}

#[tokio::test]
async fn a_failed_mail_is_retried_and_then_sent() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    // The relay refuses the first connection, as an outage would.
    api.mail().refuse_next(1);
    assert_eq!(
        sign_up(&api, "retry@example.com", PASSWORD).await.status(),
        StatusCode::ACCEPTED
    );

    let mail = api
        .mail()
        .wait_for("retry@example.com", Duration::from_secs(20))
        .await;
    assert!(mail.body.contains("#token="), "the retried mail arrives");
}

#[tokio::test]
async fn only_the_hash_of_a_token_reaches_the_link_table() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    assert_eq!(
        sign_up(&api, "ada@example.com", PASSWORD).await.status(),
        StatusCode::ACCEPTED
    );
    let mail = api
        .mail()
        .wait_for("ada@example.com", Duration::from_secs(10))
        .await;
    let token = verification_token(&mail.body);
    let expected = hex::encode(Sha256::digest(token.as_bytes()));

    let pool = pool(&env).await;
    let stored: String =
        sqlx::query_scalar("SELECT encode(token_hash, 'hex') FROM email_verification_link")
            .fetch_one(&pool)
            .await
            .expect("read the link's token hash");
    let leaked: bool = sqlx::query_scalar(
        "SELECT EXISTS (SELECT 1 FROM email_verification_link WHERE encode(token_hash, 'hex') = $1)",
    )
    .bind(&token)
    .fetch_one(&pool)
    .await
    .expect("look for the token itself");
    pool.close().await;

    assert_eq!(stored, expected, "the stored hash is the token's sha256");
    assert!(!leaked, "the token itself is not stored");
}

#[tokio::test]
async fn the_openapi_document_covers_the_account_paths() {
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

    for path in [
        "/api/sign-up",
        "/api/verify-email",
        "/api/verify-email/resend",
    ] {
        assert!(
            document["paths"].get(path).is_some(),
            "the document covers {path}: {}",
            document["paths"]
        );
    }
    for schema in ["SignUpRequest", "VerifyEmailRequest", "ResendRequest"] {
        assert!(
            document["components"]["schemas"].get(schema).is_some(),
            "the document has {schema}"
        );
    }
}
