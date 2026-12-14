//! The Feed, the City filter's values and the Catalogue API client, against a
//! fake Catalogue API: the seed and the cursor the site hands out, the filters
//! it forwards, the marks it adds, and how it reports the Catalogue API's
//! failure and timeout.

mod harness;

use harness::catalogue::{FakeCatalogue, KEY, image, params};
use harness::{
    Api, SignedInUser, api_with_catalogue, board, client, fresh_env, like, pool, save,
    signed_in_user, user_id,
};
use reqwest::StatusCode;
use serde_json::Value;

async fn feed(user: &SignedInUser, api: &Api, query: &str) -> Value {
    let response = user
        .client
        .get(api.url(&format!("/api/images{query}")))
        .send()
        .await
        .expect("GET /api/images");
    assert_eq!(response.status(), StatusCode::OK, "GET /api/images{query}");
    response.json().await.expect("the Feed's JSON")
}

#[tokio::test]
async fn two_fresh_feed_openings_use_different_seeds() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    feed(&user, &api, "").await;
    feed(&user, &api, "").await;

    let requests = catalogue.requests();
    assert_eq!(requests.len(), 2);
    let first = requests[0].param("seed").expect("the first seed");
    let second = requests[1].param("seed").expect("the second seed");
    assert_ne!(first, second, "each opening shuffles with a fresh seed");
    assert_eq!(requests[0].param("order"), Some("shuffle"));
    assert_eq!(requests[0].param("cursor"), None);
}

#[tokio::test]
async fn a_cursor_keeps_the_seed_and_passes_the_upstream_cursor() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let first = feed(&user, &api, "").await;
    let cursor = first["next_cursor"].as_str().expect("a next cursor");
    feed(&user, &api, &format!("?cursor={cursor}")).await;

    let requests = catalogue.requests();
    assert_eq!(requests.len(), 2);
    assert_eq!(
        requests[1].param("seed"),
        requests[0].param("seed"),
        "the follow-up keeps the seed"
    );
    assert_eq!(
        requests[1].param("cursor"),
        Some("upstream-page-2"),
        "the follow-up passes the Catalogue API's cursor"
    );
}

#[tokio::test]
async fn newest_passes_through_without_a_seed() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let first = feed(&user, &api, "?order=newest").await;
    let cursor = first["next_cursor"].as_str().expect("a next cursor");
    feed(&user, &api, &format!("?order=newest&cursor={cursor}")).await;

    let requests = catalogue.requests();
    assert_eq!(requests[0].param("order"), Some("newest"));
    assert_eq!(requests[0].param("seed"), None);
    assert_eq!(
        requests[1].param("cursor"),
        Some("upstream-page-2"),
        "newest follows the Catalogue API's cursor too"
    );
}

#[tokio::test]
async fn every_filter_is_forwarded_and_kind_defaults_to_runway() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    feed(
        &user,
        &api,
        "?designer=7&category=ready_to_wear&gender=women&city=3",
    )
    .await;
    let forwarded = params(&catalogue.requests()[0]);
    assert_eq!(forwarded.get("designer").map(String::as_str), Some("7"));
    assert_eq!(
        forwarded.get("category").map(String::as_str),
        Some("ready_to_wear")
    );
    assert_eq!(forwarded.get("gender").map(String::as_str), Some("women"));
    assert_eq!(forwarded.get("city").map(String::as_str), Some("3"));
    assert_eq!(
        forwarded.get("kind").map(String::as_str),
        Some("runway"),
        "kind defaults to runway"
    );

    feed(&user, &api, "?kind=backstage").await;
    assert_eq!(
        catalogue.requests()[1].param("kind"),
        Some("backstage"),
        "another kind is asked for as given"
    );

    feed(&user, &api, "?kind=all").await;
    assert_eq!(
        catalogue.requests()[2].param("kind"),
        None,
        "all kinds leaves kind off the call"
    );
}

