//! A fake Catalogue API: an HTTP stub serving fixture JSON in the Catalogue
//! API's shapes, recording the paths, queries and `Authorization` header of
//! every call, and able to fail or hang on demand.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use serde_json::{Value, json};
use tokio::net::TcpListener;

/// The key the fake expects, and the one its key file holds.
pub const KEY: &str = "test-catalogue-key";

/// How long a hanging call waits, longer than any test's timeout.
const HANG: Duration = Duration::from_secs(10);

/// One call the fake received.
#[derive(Debug, Clone)]
pub struct Recorded {
    /// The path called.
    pub path: String,
    /// The query, as the pairs it held.
    pub query: Vec<(String, String)>,
    /// The `Authorization` header, when the call sent one.
    pub authorization: Option<String>,
}

impl Recorded {
    /// The value of one query parameter, when the call sent it.
    pub fn param(&self, name: &str) -> Option<&str> {
        self.query
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

struct Inner {
    images: Mutex<(Vec<Value>, Option<String>)>,
    designers: Mutex<(Vec<Value>, Option<String>)>,
    designer_details: Mutex<HashMap<i64, Value>>,
    requests: Mutex<Vec<Recorded>>,
    fail: Mutex<bool>,
    hang: Mutex<bool>,
}

/// The stub, and the key file that names its key.
pub struct FakeCatalogue {
    pub base_url: String,
    inner: Arc<Inner>,
    key_file: PathBuf,
}

impl FakeCatalogue {
    /// Serve the stub on a loopback port, with one Image and one page cursor
    /// ready.
    pub async fn start() -> Self {
        let inner = Arc::new(Inner {
            images: Mutex::new((vec![image(1)], Some("upstream-page-2".to_string()))),
            designers: Mutex::new((Vec::new(), Some("designer-page-2".to_string()))),
            designer_details: Mutex::new(HashMap::new()),
            requests: Mutex::new(Vec::new()),
            fail: Mutex::new(false),
            hang: Mutex::new(false),
        });
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("a loopback listener for the fake catalogue");
        let address = listener.local_addr().expect("the fake catalogue's address");
        let app = Router::new()
            .route("/v1/images", get(images))
            .route("/v1/cities", get(cities))
            .route("/v1/designers", get(designers))
            .route("/v1/designers/{id}", get(one_designer))
            .with_state(Arc::clone(&inner));
        tokio::spawn(async move {
            axum::serve(listener, app)
                .await
                .expect("serve the fake catalogue");
        });
        let key_file = std::env::temp_dir().join(format!(
            "runway-site-test-key-{}-{}",
            std::process::id(),
            unique()
        ));
        std::fs::write(&key_file, format!("{KEY}\n")).expect("write the key file");
        Self {
            base_url: format!("http://{address}"),
            inner,
            key_file,
        }
    }

    /// The file `RUNWAY_SITE_CATALOGUE_KEY_FILE` points at.
    pub fn key_file(&self) -> PathBuf {
        self.key_file.clone()
    }

    /// The Images every call answers with.
    pub fn set_images(&self, images: Vec<Value>) {
        self.inner.images.lock().expect("the images").0 = images;
    }

    /// The page cursor every call answers with.
    pub fn set_next_cursor(&self, next: Option<String>) {
        self.inner.images.lock().expect("the images").1 = next;
    }

    /// The Designers every index call answers with.
    pub fn set_designers(&self, designers: Vec<Value>) {
        self.inner.designers.lock().expect("the designers").0 = designers;
    }

    /// The Designer page cursor every index call answers with.
    pub fn set_designers_next_cursor(&self, next: Option<String>) {
        self.inner.designers.lock().expect("the designers").1 = next;
    }

    /// One Designer's detail, answered by its id and any alias given for it.
    pub fn set_designer(&self, id: i64, detail: Value) {
        self.inner
            .designer_details
            .lock()
            .expect("the designer details")
            .insert(id, detail);
    }

    /// Answer every call with 500.
    pub fn fail(&self) {
        *self.inner.fail.lock().expect("the failure flag") = true;
    }

    /// Answer every call only after the client's timeout.
    pub fn hang(&self) {
        *self.inner.hang.lock().expect("the hang flag") = true;
    }

    /// Every call received so far, oldest first.
    pub fn requests(&self) -> Vec<Recorded> {
        self.inner.requests.lock().expect("the requests").clone()
    }
}

impl Drop for FakeCatalogue {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.key_file);
    }
}

