//! Boards and Saves against a fake Catalogue API: creating, renaming and
//! deleting a Board, Saving an Image to several Boards and removing it, listing
//! a Board's Saves newest first by cursor, and another User's Board being a 404
//! everywhere.

mod harness;

use harness::catalogue::{FakeCatalogue, image};
use harness::{
    Api, SignedInUser, TestEnv, api_with_catalogue, client, fresh_env, sign_up_verify_sign_in,
    signed_in_user,
};
use reqwest::StatusCode;
use serde_json::{Value, json};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

async fn create_board(user: &SignedInUser, api: &Api, name: &str) -> Value {
    let response = user
        .client
        .post(api.url("/api/boards"))
        .json(&json!({ "name": name }))
        .send()
        .await
        .expect("POST /api/boards");
    assert_eq!(
        response.status(),
        StatusCode::CREATED,
        "create the Board {name:?}"
    );
    response.json().await.expect("the Board's JSON")
}

async fn rename_board(user: &SignedInUser, api: &Api, id: i64, name: &str) -> reqwest::Response {
    user.client
        .patch(api.url(&format!("/api/boards/{id}")))
        .json(&json!({ "name": name }))
        .send()
        .await
        .expect("PATCH /api/boards/{id}")
}

async fn save(user: &SignedInUser, api: &Api, board: i64, image: i64) -> reqwest::Response {
    user.client
        .put(api.url(&format!("/api/boards/{board}/saves/{image}")))
        .send()
        .await
        .expect("PUT /api/boards/{id}/saves/{image_id}")
}

async fn unsave(user: &SignedInUser, api: &Api, board: i64, image: i64) -> reqwest::Response {
    user.client
        .delete(api.url(&format!("/api/boards/{board}/saves/{image}")))
        .send()
        .await
        .expect("DELETE /api/boards/{id}/saves/{image_id}")
}

async fn saves(user: &SignedInUser, api: &Api, board: i64, query: &str) -> Value {
    let response = user
        .client
        .get(api.url(&format!("/api/boards/{board}/saves{query}")))
        .send()
        .await
        .expect("GET /api/boards/{id}/saves");
    assert_eq!(
        response.status(),
        StatusCode::OK,
        "GET /api/boards/{board}/saves{query}"
    );
    response.json().await.expect("the Board's Saves JSON")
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
    // The pool is closed by the caller so a seeded row is committed before the
    // API reads it.
}

async fn save_at(pool: &PgPool, board: i64, image: i64, saved_at: &str) {
    sqlx::query(
        "INSERT INTO save (board_id, image_id, saved_at)
         VALUES ($1, $2, $3::timestamptz)",
    )
    .bind(board)
    .bind(image)
    .bind(saved_at)
    .execute(pool)
    .await
    .expect("seed a Save at a known time");
}

#[tokio::test]
async fn a_board_is_created_renamed_and_deleted() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let board = create_board(&user, &api, "Linen").await;
    let id = board["id"].as_i64().expect("the Board's id");
    assert_eq!(board["name"], "Linen");

    let response = rename_board(&user, &api, id, "Denim").await;
    assert_eq!(response.status(), StatusCode::OK);
    let renamed: Value = response.json().await.expect("the Board's JSON");
    assert_eq!(renamed["id"], id, "a rename keeps the Board's id");
    assert_eq!(renamed["name"], "Denim");

    assert_eq!(
        image_ids(&saves(&user, &api, id, "").await),
        Vec::<i64>::new()
    );

    let response = user
        .client
        .delete(api.url(&format!("/api/boards/{id}")))
        .send()
        .await
        .expect("DELETE /api/boards/{id}");
    assert_eq!(response.status(), StatusCode::NO_CONTENT);

    assert_eq!(
        rename_board(&user, &api, id, "Denim").await.status(),
        StatusCode::NOT_FOUND,
        "a deleted Board is gone"
    );
    let response = user
        .client
        .get(api.url(&format!("/api/boards/{id}/saves")))
        .send()
        .await
        .expect("GET a deleted Board's Saves");
    assert_eq!(
        response.status(),
        StatusCode::NOT_FOUND,
        "a deleted Board is gone"
    );
}

