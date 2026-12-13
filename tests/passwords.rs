//! The password blocklist seam: a common or breached password is refused at
//! sign-up with the reason and the guidance, and so is a case variant of it,
//! the User's email address or its local part, and the site's name.

mod harness;

use harness::{Api, client, fresh_env};
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};

async fn sign_up(api: &Api, email: &str, password: &str) -> Response {
    client()
        .post(api.url("/api/sign-up"))
        .json(&json!({ "email": email, "display_name": "Ada", "password": password }))
        .send()
        .await
        .unwrap_or_else(|err| panic!("POST /api/sign-up: {err}"))
}

fn parsed(response_body: &str) -> Value {
    serde_json::from_str(response_body).expect("a JSON body")
}

async fn refusal(api: &Api, password: &str) -> (StatusCode, Value) {
    let response = sign_up(api, "ada@example.com", password).await;
    let status = response.status();
    let text = response.text().await.expect("a response body");
    (status, parsed(&text))
}

fn assert_too_common(status: StatusCode, body: &Value) {
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"]["code"], "password_too_common", "{body}");
    assert!(
        body["error"]["guidance"]
            .as_str()
            .is_some_and(|guidance| guidance.contains("password manager")),
        "the refusal carries the guidance: {body}"
    );
}

#[tokio::test]
async fn a_listed_password_and_its_case_variant_are_refused_with_the_reason() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    for password in ["password1234567", "PASSWORD1234567", "PassWord1234567"] {
        let (status, body) = refusal(&api, password).await;
        assert_too_common(status, &body);
        assert!(
            body["error"]["message"]
                .as_str()
                .is_some_and(|message| message.contains("too common")),
            "the reason says the password is too common: {body}"
        );
    }
}

#[tokio::test]
async fn a_password_equal_to_the_email_address_or_its_local_part_is_refused() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    // The whole address is 15 code points, so the length alone would allow it.
    let (status, body) = refusal(&api, "ada@example.com").await;
    assert_too_common(status, &body);
    assert!(
        body["error"]["message"]
            .as_str()
            .is_some_and(|message| message.contains("email address")),
        "the reason names the email address: {body}"
    );

    // And the address's local part, as NIST asks for the username.
    let response = sign_up(
        &api,
        "a-very-long-local-part@example.com",
        "a-very-long-local-part",
    )
    .await;
    let status = response.status();
    let body = parsed(&response.text().await.expect("a response body"));
    assert_too_common(status, &body);
}

#[tokio::test]
async fn a_password_equal_to_the_site_name_is_refused() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let (status, body) = refusal(&api, "runway-site").await;
    assert_too_common(status, &body);
    assert!(
        body["error"]["message"]
            .as_str()
            .is_some_and(|message| message.contains("site's name")),
        "the reason names the site: {body}"
    );

    // Only the whole name is refused; a password that merely contains it is not.
    let response = sign_up(&api, "ada@example.com", "runway-site-runway-site").await;
    assert_eq!(response.status(), StatusCode::ACCEPTED);
}

#[tokio::test]
async fn a_long_unlisted_password_is_accepted() {
    let env = fresh_env().await;
    let api = Api::start(&env).await;

    let response = sign_up(&api, "ada@example.com", "zq7Xv!mN2pLw#8RtY").await;
    assert_eq!(response.status(), StatusCode::ACCEPTED);
}
