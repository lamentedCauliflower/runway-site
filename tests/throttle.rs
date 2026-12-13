//! The throttle seam: each account path answers 429 with `Retry-After` past its
//! per-IP or per-address limit, `X-Forwarded-For` is believed only from a
//! trusted proxy, and repeated failed sign-ins delay their account without
//! blocking a reset.

mod harness;

use std::time::Duration;

use harness::{Api, client, fresh_env, sign_up_verify_sign_in, start_output};
use reqwest::header::RETRY_AFTER;
use reqwest::{Response, StatusCode};
use serde_json::{Value, json};

const PASSWORD: &str = "correct horse battery staple";

async fn post(api: &Api, path: &str, body: Value, forwarded_for: Option<&str>) -> Response {
    let mut request = client().post(api.url(path)).json(&body);
    if let Some(address) = forwarded_for {
        request = request.header("x-forwarded-for", address);
    }
    request
        .send()
        .await
        .unwrap_or_else(|err| panic!("POST {path}: {err}"))
}

fn retry_after(response: &Response) -> u64 {
    response
        .headers()
        .get(RETRY_AFTER)
        .expect("a throttled answer says when to retry")
        .to_str()
        .expect("Retry-After is text")
        .parse()
        .expect("Retry-After is a whole number of seconds")
}

// The request body of each path, with an address unique to (path, number) so
// the per-address limits stay out of the way.
fn body(path: &str, number: usize) -> Value {
    let email = format!("throttle-{number}@example.com");
    match path {
        "/api/sign-up" => json!({
            "email": email,
            "display_name": "Ada",
            "password": PASSWORD,
        }),
        "/api/sign-in" => json!({ "email": email, "password": "not the password" }),
        _ => json!({ "email": email }),
    }
}

#[tokio::test]
async fn each_account_path_limits_one_client_ip() {
    let env = fresh_env().await;
    let api = Api::start_with(&env, |settings| {
        settings.rate_limit_ip_requests = 2;
        settings.rate_limit_ip_seconds = 3_600;
    })
    .await;

    for (number, path) in [
        "/api/sign-up",
        "/api/sign-in",
        "/api/verify-email/resend",
        "/api/password-reset",
    ]
    .into_iter()
    .enumerate()
    {
        let address = format!("198.51.100.{}", number + 1);
        for attempt in 0..2 {
            let response = post(
                &api,
                path,
                body(path, number * 10 + attempt),
                Some(&address),
            )
            .await;
            assert_ne!(response.status(), StatusCode::TOO_MANY_REQUESTS, "{path}");
        }
        let response = post(&api, path, body(path, number * 10 + 2), Some(&address)).await;
        assert_eq!(
            response.status(),
            StatusCode::TOO_MANY_REQUESTS,
            "{path} past its per-IP limit"
        );
        assert!(retry_after(&response) >= 1, "{path} says when to retry");

        // Another client IP has its own budget.
        let other = format!("203.0.113.{}", number + 1);
        let response = post(&api, path, body(path, number * 10 + 3), Some(&other)).await;
        assert_ne!(
            response.status(),
            StatusCode::TOO_MANY_REQUESTS,
            "{path} from another IP"
        );
    }
}

#[tokio::test]
async fn each_account_path_limits_one_address() {
    let env = fresh_env().await;
    let api = Api::start_with(&env, |settings| {
        settings.rate_limit_address_requests = 2;
        settings.rate_limit_address_seconds = 3_600;
    })
    .await;

    for (number, path) in [
        "/api/sign-up",
        "/api/sign-in",
        "/api/verify-email/resend",
        "/api/password-reset",
    ]
    .into_iter()
    .enumerate()
    {
        let email = format!("shared-{number}@example.com");
        let request = |email: &str| match path {
            "/api/sign-up" => json!({
                "email": email,
                "display_name": "Ada",
                "password": PASSWORD,
            }),
            "/api/sign-in" => json!({ "email": email, "password": "not the password" }),
            _ => json!({ "email": email }),
        };

        // A different IP each time keeps the per-IP limit out of the way.
        for attempt in 0..2 {
            let address = format!("198.51.100.{}", 100 + number * 10 + attempt);
            let response = post(&api, path, request(&email), Some(&address)).await;
            assert_ne!(response.status(), StatusCode::TOO_MANY_REQUESTS, "{path}");
        }
        let address = format!("198.51.100.{}", 100 + number * 10 + 9);
        let response = post(&api, path, request(&email), Some(&address)).await;
        assert_eq!(
            response.status(),
            StatusCode::TOO_MANY_REQUESTS,
            "{path} past its per-address limit"
        );
        assert!(retry_after(&response) >= 1, "{path} says when to retry");

        // Another address has its own budget.
        let other = format!("beside-{number}@example.com");
        let response = post(&api, path, request(&other), Some(&address)).await;
        assert_ne!(
            response.status(),
            StatusCode::TOO_MANY_REQUESTS,
            "{path} for another address"
        );
    }
}