#[tokio::test]
async fn a_duplicate_board_name_is_409_and_an_invalid_name_is_422() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let board = create_board(&user, &api, "Straße").await;
    let id = board["id"].as_i64().expect("the Board's id");
    create_board(&user, &api, "Denim").await;

    for name in ["straße", "STRASSE"] {
        let response = user
            .client
            .post(api.url("/api/boards"))
            .json(&json!({ "name": name }))
            .send()
            .await
            .expect("POST /api/boards");
        assert_eq!(
            response.status(),
            StatusCode::CONFLICT,
            "a Board name that folds alike is taken: {name:?}"
        );
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "board_name_taken");
    }

    let response = rename_board(&user, &api, id, "denim").await;
    assert_eq!(
        response.status(),
        StatusCode::CONFLICT,
        "a rename onto a taken name is refused"
    );

    for name in ["", "   ", "Li\u{7}nen", &"x".repeat(101)] {
        let response = user
            .client
            .post(api.url("/api/boards"))
            .json(&json!({ "name": name }))
            .send()
            .await
            .expect("POST /api/boards");
        assert_eq!(
            response.status(),
            StatusCode::UNPROCESSABLE_ENTITY,
            "an invalid Board name is refused: {name:?}"
        );
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "invalid_name");
    }

    let response = rename_board(&user, &api, id, "   ").await;
    assert_eq!(
        response.status(),
        StatusCode::UNPROCESSABLE_ENTITY,
        "an invalid rename is refused"
    );
}

#[tokio::test]
async fn an_image_is_saved_to_two_boards_and_removed_from_one() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let linen = create_board(&user, &api, "Linen").await["id"]
        .as_i64()
        .expect("the Board's id");
    let denim = create_board(&user, &api, "Denim").await["id"]
        .as_i64()
        .expect("the Board's id");

    for _ in 0..2 {
        assert_eq!(
            save(&user, &api, linen, 1).await.status(),
            StatusCode::NO_CONTENT,
            "Saving twice leaves one Save"
        );
    }
    assert_eq!(
        save(&user, &api, denim, 1).await.status(),
        StatusCode::NO_CONTENT
    );

    assert_eq!(image_ids(&saves(&user, &api, linen, "").await), vec![1]);
    assert_eq!(image_ids(&saves(&user, &api, denim, "").await), vec![1]);

    let response = user
        .client
        .get(api.url("/api/images"))
        .send()
        .await
        .expect("GET /api/images");
    let feed: Value = response.json().await.expect("the Feed's JSON");
    assert_eq!(
        feed["items"][0]["board_ids"],
        json!([linen, denim]),
        "the Image's marks list both Boards"
    );

    for _ in 0..2 {
        assert_eq!(
            unsave(&user, &api, linen, 1).await.status(),
            StatusCode::NO_CONTENT,
            "removing an absent Save is fine"
        );
    }
    assert_eq!(
        image_ids(&saves(&user, &api, linen, "").await),
        Vec::<i64>::new()
    );
    assert_eq!(image_ids(&saves(&user, &api, denim, "").await), vec![1]);

    let response = user
        .client
        .get(api.url("/api/images"))
        .send()
        .await
        .expect("GET /api/images");
    let feed: Value = response.json().await.expect("the Feed's JSON");
    assert_eq!(feed["items"][0]["board_ids"], json!([denim]));
}

