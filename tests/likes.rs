//! Likes against a fake Catalogue API: making and removing a Like, listing the
//! User's Likes newest first by cursor, and leaving out an Image the Catalogue
//! API reports as `missing` without losing its row.

mod harness;

use harness::catalogue::{FakeCatalogue, image};
use harness::{
    Api, SignedInUser, TestEnv, api_with_catalogue, client, fresh_env, sign_up_verify_sign_in,
    signed_in_user,
};
use reqwest::StatusCode;
use serde_json::Value;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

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

async fn pool(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

async fn user_id(pool: &PgPool, email: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM site_user WHERE email = $1")
        .bind(email)
        .fetch_one(pool)
        .await
        .expect("the User's id")
}

async fn like_at(pool: &PgPool, user: i64, image: i64, liked_at: &str) {
    sqlx::query(
        "INSERT INTO image_like (user_id, image_id, liked_at)
         VALUES ($1, $2, $3::timestamptz)",
    )
    .bind(user)
    .bind(image)
    .bind(liked_at)
    .execute(pool)
    .await
    .expect("seed a Like at a known time");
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
    assert_eq!(
        image_ids(&get_likes(&user, &api, "").await),
        Vec::<i64>::new()
    );
}

#[tokio::test]
async fn the_likes_list_is_newest_first_and_pages_by_cursor() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1), image(2), image(3), image(4), image(5)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let pool = pool(&env).await;
    let id = user_id(&pool, &user.email).await;
    for (image, liked_at) in [
        (1, "2026-01-01 09:00:00+00"),
        (2, "2026-01-02 09:00:00+00"),
        (3, "2026-01-03 09:00:00+00"),
        (4, "2026-01-04 09:00:00+00"),
        (5, "2026-01-05 09:00:00+00"),
    ] {
        like_at(&pool, id, image, liked_at).await;
    }
    pool.close().await;

    let first = get_likes(&user, &api, "?limit=2").await;
    assert_eq!(image_ids(&first), vec![5, 4], "newest first");
    let cursor = first["next_cursor"].as_str().expect("a next cursor");

    let second = get_likes(&user, &api, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(image_ids(&second), vec![3, 2]);
    let cursor = second["next_cursor"].as_str().expect("a next cursor");

    let third = get_likes(&user, &api, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(image_ids(&third), vec![1]);
    assert!(third["next_cursor"].is_null(), "the last page ends");
}

#[tokio::test]
async fn a_missing_image_is_left_out_but_its_like_keeps_the_cursor_going() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1), image(3)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let pool = pool(&env).await;
    let id = user_id(&pool, &user.email).await;
    for (image, liked_at) in [
        (1, "2026-01-01 09:00:00+00"),
        (2, "2026-01-02 09:00:00+00"),
        (3, "2026-01-03 09:00:00+00"),
    ] {
        like_at(&pool, id, image, liked_at).await;
    }
    pool.close().await;

    let first = get_likes(&user, &api, "?limit=2").await;
    assert_eq!(image_ids(&first), vec![3], "the missing Image is left out");
    let cursor = first["next_cursor"]
        .as_str()
        .expect("the missing row still gives a cursor");

    let second = get_likes(&user, &api, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(
        image_ids(&second),
        vec![1],
        "the next page continues past it"
    );

    catalogue.set_images(vec![image(1), image(2), image(3)]);
    let back = get_likes(&user, &api, "?limit=100").await;
    assert_eq!(
        image_ids(&back),
        vec![3, 2, 1],
        "the unhidden Image is back"
    );
}

#[tokio::test]
async fn likes_are_per_user_and_a_malformed_cursor_is_400() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1), image(2), image(3)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let ada = signed_in_user(&api).await;
    let grace = sign_up_verify_sign_in(
        &api,
        "grace@example.com",
        "Grace",
        "correct horse battery staple",
    )
    .await;

    let pool = pool(&env).await;
    let ada_id = user_id(&pool, &ada.email).await;
    let grace_id = user_id(&pool, &grace.email).await;
    like_at(&pool, ada_id, 1, "2026-01-01 09:00:00+00").await;
    like_at(&pool, ada_id, 2, "2026-01-02 09:00:00+00").await;
    like_at(&pool, grace_id, 3, "2026-01-03 09:00:00+00").await;
    pool.close().await;

    assert_eq!(
        image_ids(&get_likes(&ada, &api, "").await),
        vec![2, 1],
        "only Ada's Likes"
    );
    assert_eq!(
        image_ids(&get_likes(&grace, &api, "").await),
        vec![3],
        "only Grace's Likes"
    );

    let response = ada
        .client
        .get(api.url("/api/likes?cursor=not-a-cursor"))
        .send()
        .await
        .expect("GET /api/likes with a bad cursor");
    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body: Value = response.json().await.expect("a JSON error body");
    assert_eq!(body["error"]["code"], "invalid_cursor");

    let outside = hex::encode(br#"{"t":9223372036854775807,"i":1}"#);
    let response = ada
        .client
        .get(api.url(&format!("/api/likes?cursor={outside}")))
        .send()
        .await
        .expect("GET /api/likes with a cursor outside the database's range");
    assert_eq!(
        response.status(),
        StatusCode::BAD_REQUEST,
        "a cursor outside the database's range is malformed"
    );
}

#[tokio::test]
async fn the_openapi_description_names_liking_and_the_likes_list() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;

    let response = client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json");
    let document: Value = response.json().await.expect("the document");
    let like = &document["paths"]["/api/images/{id}/like"];
    assert!(like["put"].is_object(), "PUT a Like is described");
    assert!(like["delete"].is_object(), "DELETE a Like is described");
    assert!(
        document["paths"]["/api/likes"]["get"].is_object(),
        "GET the Likes list is described"
    );
}
