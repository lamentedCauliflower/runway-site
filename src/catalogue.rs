//! The Catalogue API client, the Feed, the City filter's values, the Designer
//! index and a Designer's page.
//!
//! One Declared Client's key is read from a file at start and sent as a bearer
//! token. A call that fails answers 502 and one that runs past the timeout
//! answers 504, except the Feed's filter and the Designer index's cursor,
//! which the Catalogue API refuses with a 400 that is the site's own 400;
//! nothing is cached. The Feed's cursor is
//! the site's own, and carries the shuffle seed and the Catalogue API's cursor
//! so that a client only follows cursors. Every Image in a page is marked with
//! the signed-in User's Like and the ids of their Boards that hold it, in one
//! query.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use anyhow::Context;
use axum::Json;
use axum::extract::{Extension, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use rand_core::{OsRng, RngCore};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::error::{self, ErrorBody};
use crate::sessions::SessionUser;
use crate::settings::Settings;
use crate::state::AppState;

/// The Feed's default order, and the kind it shows unless asked otherwise.
const DEFAULT_KIND: &str = "runway";

/// The most Images one page may ask for, so one batch call covers it.
const PAGE_MAX_LIMIT: i64 = 100;

/// The Images one page holds unless asked for another size.
const PAGE_DEFAULT_LIMIT: i64 = 50;

/// The widest mark time a cursor may name, in microseconds since the epoch,
/// so a crafted cursor cannot overflow the database's timestamp range.
const IMAGE_CURSOR_MIN: i64 = -200_000_000_000_000_000;
const IMAGE_CURSOR_MAX: i64 = 200_000_000_000_000_000;

/// What the Catalogue API holds of one Image, plus the signed-in User's marks.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImageItem {
    /// The Image's id.
    pub id: i64,
    /// The 0-based position in the Image Collection.
    pub position: i32,
    /// The Image Collection it belongs to.
    pub image_collection: ImageCollectionItem,
    /// The Collection it belongs to.
    pub collection: CollectionItem,
    /// Its two Renditions, with absolute URLs and sizes.
    pub renditions: ImageRenditions,
    /// Whether the signed-in User Liked it.
    #[serde(default)]
    pub liked: bool,
    /// The ids of the signed-in User's Boards that hold it.
    #[serde(default)]
    pub board_ids: Vec<i64>,
}

/// One of a Collection's Image Collections.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImageCollectionItem {
    /// The Image Collection's id.
    pub id: i64,
    /// What kind of Image Collection it is, such as `runway`.
    pub kind: String,
}

/// One Collection with its Image Collections.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CollectionDetail {
    /// The survivor's id, which a merged id resolves to.
    pub id: i64,
    /// Its Designer.
    pub designer: DesignerItem,
    /// Its Season.
    pub season: SeasonItem,
    /// Its Category, such as `ready_to_wear`.
    pub category: String,
    /// Its Gender: `women` or `men`.
    pub gender: String,
    /// The City it was shown in, or `null` when the catalogue does not know.
    pub city: Option<CityItem>,
    /// The Image that stands for the Collection, or `null` when it has no
    /// visible Image.
    #[schema(required = true)]
    pub cover: Option<ImageItem>,
    /// The Image Collections of it and of the Collections merged into it.
    pub image_collections: Vec<ImageCollectionItem>,
}

/// A Collection, in an Image item, which carries no Cover.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CollectionItem {
    /// The Collection's id, which a merged id resolves to.
    pub id: i64,
    /// Its Designer.
    pub designer: DesignerItem,
    /// Its Season.
    pub season: SeasonItem,
    /// Its Category, such as `ready_to_wear`.
    pub category: String,
    /// Its Gender: `women` or `men`.
    pub gender: String,
    /// The City it was shown in, or `null` when the catalogue does not know.
    pub city: Option<CityItem>,
}

/// A Collection in a Designer's page, with its Cover.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CollectionWithCover {
    /// The Collection's id, which a merged id resolves to.
    pub id: i64,
    /// Its Designer.
    pub designer: DesignerItem,
    /// Its Season.
    pub season: SeasonItem,
    /// Its Category, such as `ready_to_wear`.
    pub category: String,
    /// Its Gender: `women` or `men`.
    pub gender: String,
    /// The City it was shown in, or `null` when the catalogue does not know.
    pub city: Option<CityItem>,
    /// The Image that stands for the Collection, or `null` when it has no
    /// visible Image.
    #[schema(required = true)]
    pub cover: Option<ImageItem>,
}

/// One Designer in a list, such as an Image's Collection.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DesignerItem {
    /// The database id, which a merged Designer's id resolves to.
    pub id: i64,
    /// The Designer's name as the catalogue stores it.
    pub name: String,
}

/// One Designer in a list, with its Cover.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DesignerWithCover {
    /// The database id, which a merged Designer's id resolves to.
    pub id: i64,
    /// The Designer's name as the catalogue stores it.
    pub name: String,
    /// The Image that stands for the Designer, or `null` when it has no
    /// visible Collection with one.
    #[schema(required = true)]
    pub cover: Option<ImageItem>,
}

/// A page of Designers and where to continue.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DesignerList {
    /// The page's Designers, in the Catalogue API's order.
    pub items: Vec<DesignerWithCover>,
    /// The Catalogue API's opaque cursor of the next page, or `null` on the
    /// last page.
    pub next_cursor: Option<String>,
}

