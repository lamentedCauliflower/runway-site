//! The Designer index, its search and one Designer's page, against a fake
//! Catalogue API: the cursor and search it passes through, the Collections in
//! the Catalogue API's order, a merged id answering with its survivor, 404, and
//! how it reports the Catalogue API's failure and timeout.

mod harness;

use harness::catalogue::{
    City, Collection, Designer, FakeCatalogue, Season, designer, designer_collection,
    designer_detail,
};
use harness::{Api, SignedInUser, api_with_catalogue, fresh_env, signed_in_user};
use reqwest::StatusCode;
use serde_json::Value;

async fn designers(user: &SignedInUser, api: &Api, query: &str) -> Value {
    let response = user
        .client
        .get(api.url(&format!("/api/designers{query}")))
        .send()
        .await
        .expect("GET /api/designers");
    assert_eq!(
        response.status(),
        StatusCode::OK,
        "GET /api/designers{query}"
    );
    response.json().await.expect("the Designer index's JSON")
}

async fn designer_page(user: &SignedInUser, api: &Api, id: &str) -> Value {
    let response = user
        .client
        .get(api.url(&format!("/api/designers/{id}")))
        .send()
        .await
        .expect("GET /api/designers/{id}");
    assert_eq!(response.status(), StatusCode::OK, "GET /api/designers/{id}");
    response.json().await.expect("the Designer's JSON")
}

#[tokio::test]
async fn the_index_passes_the_catalogue_cursor_through() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_designers(vec![designer(7, "Chanel"), designer(9, "Dior")]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let first = designers(&user, &api, "").await;
    assert_eq!(first["items"][0]["name"], "Chanel");
    assert_eq!(first["items"][1]["name"], "Dior");
    assert!(first["items"][0].get("cover").is_none(), "no Cover yet");
    let cursor = first["next_cursor"]
        .as_str()
        .expect("a next cursor")
        .to_string();

    catalogue.set_designers(vec![designer(11, "Gucci")]);
    let second = designers(&user, &api, &format!("?cursor={cursor}")).await;
    assert_eq!(second["items"][0]["name"], "Gucci");

    let requests = catalogue.requests();
    assert_eq!(requests[0].path, "/v1/designers");
    assert_eq!(requests[0].param("cursor"), None);
    assert_eq!(
        requests[1].param("cursor"),
        Some(cursor.as_str()),
        "the Catalogue API's cursor is followed"
    );
}

#[tokio::test]
async fn the_last_page_of_designers_has_no_next_cursor() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_designers(vec![designer(7, "Chanel")]);
    catalogue.set_designers_next_cursor(None);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let page = designers(&user, &api, "").await;
    assert!(page["next_cursor"].is_null());
}

#[tokio::test]
async fn a_search_is_forwarded_to_the_catalogue() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    catalogue.set_designers(vec![designer(7, "Chanel"), designer(8, "Channel")]);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let page = designers(&user, &api, "?q=chanell").await;
    assert_eq!(page["items"][0]["name"], "Chanel", "closest name first");
    assert_eq!(
        catalogue.requests()[0].param("q"),
        Some("chanell"),
        "the search text is forwarded"
    );
    assert_eq!(catalogue.requests()[0].path, "/v1/designers");
}

#[tokio::test]
async fn a_designer_page_has_its_collections_in_the_catalogues_order() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let paris = Some(City {
        id: 3,
        name: "Paris",
        country: "France",
    });
    let chanel = Designer {
        id: 7,
        name: "Chanel",
    };
    catalogue.set_designer(
        7,
        designer_detail(
            7,
            "Chanel",
            &[
                designer_collection(Collection {
                    id: 41,
                    designer: chanel,
                    season: Season {
                        year: 2024,
                        term: "fall_winter",
                    },
                    category: "ready_to_wear",
                    gender: "women",
                    city: paris,
                }),
                designer_collection(Collection {
                    id: 42,
                    designer: chanel,
                    season: Season {
                        year: 2024,
                        term: "spring_summer",
                    },
                    category: "ready_to_wear",
                    gender: "women",
                    city: None,
                }),
                designer_collection(Collection {
                    id: 43,
                    designer: chanel,
                    season: Season {
                        year: 1999,
                        term: "cruise",
                    },
                    category: "haute_couture",
                    gender: "men",
                    city: None,
                }),
            ],
        ),
    );
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let page = designer_page(&user, &api, "7").await;
    assert_eq!(page["id"], 7);
    assert_eq!(page["name"], "Chanel");
    assert!(page.get("cover").is_none(), "no Cover yet");
    let collections = page["collections"]
        .as_array()
        .expect("the Designer's Collections");
    let ids: Vec<i64> = collections
        .iter()
        .map(|item| item["id"].as_i64().expect("a Collection id"))
        .collect();
    assert_eq!(ids, [41, 42, 43], "newest Season first, as sent");
    assert_eq!(collections[0]["season"]["term"], "fall_winter");
    assert_eq!(collections[0]["city"]["name"], "Paris");
    assert_eq!(collections[1]["city"], Value::Null);
    assert_eq!(catalogue.requests()[0].path, "/v1/designers/7");
}

