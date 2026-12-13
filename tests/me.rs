//! The signed-in User's own account: changing the Display name, changing the
//! password and deleting the account.

mod harness;

use std::time::Duration;

use harness::{Api, TestEnv, client, fresh_env, signed_in_user};
use reqwest::header::{COOKIE, SET_COOKIE};
use reqwest::{Method, Response, StatusCode};
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

const PASSWORD: &str = "correct horse battery staple";
const NEW_PASSWORD: &str = "quiet-harbour-wanderer-42";

async fn send(api: &Api, method: Method, path: &str, cookie: &str, body: Value) -> Response {
    client()
        .request(method, api.url(path))
        .header(COOKIE, cookie)
        .json(&body)
        .send()
        .await
        .unwrap_or_else(|err| panic!("{path}: {err}"))
}

fn cookie_from(response: &Response) -> String {
    response
        .headers()
        .get(SET_COOKIE)
        .expect("a Set-Cookie header")
        .to_str()
        .expect("a text cookie")
        .split(';')
        .next()
        .expect("the cookie's name and value")
        .to_string()
}

async fn get_me(api: &Api, cookie: &str) -> Response {
    client()
        .get(api.url("/api/me"))
        .header(COOKIE, cookie)
        .send()
        .await
        .expect("GET /api/me")
}

async fn sign_in(api: &Api, email: &str, password: &str) -> Response {
    client()
        .post(api.url("/api/sign-in"))
        .json(&json!({ "email": email, "password": password }))
        .send()
        .await
        .expect("POST /api/sign-in")
}