/// One Designer with its Collections, newest Season first.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct DesignerDetail {
    /// The surviving Designer's id, which a merged Designer's id resolves to.
    pub id: i64,
    /// The Designer's name as the catalogue stores it.
    pub name: String,
    /// The Image that stands for the Designer, or `null` when it has no
    /// visible Collection with one.
    #[schema(required = true)]
    pub cover: Option<ImageItem>,
    /// The visible Collections, newest Season first.
    pub collections: Vec<CollectionWithCover>,
}

/// The Designer index's query: the search text and the Catalogue API's cursor.
#[derive(Debug, Deserialize)]
pub struct DesignerQuery {
    /// Search text; the Catalogue API ranks the closest name first.
    pub q: Option<String>,
    /// The Catalogue API's opaque cursor of the previous page's `next_cursor`.
    pub cursor: Option<String>,
}

/// A Collection's Season: the year and its term.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SeasonItem {
    /// The year, from 1900 to 2100.
    pub year: i16,
    /// The term, such as `spring_summer`.
    pub term: String,
}

/// A City a Collection was shown in.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CityItem {
    /// The City's id, which the Collection filter takes.
    pub id: i64,
    /// The city's name.
    pub name: String,
    /// The country's name.
    pub country: String,
}

/// One stored size of an Image.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImageRendition {
    /// The Rendition's absolute URL.
    pub url: String,
    /// Its width in pixels.
    pub width: i32,
    /// Its height in pixels.
    pub height: i32,
    /// The size of its bytes.
    pub byte_size: i64,
    /// Its MIME type.
    pub content_type: String,
}

/// An Image's thumbnail and full Renditions.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImageRenditions {
    /// The thumbnail Rendition.
    pub thumbnail: ImageRendition,
    /// The full Rendition.
    pub full: ImageRendition,
}

/// A page of Images and where to continue.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ImageList {
    /// The page's Images, with the signed-in User's marks.
    pub items: Vec<ImageItem>,
    /// The site's opaque cursor of the next page, or `null` on the last page.
    pub next_cursor: Option<String>,
}

/// Every City, so a UI can offer the filter.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CityList {
    /// The Cities, in name order.
    pub items: Vec<CityItem>,
    /// Always `null`: the Cities are never paged.
    pub next_cursor: Option<String>,
}

/// Every Season that has a visible Collection, so a UI can offer the filter.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SeasonList {
    /// The Seasons, newest first.
    pub items: Vec<SeasonItem>,
    /// Always `null`: the Seasons are never paged.
    pub next_cursor: Option<String>,
}

/// A paged catalogue page's query.
#[derive(Debug, Deserialize)]
pub struct PageQuery {
    /// The site's opaque cursor of the previous page's `next_cursor`.
    pub cursor: Option<String>,
}

/// A page of Images, as the Likes list and a Board's Saves take it: the page
/// size and the site's cursor.
#[derive(Debug, Deserialize)]
pub struct ImagePageQuery {
    /// The most Images to return, 1 to 100; 50 when absent.
    pub limit: Option<String>,
    /// The site's opaque cursor of the previous page's `next_cursor`.
    pub cursor: Option<String>,
}

/// The site's cursor for a place among Images: the time in microseconds since
/// the epoch and the Image id that breaks a tie in time.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ImageCursor {
    pub(crate) t: i64,
    pub(crate) i: i64,
}

/// The first page of a User's Likes, newest first.
const LIKES_FIRST: &str = "SELECT image_id, (extract(epoch FROM liked_at) * 1000000)::bigint
   FROM image_like
  WHERE user_id = $1
  ORDER BY liked_at DESC, image_id DESC
  LIMIT $2";

/// The next page of a User's Likes, below the cursor.
const LIKES_NEXT: &str = "SELECT image_id, (extract(epoch FROM liked_at) * 1000000)::bigint
   FROM image_like
  WHERE user_id = $1
    AND (liked_at, image_id) <
        (timestamptz 'epoch' + $2::bigint * interval '1 microsecond', $3::bigint)
  ORDER BY liked_at DESC, image_id DESC
  LIMIT $4";

/// The Feed's query: the order, the cursor and the Catalogue API's filters.
#[derive(Debug, Deserialize)]
pub struct FeedQuery {
    /// `shuffle` (the default) or `newest`.
    pub order: Option<String>,
    /// The site's opaque cursor of the previous page's `next_cursor`.
    pub cursor: Option<String>,
    /// A Designer's id.
    pub designer: Option<String>,
    /// A Category, such as `ready_to_wear`.
    pub category: Option<String>,
    /// A Gender: `women` or `men`.
    pub gender: Option<String>,
    /// A City's id, as `/api/cities` lists it.
    pub city: Option<String>,
    /// A Season's year, as `/api/seasons` lists it; alone, every Season of
    /// that year.
    pub season_year: Option<String>,
    /// A Season's term, such as `spring_summer`, as `/api/seasons` lists it;
    /// alone, that term in every year.
    pub season_term: Option<String>,
    /// An Image Collection's kind, such as `runway`; `all` for every kind.
    pub kind: Option<String>,
}

/// The order the Feed is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Order {
    Shuffle,
    Newest,
}