#[tokio::test]
async fn x_forwarded_for_is_believed_only_from_a_trusted_proxy() {
    let env = fresh_env().await;

    // The peer is loopback, trusted by default, so three forwarded addresses
    // are three clients and none meets the one-request limit.
    let trusted = Api::start_with(&env, |settings| {
        settings.rate_limit_ip_requests = 1;
        settings.rate_limit_ip_seconds = 3_600;
    })
    .await;
    for number in 0..3 {
        let address = format!("198.51.100.{}", number + 1);
        let response = post(
            &trusted,
            "/api/password-reset",
            json!({ "email": format!("trusted-{number}@example.com") }),
            Some(&address),
        )
        .await;
        assert_ne!(
            response.status(),
            StatusCode::TOO_MANY_REQUESTS,
            "a forwarded address from a trusted proxy"
        );
    }

    // No proxy is trusted, so the header is ignored and every request is the
    // same loopback client.
    let untrusted = Api::start_with(&env, |settings| {
        settings.rate_limit_ip_requests = 1;
        settings.rate_limit_ip_seconds = 3_600;
        settings.trusted_proxies = Vec::new();
    })
    .await;
    for number in 0..3 {
        let address = format!("203.0.113.{}", number + 1);
        let response = post(
            &untrusted,
            "/api/password-reset",
            json!({ "email": format!("untrusted-{number}@example.com") }),
            Some(&address),
        )
        .await;
        let expected = if number == 0 {
            StatusCode::ACCEPTED
        } else {
            StatusCode::TOO_MANY_REQUESTS
        };
        assert_eq!(
            response.status(),
            expected,
            "a forwarded address from an untrusted peer"
        );
    }
}

async fn sign_in(api: &Api, email: &str, password: &str) -> Response {
    post(
        api,
        "/api/sign-in",
        json!({ "email": email, "password": password }),
        None,
    )
    .await
}

#[tokio::test]
async fn failed_sign_ins_delay_the_account_and_a_success_resets_it() {
    let env = fresh_env().await;
    let api = Api::start_with(&env, |settings| {
        settings.sign_in_free_failures = 2;
        settings.sign_in_delay_ms = 1_000;
        settings.sign_in_max_delay_seconds = 60;
    })
    .await;
    let email = "ada@example.com";
    sign_up_verify_sign_in(&api, email, "Ada", PASSWORD).await;

    // The two free failures answer at once.
    for _ in 0..2 {
        assert_eq!(
            sign_in(&api, email, "wrong password").await.status(),
            StatusCode::UNAUTHORIZED
        );
    }

    // The next attempt is too soon, and the password is not read: even the
    // right one is refused.
    let response = sign_in(&api, email, PASSWORD).await;
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(retry_after(&response) >= 1);
    assert!(
        !response.headers().contains_key("set-cookie"),
        "a throttled sign-in starts no session"
    );

    // A reset still works while the account waits.
    let response = post(&api, "/api/password-reset", json!({ "email": email }), None).await;
    assert_eq!(response.status(), StatusCode::ACCEPTED);

    // Past the wait, the right password signs in and clears the count.
    tokio::time::sleep(Duration::from_millis(1_200)).await;
    assert_eq!(
        sign_in(&api, email, PASSWORD).await.status(),
        StatusCode::OK
    );

    // A failure right after the success is free again, not throttled.
    assert_eq!(
        sign_in(&api, email, "wrong password").await.status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn a_bad_throttle_setting_exits_non_zero_and_names_it() {
    let env = fresh_env().await;
    for (name, value) in [
        ("RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS", "0"),
        ("RUNWAY_SITE_RATE_LIMIT_ADDRESS_SECONDS", "0"),
        ("RUNWAY_SITE_SIGN_IN_FREE_FAILURES", "0"),
        ("RUNWAY_SITE_TRUSTED_PROXIES", "not-an-ip"),
    ] {
        let output = start_output(&env, &[(name, value)]).await;
        assert!(!output.status.success(), "{name}={value} is refused");
        let written = format!(
            "{}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(
            written.contains(name),
            "{name}={value} names the setting: {written}"
        );
    }
}