#[tokio::test]
async fn the_season_filter_is_forwarded_alone_and_together() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    feed(&user, &api, "?season_year=2026&season_term=spring_summer").await;
    let forwarded = params(&catalogue.requests()[0]);
    assert_eq!(
        forwarded.get("season_year").map(String::as_str),
        Some("2026"),
        "both together narrow to one Season"
    );
    assert_eq!(
        forwarded.get("season_term").map(String::as_str),
        Some("spring_summer")
    );
    assert_eq!(catalogue.requests()[0].param("order"), Some("shuffle"));

    feed(&user, &api, "?order=shuffle&season_year=2025").await;
    assert_eq!(
        catalogue.requests()[1].param("season_year"),
        Some("2025"),
        "the year alone is a whole year"
    );
    assert_eq!(catalogue.requests()[1].param("season_term"), None);

    feed(&user, &api, "?order=newest&season_term=cruise").await;
    assert_eq!(
        catalogue.requests()[2].param("season_term"),
        Some("cruise"),
        "the term alone spans every year"
    );
    assert_eq!(catalogue.requests()[2].param("season_year"), None);
    assert_eq!(catalogue.requests()[2].param("order"), Some("newest"));
}

#[tokio::test]
async fn a_follow_up_page_keeps_the_season_filter() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    for order in ["shuffle", "newest"] {
        let query = format!("?order={order}&season_year=2026&season_term=fall_winter");
        let first = feed(&user, &api, &query).await;
        let cursor = first["next_cursor"].as_str().expect("a next cursor");
        feed(&user, &api, &format!("{query}&cursor={cursor}")).await;
    }

    let requests = catalogue.requests();
    assert_eq!(requests.len(), 4);
    for follow in [&requests[1], &requests[3]] {
        assert_eq!(
            follow.param("cursor"),
            Some("upstream-page-2"),
            "the follow-up forwards the Catalogue API's cursor"
        );
        assert_eq!(follow.param("season_year"), Some("2026"));
        assert_eq!(follow.param("season_term"), Some("fall_winter"));
    }
    assert_eq!(requests[1].param("order"), Some("shuffle"));
    assert_eq!(requests[3].param("order"), Some("newest"));
}

#[tokio::test]
async fn an_absent_or_empty_season_filter_is_not_sent() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    feed(&user, &api, "").await;
    let forwarded = params(&catalogue.requests()[0]);
    assert_eq!(forwarded.get("season_year"), None, "absent stays absent");
    assert_eq!(forwarded.get("season_term"), None, "absent stays absent");

    feed(&user, &api, "?season_year=&season_term=").await;
    let forwarded = params(&catalogue.requests()[1]);
    assert_eq!(
        forwarded.get("season_year"),
        None,
        "an empty year is absent"
    );
    assert_eq!(
        forwarded.get("season_term"),
        None,
        "an empty term is absent"
    );
}

#[tokio::test]
async fn images_carry_the_users_marks_and_not_another_users() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_images(vec![image(1), image(2), image(3)]);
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
    let linen = board(&pool, mine, "Linen").await;
    let wool = board(&pool, mine, "Wool").await;
    let theirs_board = board(&pool, theirs, "Theirs").await;
    like(&pool, mine, 1).await;
    save(&pool, wool, 1).await;
    save(&pool, linen, 1).await;
    like(&pool, theirs, 2).await;
    save(&pool, theirs_board, 2).await;
    pool.close().await;

    let page = feed(&user, &api, "").await;
    let items = page["items"].as_array().expect("the page's items");
    assert_eq!(items[0]["liked"], true, "the User's Like is marked");
    let mut boards: Vec<i64> = items[0]["board_ids"]
        .as_array()
        .expect("the Board ids")
        .iter()
        .map(|id| id.as_i64().expect("a Board id"))
        .collect();
    boards.sort_unstable();
    assert_eq!(boards, vec![linen, wool], "both Boards are marked");
    assert_eq!(items[1]["liked"], false, "another User's Like is not");
    assert_eq!(
        items[1]["board_ids"],
        Value::Array(Vec::new()),
        "another User's Boards are not"
    );
    assert_eq!(items[2]["liked"], false);
}

#[tokio::test]
async fn a_bad_id_filter_is_400_and_an_empty_one_is_absent() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    for query in ["?designer=abc", "?city=abc"] {
        let response = user
            .client
            .get(api.url(&format!("/api/images{query}")))
            .send()
            .await
            .expect("GET /api/images");
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{query}");
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "invalid_filter");
    }

    feed(&user, &api, "?city=").await;
    assert_eq!(
        catalogue.requests()[0].param("city"),
        None,
        "an empty filter is absent"
    );
}

#[tokio::test]
async fn a_filter_the_catalogue_refuses_is_400_invalid_filter() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    catalogue.refuse();
    for query in [
        "?category=foo",
        "?gender=x",
        "?kind=foo",
        "?season_year=abc",
        "?season_term=autumn",
    ] {
        let response = user
            .client
            .get(api.url(&format!("/api/images{query}")))
            .send()
            .await
            .expect("GET /api/images");
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{query}");
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "invalid_filter", "{query}");
    }
}