#[tokio::test]
async fn the_board_page_is_newest_first_pages_by_cursor_and_leaves_out_missing() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1), image(2), image(3), image(4), image(5)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;
    let board = create_board(&user, &api, "Linen").await["id"]
        .as_i64()
        .expect("the Board's id");

    let pool = pool(&env).await;
    for (image, saved_at) in [
        (1, "2026-01-01 09:00:00+00"),
        (2, "2026-01-02 09:00:00+00"),
        (3, "2026-01-03 09:00:00+00"),
        (4, "2026-01-04 09:00:00+00"),
        (5, "2026-01-05 09:00:00+00"),
    ] {
        save_at(&pool, board, image, saved_at).await;
    }
    pool.close().await;

    let first = saves(&user, &api, board, "?limit=2").await;
    assert_eq!(image_ids(&first), vec![5, 4], "newest first");
    let cursor = first["next_cursor"].as_str().expect("a next cursor");

    let second = saves(&user, &api, board, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(image_ids(&second), vec![3, 2]);
    let cursor = second["next_cursor"].as_str().expect("a next cursor");

    let third = saves(&user, &api, board, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(image_ids(&third), vec![1]);
    assert!(third["next_cursor"].is_null(), "the last page ends");

    // With Images 2 and 4 missing from the catalogue, a page drops them while
    // its cursor still moves past them.
    catalogue.set_images(vec![image(1), image(3), image(5)]);
    let first = saves(&user, &api, board, "?limit=2").await;
    assert_eq!(image_ids(&first), vec![5], "the missing Image is left out");
    let cursor = first["next_cursor"]
        .as_str()
        .expect("the missing row still gives a cursor");

    let second = saves(&user, &api, board, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(
        image_ids(&second),
        vec![3],
        "the next page continues past it"
    );
    let cursor = second["next_cursor"].as_str().expect("a next cursor");
    let third = saves(&user, &api, board, &format!("?limit=2&cursor={cursor}")).await;
    assert_eq!(image_ids(&third), vec![1]);
}

#[tokio::test]
async fn another_users_board_is_404_on_every_call() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let ada = signed_in_user(&api).await;
    let grace = sign_up_verify_sign_in(
        &api,
        "grace@example.com",
        "Grace",
        "correct horse battery staple",
    )
    .await;

    let grace_board = create_board(&grace, &api, "Grace's Board").await["id"]
        .as_i64()
        .expect("the Board's id");

    assert_eq!(
        rename_board(&ada, &api, grace_board, "Mine now")
            .await
            .status(),
        StatusCode::NOT_FOUND
    );
    let response = ada
        .client
        .delete(api.url(&format!("/api/boards/{grace_board}")))
        .send()
        .await
        .expect("DELETE another User's Board");
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let response = ada
        .client
        .get(api.url(&format!("/api/boards/{grace_board}/saves")))
        .send()
        .await
        .expect("GET another User's Board's Saves");
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        save(&ada, &api, grace_board, 1).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        save(&ada, &api, grace_board, 0).await.status(),
        StatusCode::NOT_FOUND,
        "a Board that is not the User's is not even asked about the Image"
    );
    let response = ada
        .client
        .get(api.url(&format!(
            "/api/boards/{grace_board}/saves?cursor=not-a-cursor"
        )))
        .send()
        .await
        .expect("GET another User's Board's Saves with a bad cursor");
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        unsave(&ada, &api, grace_board, 1).await.status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        rename_board(&ada, &api, 999_999, "Nowhere").await.status(),
        StatusCode::NOT_FOUND,
        "a Board id that never existed is the same 404"
    );

    let renamed: Value = rename_board(&grace, &api, grace_board, "Grace's Linen")
        .await
        .json()
        .await
        .expect("the Board's JSON");
    assert_eq!(renamed["name"], "Grace's Linen", "Grace's Board survives");
}

#[tokio::test]
async fn the_openapi_description_names_boards_and_saves() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;

    let response = client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json");
    let document: Value = response.json().await.expect("the document");
    assert!(
        document["paths"]["/api/boards"]["post"].is_object(),
        "POST a Board is described"
    );
    assert!(
        document["paths"]["/api/boards"]["get"].is_object(),
        "GET the Boards list is described"
    );
    for method in ["patch", "delete"] {
        assert!(
            document["paths"]["/api/boards/{id}"][method].is_object(),
            "{method} a Board is described"
        );
    }
    assert!(
        document["paths"]["/api/boards/{id}/saves"]["get"].is_object(),
        "GET a Board's Saves is described"
    );
    for method in ["put", "delete"] {
        assert!(
            document["paths"]["/api/boards/{id}/saves/{image_id}"][method].is_object(),
            "{method} a Save is described"
        );
    }
}

async fn boards_list(user: &SignedInUser, api: &Api) -> Value {
    let response = user
        .client
        .get(api.url("/api/boards"))
        .send()
        .await
        .expect("GET /api/boards");
    assert_eq!(response.status(), StatusCode::OK, "GET /api/boards");
    response.json().await.expect("the Boards' JSON")
}

fn board_names(list: &Value) -> Vec<&str> {
    list["items"]
        .as_array()
        .expect("the list's items")
        .iter()
        .map(|board| board["name"].as_str().expect("a Board name"))
        .collect()
}

async fn set_created_at(pool: &PgPool, board: i64, created_at: &str) {
    sqlx::query("UPDATE board SET created_at = $2::timestamptz WHERE id = $1")
        .bind(board)
        .bind(created_at)
        .execute(pool)
        .await
        .expect("place a Board's creation in time");
}

