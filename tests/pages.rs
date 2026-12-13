//! The Collection, show and Image pages, against a fake Catalogue API: the
//! calls the site makes, the cursors it follows, the marks it adds, and how it
//! reports a missing page, a failure and a timeout.

mod harness;

use harness::catalogue::{FakeCatalogue, collection, collection_with_cover, image, image_at};
use harness::{
    Api, SignedInUser, api_with_catalogue, board, client, fresh_env, like, pool, save,
    signed_in_user, user_id,
};
use reqwest::StatusCode;
use serde_json::Value;

async fn get(user: &SignedInUser, api: &Api, path: &str) -> (StatusCode, Value) {
    let response = user
        .client
        .get(api.url(path))
        .send()
        .await
        .expect("a catalogue page request");
    let status = response.status();
    let body = response.json().await.expect("a JSON body");
    (status, body)
}

#[tokio::test]
async fn a_collection_page_calls_the_catalogue_and_returns_its_image_collections() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let (status, body) = get(&user, &api, "/api/collections/77").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], 77);
    assert_eq!(body["designer"]["name"], "A Designer");
    assert_eq!(body["image_collections"][0]["id"], 41);
    assert_eq!(body["image_collections"][1]["kind"], "details");

    let requests = catalogue.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].path, "/v1/collections/77");
}

#[tokio::test]
async fn a_merged_collection_id_answers_with_its_survivor() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_collection(Some(collection(88)));
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let (status, body) = get(&user, &api, "/api/collections/77").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], 88, "the survivor answers");
    assert_eq!(catalogue.requests()[0].path, "/v1/collections/77");
}

#[tokio::test]
async fn a_collection_cover_carries_the_users_marks_and_a_null_cover_stays_null() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_collection(Some(collection_with_cover(77, Some(&image(31)))));
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let pool = pool(&env).await;
    let mine = user_id(&pool, &user.email).await;
    let linen = board(&pool, mine, "Linen").await;
    like(&pool, mine, 31).await;
    save(&pool, linen, 31).await;
    pool.close().await;

    let (status, body) = get(&user, &api, "/api/collections/77").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["cover"]["id"], 31);
    assert_eq!(body["cover"]["liked"], true, "the Cover is marked");
    assert_eq!(body["cover"]["board_ids"], serde_json::json!([linen]));

    catalogue.set_collection(Some(collection(77)));
    let (status, body) = get(&user, &api, "/api/collections/77").await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["cover"].is_null(), "a null Cover stays null");
}

#[tokio::test]
async fn show_images_follow_the_catalogue_cursor_and_carry_the_users_marks() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_image_collection_images(
        Some(vec![image_at(11, 0), image_at(12, 1)]),
        Some("show-page-2".to_string()),
    );
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;
    let other = harness::sign_up_verify_sign_in(
        &api,
        "other@example.com",
        "Grace",
        "correct horse battery staple",
    )
    .await;

    let pool = pool(&env).await;
    let mine = user_id(&pool, &user.email).await;
    let theirs = user_id(&pool, &other.email).await;
    let wool = board(&pool, mine, "Wool").await;
    let theirs_board = board(&pool, theirs, "Theirs").await;
    like(&pool, mine, 11).await;
    save(&pool, wool, 11).await;
    like(&pool, theirs, 12).await;
    save(&pool, theirs_board, 12).await;
    pool.close().await;

    let (status, page) = get(&user, &api, "/api/image-collections/40/images").await;
    assert_eq!(status, StatusCode::OK);
    let items = page["items"].as_array().expect("the page's Images");
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["id"], 11);
    assert_eq!(items[0]["position"], 0);
    assert_eq!(items[0]["liked"], true, "the User's Like is marked");
    assert_eq!(
        items[0]["board_ids"],
        serde_json::json!([wool]),
        "the User's Board is marked"
    );
    assert_eq!(items[1]["id"], 12);
    assert_eq!(items[1]["liked"], false, "another User's Like is not");
    assert_eq!(
        items[1]["board_ids"],
        serde_json::json!([]),
        "another User's Board is not"
    );
    let cursor = page["next_cursor"].as_str().expect("a next cursor");

    let (status, _) = get(
        &user,
        &api,
        &format!("/api/image-collections/40/images?cursor={cursor}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let requests = catalogue.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(requests[1].path, "/v1/image-collections/40/images");
    assert_eq!(
        requests[1].param("cursor"),
        Some("show-page-2"),
        "the follow-up passes the Catalogue API's cursor"
    );
}

#[tokio::test]
async fn an_image_page_returns_the_full_image_with_its_marks() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_image(Some(image(11)));
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let pool = pool(&env).await;
    let mine = user_id(&pool, &user.email).await;
    let linen = board(&pool, mine, "Linen").await;
    like(&pool, mine, 11).await;
    save(&pool, linen, 11).await;
    pool.close().await;

    let (status, body) = get(&user, &api, "/api/images/11").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["id"], 11);
    assert_eq!(body["collection"]["designer"]["name"], "A Designer");
    assert_eq!(body["collection"]["id"], 411);
    assert_eq!(
        body["renditions"]["full"]["width"], 1200,
        "the full Rendition is there"
    );
    assert_eq!(body["liked"], true);
    assert_eq!(body["board_ids"], serde_json::json!([linen]));
    assert_eq!(catalogue.requests()[0].path, "/v1/images/11");
}