impl Order {
    fn parse(value: Option<&str>) -> Result<Self, Response> {
        match value.unwrap_or("shuffle") {
            "shuffle" => Ok(Self::Shuffle),
            "newest" => Ok(Self::Newest),
            other => Err(error::fail(
                StatusCode::BAD_REQUEST,
                "invalid_order",
                &format!("order must be shuffle or newest: {other:?}"),
            )),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Shuffle => "shuffle",
            Self::Newest => "newest",
        }
    }
}

/// The site's cursor: the shuffle seed and the Catalogue API's cursor.
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Cursor {
    seed: Option<u64>,
    cursor: Option<String>,
}

/// The Catalogue API's client: its base URL, one Declared Client's key, and the
/// timeout.
#[derive(Clone)]
pub struct CatalogueClient {
    http: reqwest::Client,
    base_url: String,
    key: Option<String>,
}

// The key must never reach a log.
fn redacted(key: Option<&str>) -> Option<&'static str> {
    key.map(|_| "<redacted>")
}

impl std::fmt::Debug for CatalogueClient {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CatalogueClient")
            .field("http", &self.http)
            .field("base_url", &self.base_url)
            .field("key", &redacted(self.key.as_deref()))
            .finish()
    }
}

impl CatalogueClient {
    /// Reads the key and builds the HTTP client.
    ///
    /// # Errors
    /// Returns an error when `RUNWAY_SITE_CATALOGUE_KEY_FILE` cannot be read or
    /// is empty, or when the HTTP client cannot be built.
    pub fn new(settings: &Settings) -> anyhow::Result<Self> {
        let key = match &settings.catalogue_key_file {
            Some(path) => {
                let key = std::fs::read_to_string(path)
                    .with_context(|| {
                        format!("reading RUNWAY_SITE_CATALOGUE_KEY_FILE {}", path.display())
                    })?
                    .trim()
                    .to_string();
                if key.is_empty() {
                    anyhow::bail!("RUNWAY_SITE_CATALOGUE_KEY_FILE {} is empty", path.display());
                }
                Some(key)
            }
            None => None,
        };
        let http = reqwest::Client::builder()
            .timeout(Duration::from_millis(settings.catalogue_timeout_ms))
            .build()
            .context("building the Catalogue API client")?;
        Ok(Self {
            http,
            base_url: settings.catalogue_url.trim_end_matches('/').to_string(),
            key,
        })
    }

    /// One `GET` of the Catalogue API, parsed as `T`.
    ///
    /// # Errors
    /// Returns a timeout when the call runs past the timeout, a failure when
    /// the API answers with anything but a success, and an unavailable error
    /// for a connection or body failure.
    pub async fn get<T: DeserializeOwned>(
        &self,
        path: &str,
        query: &[(&str, String)],
    ) -> Result<T, CatalogueError> {
        let mut request = self
            .http
            .get(format!("{}{path}", self.base_url))
            .query(query);
        if let Some(key) = &self.key {
            request = request.bearer_auth(key);
        }
        let response = request
            .send()
            .await
            .map_err(|err| CatalogueError::transport(&err))?;
        let status = response.status();
        if !status.is_success() {
            return Err(CatalogueError::Failure(status));
        }
        response
            .json::<T>()
            .await
            .map_err(|err| CatalogueError::transport(&err))
    }
}

/// Why a Catalogue API call failed.
#[derive(Debug)]
pub enum CatalogueError {
    /// The call ran past the timeout.
    Timeout,
    /// The API answered with a status that is not a success.
    Failure(StatusCode),
    /// The connection failed or the body was not the shape expected.
    Unavailable(String),
}

impl CatalogueError {
    fn transport(err: &reqwest::Error) -> Self {
        if err.is_timeout() {
            Self::Timeout
        } else {
            Self::Unavailable(err.to_string())
        }
    }
}

/// The response a failed call answers with: 504 for a timeout, 502 otherwise.
fn failed(err: CatalogueError) -> Response {
    match err {
        CatalogueError::Timeout => {
            tracing::error!(error = ?err, "the Catalogue API timed out");
            error::fail(
                StatusCode::GATEWAY_TIMEOUT,
                "catalogue_timeout",
                "the catalogue did not answer in time",
            )
        }
        other => {
            tracing::error!(error = ?other, "the Catalogue API failed");
            error::fail(
                StatusCode::BAD_GATEWAY,
                "catalogue_failure",
                "the catalogue could not be read",
            )
        }
    }
}

/// The Feed's answer to a failed Catalogue API call: a refused filter is the
/// client's mistake, so 400, and every other failure is unchanged.
fn feed_failed(err: CatalogueError) -> Response {
    match err {
        CatalogueError::Failure(StatusCode::BAD_REQUEST) => {
            tracing::debug!("the Catalogue API refused a Feed filter");
            error::fail(
                StatusCode::BAD_REQUEST,
                "invalid_filter",
                "one of the filters is not a value the catalogue knows",
            )
        }
        other => failed(other),
    }
}

/// The Designer index's answer to a failed Catalogue API call: a refused
/// cursor is the client's mistake, so 400, and every other failure is
/// unchanged.
fn designers_failed(err: CatalogueError) -> Response {
    match err {
        CatalogueError::Failure(StatusCode::BAD_REQUEST) => {
            tracing::debug!("the Catalogue API refused a Designer index cursor");
            malformed_cursor()
        }
        other => failed(other),
    }
}

