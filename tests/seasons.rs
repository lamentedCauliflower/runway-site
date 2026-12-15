//! The Season filter's values, against a fake Catalogue API: the Seasons pass
//! through in the Catalogue API's order, and its failure and timeout become
//! 502 and 504.

mod harness;

use harness::catalogue::{FakeCatalogue, season};
use harness::{Api, SignedInUser, api_with_catalogue, client, fresh_env, signed_in_user};
use reqwest::StatusCode;
use serde_json::Value;

async fn seasons(user: &SignedInUser, api: &Api) -> Value {
    let response = user
        .client
        .get(api.url("/api/seasons"))
        .send()
        .await
        .expect("GET /api/seasons");
    assert_eq!(response.status(), StatusCode::OK, "GET /api/seasons");
    response.json().await.expect("the Seasons' JSON")
}

#[tokio::test]
async fn the_seasons_pass_through_newest_first() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_seasons(vec![
        season(2026, "fall_winter"),
        season(2026, "spring_summer"),
        season(2025, "cruise"),
    ]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let page = seasons(&user, &api).await;
    let items = page["items"].as_array().expect("the Seasons");
    assert_eq!(items.len(), 3);
    assert_eq!(items[0]["year"], 2026);
    assert_eq!(items[0]["term"], "fall_winter");
    assert_eq!(items[1]["term"], "spring_summer");
    assert_eq!(items[2]["year"], 2025);
    assert!(page["next_cursor"].is_null(), "the Seasons are never paged");
    assert_eq!(catalogue.requests()[0].path, "/v1/seasons");
}

#[tokio::test]
async fn a_failed_call_answers_502_and_a_timeout_504() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    catalogue.fail();
    let response = user
        .client
        .get(api.url("/api/seasons"))
        .send()
        .await
        .expect("GET /api/seasons");
    assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
    let body: Value = response.json().await.expect("a JSON error body");
    assert_eq!(body["error"]["code"], "catalogue_failure");

    let hanging = FakeCatalogue::start().await;
    hanging.hang();
    let api = api_with_catalogue(&env, &hanging).await;
    let response = user
        .client
        .get(api.url("/api/seasons"))
        .send()
        .await
        .expect("GET /api/seasons");
    assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
    let body: Value = response.json().await.expect("a JSON error body");
    assert_eq!(body["error"]["code"], "catalogue_timeout");
}

#[tokio::test]
async fn the_seasons_need_a_session_and_are_in_the_openapi_description() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;

    let response = client()
        .get(api.url("/api/seasons"))
        .send()
        .await
        .expect("a signed-out request");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);

    let response = client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json");
    let document: Value = response.json().await.expect("the document");
    assert!(document["paths"]["/api/seasons"].is_object());
    assert!(document["components"]["schemas"]["SeasonList"]["properties"]["items"].is_object());
}
