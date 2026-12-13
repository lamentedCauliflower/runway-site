//! Likes against a fake Catalogue API: making and removing a Like, listing the
//! User's Likes newest first by cursor, and leaving out an Image the Catalogue
//! API reports as `missing` without losing its row.

mod harness;

use harness::catalogue::{FakeCatalogue, image};
use harness::{Api, SignedInUser, api_with_catalogue, fresh_env, signed_in_user};
use reqwest::StatusCode;
use serde_json::Value;

async fn get_likes(user: &SignedInUser, api: &Api, query: &str) -> Value {
    let response = user
        .client
        .get(api.url(&format!("/api/likes{query}")))
        .send()
        .await
        .expect("GET /api/likes");
    assert_eq!(response.status(), StatusCode::OK, "GET /api/likes{query}");
    response.json().await.expect("the Likes' JSON")
}

fn image_ids(page: &Value) -> Vec<i64> {
    page["items"]
        .as_array()
        .expect("the page's items")
        .iter()
        .map(|item| item["id"].as_i64().expect("an Image id"))
        .collect()
}

#[tokio::test]
async fn liking_twice_makes_one_like_and_unliking_twice_is_fine() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    for _ in 0..2 {
        let response = user
            .client
            .put(api.url("/api/images/1/like"))
            .send()
            .await
            .expect("PUT /api/images/1/like");
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }
    assert_eq!(image_ids(&get_likes(&user, &api, "").await), vec![1]);

    for _ in 0..2 {
        let response = user
            .client
            .delete(api.url("/api/images/1/like"))
            .send()
            .await
            .expect("DELETE /api/images/1/like");
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }
    assert!(image_ids(&get_likes(&user, &api, "").await).is_empty());
}