/// The Feed: the visible Images, shuffled or newest first, narrowed by the
/// filters, with the signed-in User's marks.
///
/// # Errors
/// Returns 400 for an order, cursor or id filter it cannot read, or for a
/// filter value the Catalogue API refuses, 502 when the Catalogue API fails,
/// 504 when it times out, and 500 when the database fails.
#[utoipa::path(
    get,
    path = "/api/images",
    params(
        ("order" = Option<String>, Query, description = "`shuffle`, the default, or `newest`."),
        ("cursor" = Option<String>, Query, description = "The site's opaque cursor of the previous page's next_cursor; absent for the first page."),
        ("designer" = Option<i64>, Query, description = "A Designer's id; the Images of Designers merged into it count too."),
        ("category" = Option<String>, Query, description = "The Category, such as `ready_to_wear`."),
        ("gender" = Option<String>, Query, description = "The Gender: `women` or `men`."),
        ("city" = Option<i64>, Query, description = "A City's id, as /api/cities lists it."),
        ("season_year" = Option<i16>, Query, description = "A Season's year, as /api/seasons lists it; alone, every Season of that year. With season_term, one Season."),
        ("season_term" = Option<String>, Query, description = "A Season's term, such as `spring_summer`, as /api/seasons lists it; alone, that term in every year. With season_year, one Season."),
        ("kind" = Option<String>, Query, description = "The Image Collection's kind, such as `runway`; `all` for every kind. `runway` when absent."),
    ),
    responses(
        (status = 200, description = "A page of the Feed", body = ImageList),
        (status = 400, description = "The order, cursor or id filter cannot be read, or a filter value is not one the catalogue knows", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn images(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<FeedQuery>,
) -> Response {
    let order = match Order::parse(query.order.as_deref()) {
        Ok(order) => order,
        Err(response) => return response,
    };
    let cursor = match query.cursor.as_deref() {
        Some(value) => match decode_cursor(value) {
            Ok(cursor) => Some(cursor),
            Err(response) => return response,
        },
        None => None,
    };
    let designer = match id_filter("designer", query.designer.as_deref()) {
        Ok(designer) => designer,
        Err(response) => return response,
    };
    let city = match id_filter("city", query.city.as_deref()) {
        Ok(city) => city,
        Err(response) => return response,
    };
    let seed = match order {
        Order::Shuffle => {
            if let Some(cursor) = &cursor {
                match cursor.seed {
                    Some(seed) => Some(seed),
                    None => return malformed_cursor(),
                }
            } else {
                let mut rng = OsRng;
                Some(rng.next_u64())
            }
        }
        Order::Newest => None,
    };

    let mut params = vec![("order", order.as_str().to_string())];
    if let Some(seed) = seed {
        params.push(("seed", seed.to_string()));
    }
    if let Some(cursor) = cursor.and_then(|cursor| cursor.cursor) {
        params.push(("cursor", cursor));
    }
    for (name, value) in [
        ("designer", designer.map(|id| id.to_string())),
        ("category", non_empty(query.category)),
        ("gender", non_empty(query.gender)),
        ("city", city.map(|id| id.to_string())),
        ("season_year", non_empty(query.season_year)),
        ("season_term", non_empty(query.season_term)),
    ] {
        if let Some(value) = value {
            params.push((name, value));
        }
    }
    let kind = non_empty(query.kind).unwrap_or_else(|| DEFAULT_KIND.to_string());
    if kind != "all" {
        params.push(("kind", kind));
    }

    let page: ImageList = match state.catalogue.get("/v1/images", &params).await {
        Ok(page) => page,
        Err(err) => return feed_failed(err),
    };
    let mut page = page;
    match mark(&state, session.user_id, &mut page.items).await {
        Ok(()) => {}
        Err(err) => {
            tracing::error!(error = %err, "marking the Feed's Images");
            return error::internal();
        }
    }
    page.next_cursor = page.next_cursor.map(|next| {
        encode_cursor(&Cursor {
            seed,
            cursor: Some(next),
        })
    });
    Json(page).into_response()
}

/// The A to Z Designer index, or the Designers closest to `q`, paged by the
/// Catalogue API's cursor. Each Designer's Cover carries the signed-in User's
/// marks.
///
/// # Errors
/// Returns 400 for a cursor the Catalogue API cannot read, 502 when the
/// Catalogue API fails, 504 when it times out, and 500 when the database
/// fails.
#[utoipa::path(
    get,
    path = "/api/designers",
    params(
        ("q" = Option<String>, Query, description = "Search text; the Catalogue API ranks the closest name first."),
        ("cursor" = Option<String>, Query, description = "The Catalogue API's opaque cursor of the previous page's next_cursor; absent for the first page."),
    ),
    responses(
        (status = 200, description = "A page of Designers", body = DesignerList),
        (status = 400, description = "The Catalogue API cannot read the cursor", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn designers(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<DesignerQuery>,
) -> Response {
    let mut params = Vec::new();
    if let Some(q) = query.q.as_deref().map(str::trim).filter(|q| !q.is_empty()) {
        params.push(("q", q.to_string()));
    }
    if let Some(cursor) = query.cursor {
        params.push(("cursor", cursor));
    }
    let mut page: DesignerList = match state.catalogue.get("/v1/designers", &params).await {
        Ok(page) => page,
        Err(err) => return designers_failed(err),
    };
    if let Err(err) = mark_covers(
        &state,
        session.user_id,
        page.items
            .iter_mut()
            .filter_map(|designer| designer.cover.as_mut()),
    )
    .await
    {
        tracing::error!(error = %err, "marking the Designer index's Covers");
        return error::internal();
    }
    Json(page).into_response()
}

/// One Designer with its Collections, newest Season first. A merged id answers
/// with its survivor; an unknown or Hidden one is 404. Its Cover and its
/// Collections' Covers carry the signed-in User's marks.
///
/// # Errors
/// Returns 404 when the Catalogue API does not know the Designer, 502 when it
/// fails, 504 when it times out, and 500 when the database fails.
#[utoipa::path(
    get,
    path = "/api/designers/{id}",
    params(
        ("id" = i64, Path, description = "The Designer's id; a merged id answers with its survivor."),
    ),
    responses(
        (status = 200, description = "The Designer and its Collections", body = DesignerDetail),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "The Designer is unknown or Hidden", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn designer(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Response {
    // Parsing here keeps a path from reaching another Catalogue API endpoint.
    let Ok(id) = id.parse::<i64>() else {
        return unknown_designer();
    };
    let mut detail: DesignerDetail = match state
        .catalogue
        .get(&format!("/v1/designers/{id}"), &[])
        .await
    {
        Ok(detail) => detail,
        Err(CatalogueError::Failure(StatusCode::NOT_FOUND)) => return unknown_designer(),
        Err(err) => return failed(err),
    };
    if let Err(err) = mark_covers(
        &state,
        session.user_id,
        detail.cover.iter_mut().chain(
            detail
                .collections
                .iter_mut()
                .filter_map(|item| item.cover.as_mut()),
        ),
    )
    .await
    {
        tracing::error!(error = %err, "marking a Designer page's Covers");
        return error::internal();
    }
    Json(detail).into_response()
}

fn unknown_designer() -> Response {
    error::fail(
        StatusCode::NOT_FOUND,
        "not_found",
        "the Designer does not exist",
    )
}

/// The City filter's values, from the Catalogue API.
///
/// # Errors
/// Returns 502 when the Catalogue API fails and 504 when it times out.
#[utoipa::path(
    get,
    path = "/api/cities",
    responses(
        (status = 200, description = "Every City", body = CityList),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn cities(State(state): State<Arc<AppState>>) -> Response {
    match state.catalogue.get::<CityList>("/v1/cities", &[]).await {
        Ok(cities) => Json(cities).into_response(),
        Err(err) => failed(err),
    }
}

/// The Season filter's values, newest first, from the Catalogue API.
///
/// # Errors
/// Returns 502 when the Catalogue API fails and 504 when it times out.
#[utoipa::path(
    get,
    path = "/api/seasons",
    responses(
        (status = 200, description = "Every Season that has a visible Collection, newest first", body = SeasonList),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn seasons(State(state): State<Arc<AppState>>) -> Response {
    match state.catalogue.get::<SeasonList>("/v1/seasons", &[]).await {
        Ok(seasons) => Json(seasons).into_response(),
        Err(err) => failed(err),
    }
}

/// A Collection with its Image Collections. Its Cover carries the signed-in
/// User's marks.
///
/// # Errors
/// Returns 404 when the Catalogue API knows no visible Collection, 502 when it
/// fails, 504 when it times out, and 500 when the database fails.
#[utoipa::path(
    get,
    path = "/api/collections/{id}",
    params(
        ("id" = i64, Path, description = "The Collection's id, or the id of one merged into it."),
    ),
    responses(
        (status = 200, description = "The Collection and its Image Collections", body = CollectionDetail),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No visible Collection with that id", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn collection(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Response {
    let Some(id) = catalogue_id(&id) else {
        return not_found();
    };
    let mut collection: CollectionDetail = match state
        .catalogue
        .get(&format!("/v1/collections/{id}"), &[])
        .await
    {
        Ok(collection) => collection,
        Err(err) => return page_failed(err),
    };
    if let Err(err) = mark_covers(&state, session.user_id, collection.cover.iter_mut()).await {
        tracing::error!(error = %err, "marking a Collection's Cover");
        return error::internal();
    }
    Json(collection).into_response()
}

/// An Image Collection's Images in show order, paged.
///
/// # Errors
/// Returns 400 for a cursor it cannot read, 404 when the Catalogue API knows no
/// visible Image Collection, 502 when it fails, 504 when it times out, and 500
/// when the database fails.
#[utoipa::path(
    get,
    path = "/api/image-collections/{id}/images",
    params(
        ("id" = i64, Path, description = "The Image Collection's id."),
        ("cursor" = Option<String>, Query, description = "The site's opaque cursor of the previous page's next_cursor; absent for the first page."),
    ),
    responses(
        (status = 200, description = "A page of the Image Collection's Images", body = ImageList),
        (status = 400, description = "The cursor cannot be read", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No visible Image Collection with that id", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn image_collection_images(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
    Query(query): Query<PageQuery>,
) -> Response {
    let Some(id) = catalogue_id(&id) else {
        return not_found();
    };
    let cursor = match query.cursor.as_deref() {
        Some(value) => match decode_cursor(value) {
            Ok(cursor) => cursor.cursor,
            Err(response) => return response,
        },
        None => None,
    };
    let mut params = Vec::new();
    if let Some(cursor) = &cursor {
        params.push(("cursor", cursor.clone()));
    }
    let mut page: ImageList = match state
        .catalogue
        .get(&format!("/v1/image-collections/{id}/images"), &params)
        .await
    {
        Ok(page) => page,
        Err(err) => return page_failed(err),
    };
    if let Err(err) = mark(&state, session.user_id, &mut page.items).await {
        tracing::error!(error = %err, "marking an Image Collection's Images");
        return error::internal();
    }
    page.next_cursor = page.next_cursor.map(|next| {
        encode_cursor(&Cursor {
            seed: None,
            cursor: Some(next),
        })
    });
    Json(page).into_response()
}

/// One Image with its Designer, Collection and the signed-in User's marks.
///
/// # Errors
/// Returns 404 when the Catalogue API knows no visible Image, 502 when it fails,
/// 504 when it times out, and 500 when the database fails.
#[utoipa::path(
    get,
    path = "/api/images/{id}",
    params(
        ("id" = i64, Path, description = "The Image's id."),
    ),
    responses(
        (status = 200, description = "The Image, its Designer, its Collection and its marks", body = ImageItem),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No visible Image with that id", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn image(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<String>,
) -> Response {
    let Some(id) = catalogue_id(&id) else {
        return not_found();
    };
    let mut image: ImageItem = match state.catalogue.get(&format!("/v1/images/{id}"), &[]).await {
        Ok(image) => image,
        Err(err) => return page_failed(err),
    };
    if let Err(err) = mark(&state, session.user_id, std::slice::from_mut(&mut image)).await {
        tracing::error!(error = %err, "marking an Image");
        return error::internal();
    }
    Json(image).into_response()
}

/// Reads a path id the way the Catalogue API does: anything else is no page.
fn catalogue_id(value: &str) -> Option<i64> {
    value.parse().ok()
}

/// The response for a catalogue page: a 404 passes through, anything else
/// that is not a success is a gateway failure.
fn page_failed(err: CatalogueError) -> Response {
    match err {
        CatalogueError::Failure(StatusCode::NOT_FOUND) => not_found(),
        other => failed(other),
    }
}

fn not_found() -> Response {
    error::fail(
        StatusCode::NOT_FOUND,
        "not_found",
        "the catalogue has no such page",
    )
}

/// Likes an Image, or answers as if it did: a second Like leaves one row.
///
/// # Errors
/// Returns 400 for an Image id that is not positive and 500 when the database
/// fails.
#[utoipa::path(
    put,
    path = "/api/images/{id}/like",
    params(
        ("id" = i64, Path, description = "The Image's id."),
    ),
    responses(
        (status = 204, description = "The Image is Liked"),
        (status = 400, description = "The Image id is not positive", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn like_image(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<i64>,
) -> Response {
    if let Err(response) = positive_image_id(id) {
        return response;
    }
    let result = sqlx::query(
        "INSERT INTO image_like (user_id, image_id) VALUES ($1, $2)
         ON CONFLICT (user_id, image_id) DO NOTHING",
    )
    .bind(session.user_id)
    .bind(id)
    .execute(&state.pool)
    .await;
    if let Err(err) = result {
        tracing::error!(error = %err, "liking an Image");
        return error::internal();
    }
    StatusCode::NO_CONTENT.into_response()
}

/// Removes a Like, or answers as if it did: removing an absent Like is fine.
///
/// # Errors
/// Returns 400 for an Image id that is not positive and 500 when the database
/// fails.
#[utoipa::path(
    delete,
    path = "/api/images/{id}/like",
    params(
        ("id" = i64, Path, description = "The Image's id."),
    ),
    responses(
        (status = 204, description = "The Image is not Liked"),
        (status = 400, description = "The Image id is not positive", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn unlike_image(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<i64>,
) -> Response {
    if let Err(response) = positive_image_id(id) {
        return response;
    }
    let result = sqlx::query("DELETE FROM image_like WHERE user_id = $1 AND image_id = $2")
        .bind(session.user_id)
        .bind(id)
        .execute(&state.pool)
        .await;
    if let Err(err) = result {
        tracing::error!(error = %err, "removing a Like");
        return error::internal();
    }
    StatusCode::NO_CONTENT.into_response()
}

/// The signed-in User's Likes, newest first, paged by the site's keyset cursor.
/// The Images come from one batch call, and an id the Catalogue API reports as
/// `missing` is left out while its row keeps the cursor going.
///
/// # Errors
/// Returns 400 for a malformed cursor or limit, 502 when the Catalogue API
/// fails, 504 when it times out, and 500 when the database fails.
#[utoipa::path(
    get,
    path = "/api/likes",
    params(
        ("limit" = Option<i64>, Query, description = "The most Likes to return, 1 to 100; 50 when absent."),
        ("cursor" = Option<String>, Query, description = "The site's opaque cursor of the previous page's next_cursor; absent for the first page."),
    ),
    responses(
        (status = 200, description = "A page of the User's Likes, newest first", body = ImageList),
        (status = 400, description = "The cursor or limit cannot be read", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn likes(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Query(query): Query<ImagePageQuery>,
) -> Response {
    let limit = match page_limit(query.limit.as_deref()) {
        Ok(limit) => limit,
        Err(response) => return response,
    };
    let cursor = match query.cursor.as_deref() {
        Some(value) => match decode_image_cursor(value) {
            Ok(cursor) => Some(cursor),
            Err(response) => return response,
        },
        None => None,
    };
    match marked_page(
        &state,
        session.user_id,
        session.user_id,
        limit,
        cursor,
        LIKES_FIRST,
        LIKES_NEXT,
    )
    .await
    {
        Ok(page) => Json(page).into_response(),
        Err(response) => response,
    }
}

/// One page of a User's marks newest first, from `first` or `next`: each binds
/// the owner id as `$1`, `next` binds the cursor as `$2` and `$3`, and both
/// bind the fetch size last. The Images come from one batch call with the
/// User's marks, and an id the Catalogue API reports as `missing` is left out
/// while its row keeps the cursor going.
pub(crate) async fn marked_page(
    state: &AppState,
    user_id: i64,
    owner_id: i64,
    limit: i64,
    cursor: Option<ImageCursor>,
    first: &'static str,
    next: &'static str,
) -> Result<ImageList, Response> {
    let fetch = limit + 1;
    let rows: Result<Vec<(i64, i64)>, sqlx::Error> = match &cursor {
        Some(cursor) => {
            sqlx::query_as(next)
                .bind(owner_id)
                .bind(cursor.t)
                .bind(cursor.i)
                .bind(fetch)
                .fetch_all(&state.pool)
                .await
        }
        None => {
            sqlx::query_as(first)
                .bind(owner_id)
                .bind(fetch)
                .fetch_all(&state.pool)
                .await
        }
    };
    let mut rows = match rows {
        Ok(rows) => rows,
        Err(err) => {
            tracing::error!(error = %err, "reading a page of marks");
            return Err(error::internal());
        }
    };
    let page_size = usize::try_from(limit).expect("a page limit fits a usize");
    let next_cursor = if rows.len() > page_size {
        rows.truncate(page_size);
        rows.last().map(|(image_id, marked_at)| {
            encode_image_cursor(&ImageCursor {
                t: *marked_at,
                i: *image_id,
            })
        })
    } else {
        None
    };
    let ids: Vec<i64> = rows.iter().map(|(image_id, _)| *image_id).collect();
    let items = images_of(state, user_id, &ids).await?;
    Ok(ImageList { items, next_cursor })
}

/// The Images of these ids from one `/v1/images/batch` call, with the signed-in
/// User's marks; no ids is no call.
pub(crate) async fn images_of(
    state: &AppState,
    user_id: i64,
    ids: &[i64],
) -> Result<Vec<ImageItem>, Response> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let ids = ids
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(",");
    let batch: ImageBatch = match state
        .catalogue
        .get("/v1/images/batch", &[("ids", ids)])
        .await
    {
        Ok(batch) => batch,
        Err(err) => return Err(failed(err)),
    };
    let mut items = batch.items;
    if let Err(err) = mark(state, user_id, &mut items).await {
        tracing::error!(error = %err, "marking a page of Images");
        return Err(error::internal());
    }
    Ok(items)
}

/// The items one `/v1/images/batch` call served; the `missing` ids need no
/// handling here, since leaving them out is the whole point.
#[derive(Debug, Deserialize)]
struct ImageBatch {
    items: Vec<ImageItem>,
}

pub(crate) fn positive_image_id(id: i64) -> Result<(), Response> {
    if id > 0 {
        Ok(())
    } else {
        Err(error::fail(
            StatusCode::BAD_REQUEST,
            "invalid_image",
            "the Image id must be greater than zero",
        ))
    }
}

pub(crate) fn page_limit(value: Option<&str>) -> Result<i64, Response> {
    match value {
        None | Some("") => Ok(PAGE_DEFAULT_LIMIT),
        Some(value) => match value.parse::<i64>() {
            Ok(limit) if (1..=PAGE_MAX_LIMIT).contains(&limit) => Ok(limit),
            _ => Err(error::fail(
                StatusCode::BAD_REQUEST,
                "invalid_limit",
                &format!("limit must be 1 to {PAGE_MAX_LIMIT}: {value:?}"),
            )),
        },
    }
}

/// Adds each Image's Like and Board ids from one query over `image_like` and
/// `save`.
async fn mark(state: &AppState, user_id: i64, items: &mut [ImageItem]) -> Result<(), sqlx::Error> {
    mark_covers(state, user_id, items.iter_mut()).await
}

/// Adds the Like and Board ids of each Cover Image from one query, so a page's
/// Images and Covers are marked together.
async fn mark_covers<'a>(
    state: &AppState,
    user_id: i64,
    covers: impl IntoIterator<Item = &'a mut ImageItem>,
) -> Result<(), sqlx::Error> {
    let covers: Vec<&mut ImageItem> = covers.into_iter().collect();
    if covers.is_empty() {
        return Ok(());
    }
    let ids: Vec<i64> = covers.iter().map(|item| item.id).collect();
    let rows: Vec<(i64, bool, Vec<i64>)> = sqlx::query_as(
        "SELECT ids.image_id,
                coalesce(ids.image_id = ANY(liked.liked_ids), false) AS liked,
                coalesce(held.board_ids, ARRAY[]::bigint[]) AS board_ids
           FROM unnest($2::bigint[]) AS ids(image_id)
           LEFT JOIN (
             SELECT array_agg(image_id) AS liked_ids
               FROM image_like
              WHERE user_id = $1 AND image_id = ANY($2::bigint[])
           ) AS liked ON true
           LEFT JOIN (
             SELECT s.image_id,
                    array_agg(s.board_id ORDER BY s.board_id) AS board_ids
               FROM board AS b
               JOIN LATERAL (
                 SELECT board_id, image_id
                   FROM save
                  WHERE save.board_id = b.id
                    AND save.image_id = ANY($2::bigint[])
                  OFFSET 0
               ) AS s ON true
              WHERE b.user_id = $1
              GROUP BY s.image_id
           ) AS held ON held.image_id = ids.image_id",
    )
    .bind(user_id)
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let marks: HashMap<i64, (bool, Vec<i64>)> = rows
        .into_iter()
        .map(|(id, liked, board_ids)| (id, (liked, board_ids)))
        .collect();
    for item in covers {
        if let Some((liked, board_ids)) = marks.get(&item.id) {
            item.liked = *liked;
            item.board_ids.clone_from(board_ids);
        }
    }
    Ok(())
}

/// An empty filter value is absent: a GET form sends an unset control as `""`,
/// and the Catalogue API would refuse it.
fn non_empty(value: Option<String>) -> Option<String> {
    value.filter(|value| !value.is_empty())
}

/// Reads an id filter, treating an empty value as absent.
fn id_filter(name: &str, value: Option<&str>) -> Result<Option<i64>, Response> {
    match value {
        None | Some("") => Ok(None),
        Some(value) => value.parse().map(Some).map_err(|_| {
            error::fail(
                StatusCode::BAD_REQUEST,
                "invalid_filter",
                &format!("{name} must be an id: {value:?}"),
            )
        }),
    }
}

fn encode_cursor(cursor: &Cursor) -> String {
    hex::encode(serde_json::to_vec(cursor).expect("a cursor serialises"))
}

pub(crate) fn encode_image_cursor(cursor: &ImageCursor) -> String {
    hex::encode(serde_json::to_vec(cursor).expect("a cursor serialises"))
}

pub(crate) fn decode_image_cursor(value: &str) -> Result<ImageCursor, Response> {
    let cursor: ImageCursor = hex::decode(value)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(malformed_cursor)?;
    if !(IMAGE_CURSOR_MIN..=IMAGE_CURSOR_MAX).contains(&cursor.t) || cursor.i <= 0 {
        return Err(malformed_cursor());
    }
    Ok(cursor)
}

fn decode_cursor(value: &str) -> Result<Cursor, Response> {
    hex::decode(value)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .ok_or_else(malformed_cursor)
}

fn malformed_cursor() -> Response {
    error::fail(
        StatusCode::BAD_REQUEST,
        "invalid_cursor",
        "cursor is not one this site gave out",
    )
}

#[cfg(test)]
mod tests {
    use std::sync::Mutex;

    use super::*;

    /// Collects a subscriber's output, so a test can read the log.
    struct LogBuf(Arc<Mutex<Vec<u8>>>);

    impl std::io::Write for LogBuf {
        fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
            self.0.lock().expect("the log").extend_from_slice(buf);
            Ok(buf.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_refused_filter_is_400_and_not_logged_as_a_failure() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let subscriber = tracing_subscriber::fmt()
            .with_ansi(false)
            .with_max_level(tracing::Level::TRACE)
            .with_writer({
                let log = Arc::clone(&log);
                move || LogBuf(Arc::clone(&log))
            })
            .finish();

        let response = tracing::subscriber::with_default(subscriber, || {
            feed_failed(CatalogueError::Failure(StatusCode::BAD_REQUEST))
        });
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        let log = log.lock().expect("the log");
        let log = String::from_utf8(log.clone()).expect("the log is UTF-8");
        assert!(log.contains("refused a Feed filter"), "{log}");
        assert!(!log.contains("the Catalogue API failed"), "{log}");
    }

    #[test]
    fn a_refused_cursor_is_400_and_not_logged_as_a_failure() {
        let log = Arc::new(Mutex::new(Vec::new()));
        let subscriber = tracing_subscriber::fmt()
            .with_ansi(false)
            .with_max_level(tracing::Level::TRACE)
            .with_writer({
                let log = Arc::clone(&log);
                move || LogBuf(Arc::clone(&log))
            })
            .finish();

        let response = tracing::subscriber::with_default(subscriber, || {
            designers_failed(CatalogueError::Failure(StatusCode::BAD_REQUEST))
        });
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);

        let log = log.lock().expect("the log");
        let log = String::from_utf8(log.clone()).expect("the log is UTF-8");
        assert!(log.contains("refused a Designer index cursor"), "{log}");
        assert!(!log.contains("the Catalogue API failed"), "{log}");
    }

    #[test]
    fn the_key_is_redacted() {
        let key = Some("a-declared-clients-key".to_string());
        assert_eq!(redacted(key.as_deref()), Some("<redacted>"));
        assert_eq!(redacted(None), None);
    }

    #[test]
    fn a_cursor_round_trips_and_rubbish_is_refused() {
        let cursor = Cursor {
            seed: Some(42),
            cursor: Some("upstream".to_string()),
        };
        let decoded = decode_cursor(&encode_cursor(&cursor)).expect("a cursor this site gave out");
        assert_eq!(decoded.seed, Some(42));
        assert_eq!(decoded.cursor.as_deref(), Some("upstream"));
        assert!(decode_cursor("zz").is_err());
    }
}