#[tokio::test]
async fn an_unknown_or_hidden_page_is_404() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_collection(None);
    catalogue.set_image_collection_images(None, None);
    catalogue.set_image(None);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    for path in [
        "/api/collections/999",
        "/api/image-collections/999/images",
        "/api/images/999",
        "/api/collections/not-an-id",
        "/api/image-collections/not-an-id/images",
        "/api/images/not-an-id",
    ] {
        let (status, body) = get(&user, &api, path).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{path}");
        assert_eq!(body["error"]["code"], "not_found", "{path}");
    }
}

#[tokio::test]
async fn a_failed_call_answers_502_and_a_timeout_504() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;
    let paths = [
        "/api/collections/77",
        "/api/image-collections/40/images",
        "/api/images/11",
    ];

    catalogue.fail();
    for path in paths {
        let (status, _) = get(&user, &api, path).await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{path}");
    }

    let hanging = FakeCatalogue::start().await;
    hanging.hang();
    let api = api_with_catalogue(&env, &hanging).await;
    for path in paths {
        let (status, _) = get(&user, &api, path).await;
        assert_eq!(status, StatusCode::GATEWAY_TIMEOUT, "{path}");
    }
}

#[tokio::test]
async fn the_pages_need_a_session_and_a_malformed_cursor_is_400() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;

    for path in [
        "/api/collections/77",
        "/api/image-collections/40/images",
        "/api/images/11",
    ] {
        let response = client()
            .get(api.url(path))
            .send()
            .await
            .expect("a signed-out request");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{path}");
    }

    let user = signed_in_user(&api).await;
    let (status, _) = get(
        &user,
        &api,
        "/api/image-collections/40/images?cursor=not-a-cursor",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn the_openapi_description_names_the_pages() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;

    let response = client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json");
    let document: Value = response.json().await.expect("the document");
    assert!(document["paths"]["/api/collections/{id}"].is_object());
    assert!(document["paths"]["/api/image-collections/{id}/images"].is_object());
    assert!(document["paths"]["/api/images/{id}"].is_object());
    assert!(
        document["components"]["schemas"]["CollectionDetail"]["properties"]["image_collections"]
            .is_object()
    );
    assert!(
        document["components"]["schemas"]["CollectionDetail"]["properties"]["cover"].is_object()
    );
    for path in [
        "/api/collections/{id}",
        "/api/image-collections/{id}/images",
        "/api/images/{id}",
    ] {
        assert!(
            document["paths"][path]["get"]["responses"]["500"].is_object(),
            "{path} documents the database failure it can answer"
        );
    }
}