async fn pool(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

async fn user_id(env: &TestEnv, email: &str) -> i64 {
    let db = pool(env).await;
    let id: i64 = sqlx::query_scalar("SELECT id FROM site_user WHERE email = $1")
        .bind(email)
        .fetch_one(&db)
        .await
        .expect("read the User's id");
    db.close().await;
    id
}

#[tokio::test]
async fn renaming_the_display_name_changes_what_me_says() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;
    let cookie = session_cookie(&user);

    let response = send(
        &api,
        Method::PATCH,
        "/api/me",
        &cookie,
        json!({ "display_name": "Grace Hopper" }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let renamed: Value = response.json().await.expect("the renamed User");
    assert_eq!(renamed["display_name"], "Grace Hopper");

    let me = get_me(&api, &cookie).await;
    assert_eq!(me.status(), StatusCode::OK);
    let me: Value = me.json().await.expect("the signed-in User");
    assert_eq!(me["display_name"], "Grace Hopper");
    assert_eq!(me["email"], user.email);

    // An empty name, a name over 50 characters and one with a control
    // character are all refused by orion's display_name domain.
    let over_long = "a".repeat(51);
    for bad in ["", "   ", over_long.as_str(), "Grace\nHopper"] {
        let response = send(
            &api,
            Method::PATCH,
            "/api/me",
            &cookie,
            json!({ "display_name": bad }),
        )
        .await;
        assert_eq!(
            response.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "refused: {bad:?}"
        );
        let error: Value = response.json().await.expect("a JSON error");
        assert_eq!(error["error"]["code"], "invalid_display_name");
    }

    let me: Value = get_me(&api, &cookie)
        .await
        .json()
        .await
        .expect("the signed-in User");
    assert_eq!(
        me["display_name"], "Grace Hopper",
        "a refusal changes nothing"
    );
}

fn session_cookie(user: &harness::SignedInUser) -> String {
    user.set_cookie
        .split(';')
        .next()
        .expect("the cookie's name and value")
        .to_string()
}

#[tokio::test]
async fn a_password_change_with_the_wrong_current_password_changes_nothing() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;
    let cookie = session_cookie(&user);

    let response = send(
        &api,
        Method::PUT,
        "/api/me/password",
        &cookie,
        json!({ "current_password": "not the right password", "new_password": NEW_PASSWORD }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let error: Value = response.json().await.expect("a JSON error");
    assert_eq!(error["error"]["code"], "wrong_password");

    // The old password still signs in, and the session is still live.
    assert_eq!(
        sign_in(&api, &user.email, PASSWORD).await.status(),
        StatusCode::OK
    );
    assert_eq!(get_me(&api, &cookie).await.status(), StatusCode::OK);

    // A new password that breaks the policy is refused too, with its reason.
    for (new, code) in [
        ("short", "password_too_short"),
        ("passwordpassword", "password_too_common"),
    ] {
        let response = send(
            &api,
            Method::PUT,
            "/api/me/password",
            &cookie,
            json!({ "current_password": PASSWORD, "new_password": new }),
        )
        .await;
        assert_eq!(
            response.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "refused: {new}"
        );
        let error: Value = response.json().await.expect("a JSON error");
        assert_eq!(error["error"]["code"], code, "the reason for {new}");
    }
    assert_eq!(
        sign_in(&api, &user.email, PASSWORD).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn changing_the_password_ends_the_other_sessions_and_mails_a_notice() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;
    let first = session_cookie(&user);

    // A second browser signs in with the same password.
    let second_response = sign_in(&api, &user.email, PASSWORD).await;
    assert_eq!(second_response.status(), StatusCode::OK);
    let second = cookie_from(&second_response);
    assert_eq!(get_me(&api, &second).await.status(), StatusCode::OK);

    let response = send(
        &api,
        Method::PUT,
        "/api/me/password",
        &first,
        json!({ "current_password": PASSWORD, "new_password": NEW_PASSWORD }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::OK);
    let fresh = cookie_from(&response);
    assert_ne!(fresh, first, "the current browser gets a fresh session");

    // The current browser still works with its fresh session; the session it
    // held and the other browser are both gone.
    assert_eq!(get_me(&api, &fresh).await.status(), StatusCode::OK);
    assert_eq!(
        get_me(&api, &first).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        get_me(&api, &second).await.status(),
        StatusCode::UNAUTHORIZED
    );

    // One session is left: the fresh one for this browser.
    let db = pool(&env).await;
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM site_session")
        .fetch_one(&db)
        .await
        .expect("count sessions");
    db.close().await;
    assert_eq!(sessions, 1);

    // The old password no longer signs in; the new one does.
    assert_eq!(
        sign_in(&api, &user.email, PASSWORD).await.status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        sign_in(&api, &user.email, NEW_PASSWORD).await.status(),
        StatusCode::OK
    );

    // The User gets a notice that the password changed.
    let mail = api
        .mail()
        .wait_for_count(&user.email, 2, Duration::from_secs(10))
        .await;
    let notice = mail.last().expect("the notice mail");
    assert!(
        notice.subject.to_lowercase().contains("password"),
        "a password-change notice: {}",
        notice.subject
    );
    assert!(
        notice.body.contains("password"),
        "the notice says the password changed: {}",
        notice.body
    );
}

#[tokio::test]
async fn deleting_the_account_with_the_wrong_password_changes_nothing() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;
    let cookie = session_cookie(&user);
    let id = user_id(&env, &user.email).await;

    let db = pool(&env).await;
    sqlx::query("INSERT INTO image_like (user_id, image_id) VALUES ($1, 1)")
        .bind(id)
        .execute(&db)
        .await
        .expect("add a Like");
    let board: i64 = sqlx::query_scalar(
        "INSERT INTO board (user_id, name) VALUES ($1, 'Favourites') RETURNING id",
    )
    .bind(id)
    .fetch_one(&db)
    .await
    .expect("add a Board");
    sqlx::query("INSERT INTO save (board_id, image_id) VALUES ($1, 1)")
        .bind(board)
        .execute(&db)
        .await
        .expect("add a Save");
    db.close().await;

    let response = send(
        &api,
        Method::DELETE,
        "/api/me",
        &cookie,
        json!({ "password": "not the right password" }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    let error: Value = response.json().await.expect("a JSON error");
    assert_eq!(error["error"]["code"], "wrong_password");

    assert_eq!(get_me(&api, &cookie).await.status(), StatusCode::OK);
    let db = pool(&env).await;
    let rows: (i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM site_user),
                (SELECT count(*) FROM image_like),
                (SELECT count(*) FROM board)",
    )
    .fetch_one(&db)
    .await
    .expect("count the User's rows");
    db.close().await;
    assert_eq!(rows, (1, 1, 1), "a refusal changes nothing");
    assert_eq!(
        sign_in(&api, &user.email, PASSWORD).await.status(),
        StatusCode::OK
    );
}

#[tokio::test]
async fn deleting_the_account_deletes_the_user_and_everything_of_theirs() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;
    let user = signed_in_user(&api).await;
    let cookie = session_cookie(&user);
    let id = user_id(&env, &user.email).await;

    let db = pool(&env).await;
    sqlx::query("INSERT INTO image_like (user_id, image_id) VALUES ($1, 1)")
        .bind(id)
        .execute(&db)
        .await
        .expect("add a Like");
    let board: i64 = sqlx::query_scalar(
        "INSERT INTO board (user_id, name) VALUES ($1, 'Favourites') RETURNING id",
    )
    .bind(id)
    .fetch_one(&db)
    .await
    .expect("add a Board");
    sqlx::query("INSERT INTO save (board_id, image_id) VALUES ($1, 1)")
        .bind(board)
        .execute(&db)
        .await
        .expect("add a Save");
    db.close().await;

    let response = send(
        &api,
        Method::DELETE,
        "/api/me",
        &cookie,
        json!({ "password": PASSWORD }),
    )
    .await;
    assert_eq!(response.status(), StatusCode::NO_CONTENT);
    let cleared = response
        .headers()
        .get(SET_COOKIE)
        .expect("the deletion clears the cookie")
        .to_str()
        .expect("a text cookie");
    assert!(cleared.contains("Max-Age=0"), "cleared: {cleared}");

    assert_eq!(
        get_me(&api, &cookie).await.status(),
        StatusCode::UNAUTHORIZED
    );
    let db = pool(&env).await;
    let rows: (i64, i64, i64, i64, i64) = sqlx::query_as(
        "SELECT (SELECT count(*) FROM site_user),
                (SELECT count(*) FROM site_session),
                (SELECT count(*) FROM image_like),
                (SELECT count(*) FROM board),
                (SELECT count(*) FROM save)",
    )
    .fetch_one(&db)
    .await
    .expect("count the User's rows");
    db.close().await;
    assert_eq!(rows, (0, 0, 0, 0, 0), "nothing of the User is left");

    // The address is free again: signing up answers with a verification mail,
    // not the notice a known address gets.
    let response = client()
        .post(api.url("/api/sign-up"))
        .json(&json!({ "email": user.email, "display_name": "Grace", "password": PASSWORD }))
        .send()
        .await
        .expect("POST /api/sign-up again");
    assert_eq!(response.status(), StatusCode::ACCEPTED);
    let mail = api
        .mail()
        .wait_for_count(&user.email, 2, Duration::from_secs(10))
        .await;
    let fresh = mail.last().expect("the fresh verification mail");
    assert!(
        fresh.subject.contains("Verify"),
        "a verification mail, not a notice: {}",
        fresh.subject
    );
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

    for (path, method) in [
        ("/api/me", "patch"),
        ("/api/me", "delete"),
        ("/api/me/password", "put"),
    ] {
        assert!(
            document["paths"]
                .get(path)
                .is_some_and(|item| item.get(method).is_some()),
            "the document covers {method} {path}: {}",
            document["paths"]
        );
    }
    for schema in [
        "DisplayNameRequest",
        "ChangePasswordRequest",
        "DeleteAccountRequest",
    ] {
        assert!(
            document["components"]["schemas"].get(schema).is_some(),
            "the document has {schema}"
        );
    }
}