#[tokio::test]
async fn a_merged_designers_id_answers_with_its_survivor() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let survivor = designer_detail(
        7,
        "Chanel",
        &[designer_collection(Collection {
            id: 41,
            designer: Designer {
                id: 7,
                name: "Chanel",
            },
            season: Season {
                year: 2024,
                term: "fall_winter",
            },
            category: "ready_to_wear",
            gender: "women",
            city: None,
        })],
    );
    catalogue.set_designer(7, survivor.clone());
    catalogue.set_designer(8, survivor);
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    let page = designer_page(&user, &api, "8").await;
    assert_eq!(page["id"], 7, "the survivor's id is in the body");
    assert_eq!(page["name"], "Chanel");
    assert_eq!(page["collections"][0]["id"], 41);
    assert_eq!(catalogue.requests()[0].path, "/v1/designers/8");
}

#[tokio::test]
async fn an_unknown_designer_is_404() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    for id in ["999999", "not-a-number"] {
        let response = user
            .client
            .get(api.url(&format!("/api/designers/{id}")))
            .send()
            .await
            .expect("GET /api/designers/{id}");
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "id {id}");
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "not_found", "id {id}");
    }
    assert_eq!(
        catalogue.requests().len(),
        1,
        "a non-numeric id never reaches the Catalogue API"
    );
}

#[tokio::test]
async fn a_failed_call_answers_502_and_a_timeout_504() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;
    let user = signed_in_user(&api).await;

    catalogue.fail();
    for path in ["/api/designers", "/api/designers/7"] {
        let response = user
            .client
            .get(api.url(path))
            .send()
            .await
            .expect("a Designer request");
        assert_eq!(response.status(), StatusCode::BAD_GATEWAY, "{path}");
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "catalogue_failure", "{path}");
    }

    let hanging = FakeCatalogue::start().await;
    hanging.hang();
    let api = api_with_catalogue(&env, &hanging).await;
    for path in ["/api/designers", "/api/designers/7"] {
        let response = user
            .client
            .get(api.url(path))
            .send()
            .await
            .expect("a Designer request");
        assert_eq!(response.status(), StatusCode::GATEWAY_TIMEOUT, "{path}");
        let body: Value = response.json().await.expect("a JSON error body");
        assert_eq!(body["error"]["code"], "catalogue_timeout", "{path}");
    }
}

#[tokio::test]
async fn the_openapi_description_names_the_designer_paths() {
    let env = fresh_env().await;
    let catalogue = FakeCatalogue::start().await;
    let api = api_with_catalogue(&env, &catalogue).await;

    let response = harness::client()
        .get(api.url("/api/openapi.json"))
        .send()
        .await
        .expect("GET /api/openapi.json");
    let document: Value = response.json().await.expect("the document");
    assert!(document["paths"]["/api/designers"].is_object());
    assert!(document["paths"]["/api/designers/{id}"].is_object());
    let detail = &document["components"]["schemas"]["DesignerDetail"]["properties"];
    assert!(detail["collections"].is_object());
    let item = &document["components"]["schemas"]["DesignerItem"]["properties"];
    assert!(item["id"].is_object());
    assert!(item["name"].is_object());
    assert!(
        item.get("cover").is_none(),
        "no Cover is declared before ticket #36"
    );
}