async fn images(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    record(&inner, "/v1/images", &headers, query);
    if *inner.hang.lock().expect("the hang flag") {
        tokio::time::sleep(HANG).await;
    }
    if *inner.fail.lock().expect("the failure flag") {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let (items, next_cursor) = inner.images.lock().expect("the images").clone();
    Json(json!({ "items": items, "next_cursor": next_cursor })).into_response()
}

async fn designers(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    record(&inner, "/v1/designers", &headers, query);
    if *inner.hang.lock().expect("the hang flag") {
        tokio::time::sleep(HANG).await;
    }
    if *inner.fail.lock().expect("the failure flag") {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let (items, next_cursor) = inner.designers.lock().expect("the designers").clone();
    Json(json!({ "items": items, "next_cursor": next_cursor })).into_response()
}

async fn one_designer(
    State(inner): State<Arc<Inner>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    record(&inner, &format!("/v1/designers/{id}"), &headers, query);
    if *inner.hang.lock().expect("the hang flag") {
        tokio::time::sleep(HANG).await;
    }
    if *inner.fail.lock().expect("the failure flag") {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let Ok(id) = id.parse::<i64>() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    match inner
        .designer_details
        .lock()
        .expect("the designer details")
        .get(&id)
    {
        Some(detail) => Json(detail.clone()).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn cities(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    Query(query): Query<Vec<(String, String)>>,
) -> Response {
    record(&inner, "/v1/cities", &headers, query);
    if *inner.hang.lock().expect("the hang flag") {
        tokio::time::sleep(HANG).await;
    }
    if *inner.fail.lock().expect("the failure flag") {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    Json(json!({
        "items": [
            { "id": 3, "name": "Paris", "country": "France" },
            { "id": 9, "name": "Milan", "country": "Italy" }
        ],
        "next_cursor": null
    }))
    .into_response()
}

fn record(inner: &Inner, path: &str, headers: &HeaderMap, query: Vec<(String, String)>) {
    inner.requests.lock().expect("the requests").push(Recorded {
        path: path.to_string(),
        query,
        authorization: headers
            .get("authorization")
            .and_then(|value| value.to_str().ok())
            .map(ToString::to_string),
    });
}

/// One Image in the Catalogue API's shape.
pub fn image(id: i64) -> Value {
    json!({
        "id": id,
        "position": 0,
        "image_collection": { "id": 40 + id, "kind": "runway" },
        "collection": {
            "id": 400 + id,
            "designer": { "id": 7, "name": "A Designer" },
            "season": { "year": 2026, "term": "spring_summer" },
            "category": "ready_to_wear",
            "gender": "women",
            "city": { "id": 3, "name": "Paris", "country": "France" }
        },
        "renditions": {
            "thumbnail": {
                "url": format!("https://catalogue.test/v1/renditions/aa{id}"),
                "width": 300,
                "height": 450,
                "byte_size": 1234,
                "content_type": "image/jpeg"
            },
            "full": {
                "url": format!("https://catalogue.test/v1/renditions/bb{id}"),
                "width": 1200,
                "height": 1800,
                "byte_size": 90000,
                "content_type": "image/jpeg"
            }
        }
    })
}

/// One Designer in the Catalogue API's list shape, with its Cover absent.
pub fn designer(id: i64, name: &str) -> Value {
    json!({ "id": id, "name": name, "cover": null })
}

/// One Collection in the Catalogue API's Designer detail shape.
#[derive(Debug, Clone, Copy)]
pub struct Collection<'a> {
    /// The Collection's id.
    pub id: i64,
    /// Its Designer.
    pub designer: Designer<'a>,
    /// Its Season.
    pub season: Season<'a>,
    /// Its Category, such as `ready_to_wear`.
    pub category: &'a str,
    /// Its Gender: `women` or `men`.
    pub gender: &'a str,
    /// The City it was shown in, or `None` when the catalogue does not know.
    pub city: Option<City<'a>>,
}

/// One Designer as a Collection names it.
#[derive(Debug, Clone, Copy)]
pub struct Designer<'a> {
    /// The Designer's id.
    pub id: i64,
    /// The Designer's name.
    pub name: &'a str,
}

/// A Collection's Season: the year and its term.
#[derive(Debug, Clone, Copy)]
pub struct Season<'a> {
    /// The year it was shown.
    pub year: i16,
    /// Its term, such as `fall_winter`.
    pub term: &'a str,
}

/// The City a Collection was shown in.
#[derive(Debug, Clone, Copy)]
pub struct City<'a> {
    /// The City's id.
    pub id: i64,
    /// The City's name.
    pub name: &'a str,
    /// The City's country.
    pub country: &'a str,
}

/// One Collection in the Catalogue API's Designer detail shape, with its Cover
/// absent.
pub fn collection(fields: Collection<'_>) -> Value {
    json!({
        "id": fields.id,
        "designer": { "id": fields.designer.id, "name": fields.designer.name },
        "season": { "year": fields.season.year, "term": fields.season.term },
        "category": fields.category,
        "gender": fields.gender,
        "city": fields.city.map(|city| json!({
            "id": city.id, "name": city.name, "country": city.country
        })),
        "cover": null
    })
}

/// One Designer with its Collections, in the Catalogue API's detail shape.
pub fn designer_detail(id: i64, name: &str, collections: &[Value]) -> Value {
    json!({ "id": id, "name": name, "cover": null, "collections": collections })
}

fn unique() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    NEXT.fetch_add(1, Ordering::Relaxed) + 1
}

/// A query as a map, for tests that only care which values were forwarded.
pub fn params(recorded: &Recorded) -> HashMap<String, String> {
    recorded.query.iter().cloned().collect()
}