#[tokio::test]
async fn an_empty_filter_is_absent_and_an_empty_kind_is_runway() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    feed(&user, &api, "?category=&gender=&kind=").await;
    let forwarded = params(&catalogue.requests()[0]);
    assert_eq!(
        forwarded.get("category"),
        None,
        "an empty category is absent"
    );
    assert_eq!(forwarded.get("gender"), None, "an empty gender is absent");
    assert_eq!(
        forwarded.get("kind").map(String::as_str),
        Some("runway"),
        "an empty kind is the default"
    );
}

#[tokio::test]
async fn the_last_page_has_no_next_cursor() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_next_cursor(None);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let page = feed(&user, &api, "").await;
    assert!(page["next_cursor"].is_null());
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
        .get(api.url("/api/images"))
        .send()
        .await
        .expect("GET /api/images");
    assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
    let body: Value = response.json().await.expect("a JSON error body");
    assert_eq!(body["error"]["code"], "catalogue_failure");

    let response = user
        .client
        .get(api.url("/api/cities"))
        .send()
        .await
        .expect("GET /api/cities");
    assert_eq!(response.status(), StatusCode::BAD_GATEWAY);

    let hanging = FakeCatalogue::start().await;
    hanging.hang();
    let api = api_with_catalogue(&env, &hanging).await;
    let response = user
        .client
        .get(api.url("/api/images"))
        .send()
        .await
        .expect("GET /api/images");
    assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT);
    let body: Value = response.json().await.expect("a JSON error body");
    assert_eq!(body["error"]["code"], "catalogue_timeout");
}

#[tokio::test]
async fn a_malformed_cursor_is_400_and_signed_out_is_401() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    for query in ["?cursor=not-a-cursor", "?order=oldest"] {
        let response = user
            .client
            .get(api.url(&format!("/api/images{query}")))
            .send()
            .await
            .expect("GET /api/images");
        assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{query}");
    }

    for path in ["/api/images", "/api/cities"] {
        let response = client()
            .get(api.url(path))
            .send()
            .await
            .expect("a signed-out request");
        assert_eq!(response.status(), StatusCode::UNAUTHORIZED, "{path}");
    }
}

#[tokio::test]
async fn cities_pass_through_and_the_key_is_sent() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let response = user
        .client
        .get(api.url("/api/cities"))
        .send()
        .await
        .expect("GET /api/cities");
    assert_eq!(response.status(), StatusCode::OK);
    let body: Value = response.json().await.expect("the Cities' JSON");
    assert_eq!(body["items"][0]["name"], "Paris");
    assert_eq!(body["items"][1]["country"], "Italy");

    let requests = catalogue.requests();
    assert_eq!(requests[0].path, "/v1/cities");
    assert_eq!(
        requests[0].authorization.as_deref(),
        Some(format!("Bearer {KEY}").as_str()),
        "the Declared Client's key is sent"
    );

    feed(&user, &api, "").await;
    assert_eq!(
        catalogue.requests()[1].authorization.as_deref(),
        Some(format!("Bearer {KEY}").as_str()),
        "the Feed sends the key too"
    );
}

#[tokio::test]
async fn the_openapi_description_names_the_feed_and_the_marks() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;

    let response = client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json");
    let document: Value = response.json().await.expect("the document");
    assert!(document["paths"]["/api/images"].is_object());
    let refusal = document["paths"]["/api/images"]["get"]["responses"]["400"]["description"]
        .as_str()
        .expect("the Feed's 400 description");
    assert!(
        refusal.contains("catalogue"),
        "the 400 covers a filter the catalogue refuses: {refusal}"
    );
    let parameters = document["paths"]["/api/images"]["get"]["parameters"]
        .as_array()
        .expect("the Feed's parameters");
    for name in ["season_year", "season_term"] {
        let parameter = parameters
            .iter()
            .find(|parameter| parameter["name"] == name)
            .unwrap_or_else(|| panic!("{name} is a Feed parameter"));
        let description = parameter["description"]
            .as_str()
            .expect("the parameter's description");
        assert!(
            description.contains("/api/seasons"),
            "{name} says the values come from /api/seasons: {description}"
        );
    }
    assert!(document["paths"]["/api/cities"].is_object());
    let image = &document["components"]["schemas"]["ImageItem"]["properties"];
    assert!(image["liked"].is_object());
    assert!(image["board_ids"].is_object());
}
