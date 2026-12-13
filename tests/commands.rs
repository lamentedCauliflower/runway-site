//! The `disable-user` and `enable-user` commands: the real binary run against
//! the test database, and what they do to a User's session, sign-in, Likes and
//! Boards.

mod harness;

use std::process::Output;

use harness::{Api, TestEnv, client, fresh_env, run_command, signed_in_user};
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

const PASSWORD: &str = "correct horse battery staple";

async fn connect(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

async fn user_id(pool: &PgPool, email: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT id FROM site_user WHERE lower(email COLLATE \"C\") = lower($1::text COLLATE \"C\")",
    )
    .bind(email)
    .fetch_one(pool)
    .await
    .expect("the User")
}

/// The User's Likes and Boards, as their counts.
async fn marks(pool: &PgPool, user_id: i64) -> (i64, i64) {
    let likes: i64 = sqlx::query_scalar("SELECT count(*) FROM image_like WHERE user_id = $1")
        .bind(user_id)
        .fetch_one(pool)
        .await
        .expect("count the Likes");
    let boards: i64 = sqlx::query_scalar("SELECT count(*) FROM board WHERE user_id = $1")
        .bind(user_id)
        .fetch_one(pool)
        .await
        .expect("count the Boards");
    (likes, boards)
}

fn written(output: &Output) -> String {
    format!(
        "{}{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    )
}

async fn sign_in(api: &Api, email: &str) -> Response {
    client()
        .post(api.url("/api/sign-in"))
        .json(&json!({ "email": email, "password": PASSWORD }))
        .send()
        .await
        .expect("POST /api/sign-in")
}

#[tokio::test]
async fn disabling_ends_the_session_and_enabling_lets_the_user_back_with_their_marks() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;

    // A Like and a Board, as the Likes and Boards tickets will write them.
    let pool = connect(&env).await;
    let id = user_id(&pool, &user.email).await;
    sqlx::query("INSERT INTO image_like (user_id, image_id) VALUES ($1, 7)")
        .bind(id)
        .execute(&pool)
        .await
        .expect("a Like");
    sqlx::query("INSERT INTO board (user_id, name) VALUES ($1, 'Linen')")
        .bind(id)
        .execute(&pool)
        .await
        .expect("a Board");
    assert_eq!(marks(&pool, id).await, (1, 1));

    let me = user
        .client
        .get(api.url("/api/me"))
        .send()
        .await
        .expect("GET /api/me");
    assert_eq!(me.status(), StatusCode::OK);

    let disabled = run_command(&env, &["disable-user", &user.email]).await;
    assert!(
        disabled.status.success(),
        "disable-user exits zero: {}",
        written(&disabled)
    );
    assert!(
        written(&disabled).contains("disabled"),
        "disable-user says what it did: {}",
        written(&disabled)
    );

    let me = user
        .client
        .get(api.url("/api/me"))
        .send()
        .await
        .expect("GET /api/me after Disable");
    assert_eq!(me.status(), StatusCode::UNAUTHORIZED, "the session ended");
    let error: Value = me.json().await.expect("a JSON error");
    assert_eq!(error["error"]["code"], "unauthorized");

    let refused = sign_in(&api, &user.email).await;
    assert_eq!(refused.status(), StatusCode::FORBIDDEN);
    let error: Value = refused.json().await.expect("a JSON error");
    assert_eq!(error["error"]["code"], "user_disabled");

    let again = run_command(&env, &["disable-user", &user.email]).await;
    assert!(
        again.status.success(),
        "Disabling twice exits zero: {}",
        written(&again)
    );
    assert!(
        written(&again).contains("already disabled"),
        "Disabling twice says so: {}",
        written(&again)
    );
    assert_eq!(
        marks(&pool, id).await,
        (1, 1),
        "Disabling keeps the Likes and Boards"
    );

    let enabled = run_command(&env, &["enable-user", &user.email]).await;
    assert!(
        enabled.status.success(),
        "enable-user exits zero: {}",
        written(&enabled)
    );
    assert!(
        written(&enabled).contains("enabled"),
        "enable-user says what it did: {}",
        written(&enabled)
    );
    assert_eq!(
        marks(&pool, id).await,
        (1, 1),
        "enabling keeps the Likes and Boards"
    );
    pool.close().await;

    let back = sign_in(&api, &user.email).await;
    assert_eq!(back.status(), StatusCode::OK, "the enabled User signs in");

    let again = run_command(&env, &["enable-user", &user.email]).await;
    assert!(
        again.status.success(),
        "enabling a User who is not Disabled exits zero: {}",
        written(&again)
    );
    assert!(
        written(&again).contains("not disabled"),
        "enabling a User who is not Disabled says so: {}",
        written(&again)
    );
}

#[tokio::test]
async fn an_unknown_address_exits_non_zero_and_names_it() {
    let env = fresh_env().await;
    // The API migrates the fresh database the commands then read.
    let _api = Api::start(&env).await;
    let email = "nobody@example.com";

    for command in ["disable-user", "enable-user"] {
        let output = run_command(&env, &[command, email]).await;
        assert!(
            !output.status.success(),
            "{command} on an unknown address exits non-zero"
        );
        assert!(
            written(&output).contains(email),
            "{command} names the unknown address: {}",
            written(&output)
        );
    }
}

#[tokio::test]
async fn help_documents_both_commands() {
    let env = fresh_env().await;
    let output = run_command(&env, &["--help"]).await;

    assert!(
        output.status.success(),
        "--help exits zero: {}",
        written(&output)
    );
    let help = written(&output);
    for command in ["disable-user", "enable-user"] {
        assert!(help.contains(command), "--help documents {command}: {help}");
    }
}