#[tokio::test]
async fn the_boards_list_is_by_latest_save_with_counts_and_covers() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1), image(2), image(3)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let linen = create_board(&user, &api, "Linen").await["id"]
        .as_i64()
        .expect("the Board's id");
    let denim = create_board(&user, &api, "Denim").await["id"]
        .as_i64()
        .expect("the Board's id");
    let empty_new = create_board(&user, &api, "Empty New").await["id"]
        .as_i64()
        .expect("the Board's id");
    let empty_old = create_board(&user, &api, "Empty Old").await["id"]
        .as_i64()
        .expect("the Board's id");

    let pool = pool(&env).await;
    save_at(&pool, linen, 1, "2026-01-01 09:00:00+00").await;
    save_at(&pool, linen, 2, "2026-01-03 09:00:00+00").await;
    save_at(&pool, denim, 3, "2026-01-02 09:00:00+00").await;
    set_created_at(&pool, empty_new, "2026-01-02 00:00:00+00").await;
    set_created_at(&pool, empty_old, "2026-01-01 00:00:00+00").await;
    pool.close().await;

    let response = user
        .client
        .put(api.url("/api/images/2/like"))
        .send()
        .await
        .expect("PUT /api/images/2/like");
    assert_eq!(response.status(), StatusCode::NO_CONTENT);

    let list = boards_list(&user, &api).await;
    assert_eq!(
        board_names(&list),
        vec!["Linen", "Denim", "Empty New", "Empty Old"],
        "newest Save first, and a Board with no Save last by creation"
    );
    assert_eq!(list["items"][0]["save_count"], 2);
    assert_eq!(list["items"][1]["save_count"], 1);
    assert_eq!(list["items"][2]["save_count"], 0);

    let cover = &list["items"][0]["cover"];
    assert_eq!(cover["id"], 2, "the cover is the board's newest Save");
    assert_eq!(cover["liked"], true, "the cover carries the User's marks");
    assert_eq!(cover["board_ids"], json!([linen]));
    assert_eq!(list["items"][1]["cover"]["id"], 3);
    assert!(
        list["items"][2]["cover"].is_null(),
        "an empty Board has no cover"
    );
    assert!(list["items"][3]["cover"].is_null());

    let batch_calls: Vec<_> = catalogue
        .requests()
        .into_iter()
        .filter(|request| request.path == "/v1/images/batch")
        .collect();
    assert_eq!(
        batch_calls.len(),
        1,
        "the covers of two Boards cost one batch call"
    );
}

#[tokio::test]
async fn a_missing_newest_save_gives_way_to_the_next_and_none_gives_no_cover() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    // Image 3 is gone, so it is `missing` from the Catalogue API; Image 5
    // never existed.
    catalogue.set_images(vec![image(1), image(2), image(4)]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let linen = create_board(&user, &api, "Linen").await["id"]
        .as_i64()
        .expect("the Board's id");
    let gone = create_board(&user, &api, "Gone").await["id"]
        .as_i64()
        .expect("the Board's id");
    create_board(&user, &api, "Empty").await;

    let pool = pool(&env).await;
    save_at(&pool, linen, 1, "2026-01-01 09:00:00+00").await;
    save_at(&pool, linen, 2, "2026-01-02 09:00:00+00").await;
    save_at(&pool, linen, 3, "2026-01-03 09:00:00+00").await;
    save_at(&pool, gone, 3, "2026-01-04 09:00:00+00").await;
    save_at(&pool, gone, 5, "2026-01-05 09:00:00+00").await;
    pool.close().await;

    let list = boards_list(&user, &api).await;
    assert_eq!(board_names(&list), vec!["Gone", "Linen", "Empty"]);
    assert_eq!(
        list["items"][0]["cover"],
        Value::Null,
        "a Board whose every Save is missing has no cover"
    );
    assert_eq!(list["items"][0]["save_count"], 2);
    assert_eq!(
        list["items"][1]["cover"]["id"], 2,
        "the missing newest Save gives way to the next"
    );
    assert_eq!(list["items"][1]["save_count"], 3);
    assert!(list["items"][2]["cover"].is_null());
}

#[tokio::test]
async fn the_boards_list_holds_only_the_users_own_boards() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let ada = signed_in_user(&api).await;
    let grace = sign_up_verify_sign_in(
        &api,
        "grace@example.com",
        "Grace",
        "correct horse battery staple",
    )
    .await;

    create_board(&ada, &api, "Ada's Linen").await;
    create_board(&grace, &api, "Grace's Denim").await;

    let list = boards_list(&ada, &api).await;
    assert_eq!(board_names(&list), vec!["Ada's Linen"]);
}
