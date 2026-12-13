//! Boards, a User's named and private sets of Images, and Saves, one Image on
//! one Board.
//!
//! A Board belongs to the User who made it: every call names the Board and that
//! User together, so another User's Board is 404 as if it did not exist
//! (ADR 0004). Saving and removing a Save are idempotent, and one Image may be
//! on several Boards. A Board's Saves are listed newest first, paged by the
//! site's keyset cursor, and their Images come from one batch call. The Boards
//! list carries each Board's count and cover, the covers from batched calls.

use std::collections::HashMap;
use std::sync::Arc;

use axum::Json;
use axum::extract::{Extension, Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;

use crate::accounts::valid_board_name;
use crate::catalogue::{
    ImageCursor, ImageItem, ImageList, ImagePageQuery, decode_image_cursor, images_of, marked_page,
    page_limit, positive_image_id,
};
use crate::error::{self, ErrorBody};
use crate::sessions::SessionUser;
use crate::state::AppState;

/// The User's Boards with their count and newest Save, in the list's order:
/// Boards with a Save by its newest, then Boards with no Save by creation.
const BOARDS: &str = "SELECT b.id, b.name,
       s.saves,
       s.newest_image_id,
       s.newest_saved_at
  FROM board AS b
  LEFT JOIN LATERAL (
    SELECT count(*) AS saves,
           (array_agg(image_id ORDER BY saved_at DESC, image_id DESC))[1]
             AS newest_image_id,
           (array_agg((extract(epoch FROM saved_at) * 1000000)::bigint
                      ORDER BY saved_at DESC, image_id DESC))[1]
             AS newest_saved_at
      FROM save
     WHERE save.board_id = b.id
  ) AS s ON true
 WHERE b.user_id = $1
 ORDER BY s.newest_saved_at IS NULL,
          coalesce(s.newest_saved_at,
                   (extract(epoch FROM b.created_at) * 1000000)::bigint) DESC,
          b.id DESC";

/// The Save below a Board's candidate: the next one to try for a cover.
const SAVES_BEFORE: &str = "SELECT image_id, (extract(epoch FROM saved_at) * 1000000)::bigint
   FROM save
  WHERE board_id = $1
    AND (saved_at, image_id) <
        (timestamptz 'epoch' + $2::bigint * interval '1 microsecond', $3::bigint)
  ORDER BY saved_at DESC, image_id DESC
  LIMIT 1";

/// The first page of a Board's Saves, newest first.
const SAVES_FIRST: &str = "SELECT image_id, (extract(epoch FROM saved_at) * 1000000)::bigint
   FROM save
  WHERE board_id = $1
  ORDER BY saved_at DESC, image_id DESC
  LIMIT $2";

/// The next page of a Board's Saves, below the cursor.
const SAVES_NEXT: &str = "SELECT image_id, (extract(epoch FROM saved_at) * 1000000)::bigint
   FROM save
  WHERE board_id = $1
    AND (saved_at, image_id) <
        (timestamptz 'epoch' + $2::bigint * interval '1 microsecond', $3::bigint)
  ORDER BY saved_at DESC, image_id DESC
  LIMIT $4";

/// A Board as the API shows it.
#[derive(Debug, Serialize, ToSchema)]
pub struct BoardItem {
    /// The Board's id.
    pub id: i64,
    /// The name the User gave it.
    pub name: String,
}

/// One Board in the Boards list: its count of Saves and its cover.
#[derive(Debug, Serialize, ToSchema)]
pub struct BoardSummary {
    /// The Board's id.
    pub id: i64,
    /// The name the User gave it.
    pub name: String,
    /// How many Saves it holds.
    pub save_count: i64,
    /// Its newest Save whose Image is not missing, with the User's marks; null
    /// when it has none.
    pub cover: Option<ImageItem>,
}

/// The signed-in User's Boards.
#[derive(Debug, Serialize, ToSchema)]
pub struct BoardList {
    /// The Boards, most recently Saved to first; a Board with no Save last, by
    /// creation.
    pub items: Vec<BoardSummary>,
}

/// The name to create or rename a Board with.
#[derive(Debug, Deserialize, ToSchema)]
pub struct BoardRequest {
    /// The Board's name: 1 to 100 characters with no control characters,
    /// trimmed and NFC-normalised.
    pub name: String,
}

/// One Board with the save and cover still to resolve, or its cover.
struct BoardRow {
    id: i64,
    name: String,
    save_count: i64,
    /// The next Save to try as the cover.
    next: Option<ImageCursor>,
    cover: Option<ImageItem>,
}

/// One row of `BOARDS`: the Board's id, name, count, newest Image id and time.
type ListedBoard = (i64, String, i64, Option<i64>, Option<i64>);

/// The signed-in User's Boards, most recently Saved to first. A Board with no
/// Save goes last, by creation. Each carries its count of Saves and its cover:
/// its newest Save whose Image is not `missing`.
///
/// # Errors
/// Returns 502 when the Catalogue API fails, 504 when it times out, and 500
/// when the database fails.
#[utoipa::path(
    get,
    path = "/api/boards",
    responses(
        (status = 200, description = "The User's Boards, most recently Saved to first", body = BoardList),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn list_boards(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
) -> Response {
    let rows: Result<Vec<ListedBoard>, sqlx::Error> = sqlx::query_as(BOARDS)
        .bind(session.user_id)
        .fetch_all(&state.pool)
        .await;
    let mut boards: Vec<BoardRow> = match rows {
        Ok(rows) => rows
            .into_iter()
            .map(
                |(id, name, save_count, newest_image_id, newest_saved_at)| BoardRow {
                    id,
                    name,
                    save_count,
                    next: newest_saved_at
                        .zip(newest_image_id)
                        .map(|(t, i)| ImageCursor { t, i }),
                    cover: None,
                },
            )
            .collect(),
        Err(err) => return internal(&err, "listing the User's Boards"),
    };
    if let Err(response) = add_covers(&state, session.user_id, &mut boards).await {
        return response;
    }
    Json(BoardList {
        items: boards
            .into_iter()
            .map(|board| BoardSummary {
                id: board.id,
                name: board.name,
                save_count: board.save_count,
                cover: board.cover,
            })
            .collect(),
    })
    .into_response()
}

/// Fills each Board's cover from the Catalogue API. A round asks once for every
/// remaining candidate, so the list costs one batch call per round of missing
/// Images, not one per Board.
async fn add_covers(
    state: &AppState,
    user_id: i64,
    boards: &mut [BoardRow],
) -> Result<(), Response> {
    let mut pending: HashMap<i64, ImageCursor> = boards
        .iter()
        .filter_map(|board| board.next.map(|next| (board.id, next)))
        .collect();
    let mut covers: HashMap<i64, ImageItem> = HashMap::new();
    while !pending.is_empty() {
        let ids: Vec<i64> = pending.values().map(|cursor| cursor.i).collect();
        let mut found: HashMap<i64, ImageItem> = HashMap::new();
        for chunk in ids.chunks(100) {
            for item in images_of(state, user_id, chunk).await? {
                found.insert(item.id, item);
            }
        }
        let mut next = HashMap::new();
        for (board_id, cursor) in pending {
            if let Some(item) = found.get(&cursor.i) {
                covers.insert(board_id, item.clone());
            } else if let Some(before) = next_save(state, board_id, cursor).await? {
                next.insert(board_id, before);
            }
        }
        pending = next;
    }
    for board in boards {
        board.cover = covers.remove(&board.id);
    }
    Ok(())
}

/// The Save before `cursor` on a Board, or none when that was its last one.
async fn next_save(
    state: &AppState,
    board_id: i64,
    cursor: ImageCursor,
) -> Result<Option<ImageCursor>, Response> {
    let row: Result<Option<(i64, i64)>, sqlx::Error> = sqlx::query_as(SAVES_BEFORE)
        .bind(board_id)
        .bind(cursor.t)
        .bind(cursor.i)
        .fetch_optional(&state.pool)
        .await;
    match row {
        Ok(row) => Ok(row.map(|(i, t)| ImageCursor { t, i })),
        Err(err) => {
            tracing::error!(error = %err, "reading the next Save for a cover");
            Err(error::internal())
        }
    }
}

/// Creates a Board for the signed-in User.
///
/// # Errors
/// Returns 409 when the User already has a Board of that name, 422 when the
/// name is refused, and 500 when the database fails.
#[utoipa::path(
    post,
    path = "/api/boards",
    request_body = BoardRequest,
    responses(
        (status = 201, description = "The Board is made", body = BoardItem),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 409, description = "The User already has a Board of that name", body = ErrorBody),
        (status = 422, description = "The Board name is refused", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn create_board(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Json(request): Json<BoardRequest>,
) -> Response {
    let Some(name) = valid_board_name(&request.name) else {
        return invalid_name();
    };
    let made: Result<(i64, String), sqlx::Error> =
        sqlx::query_as("INSERT INTO board (user_id, name) VALUES ($1, $2) RETURNING id, name")
            .bind(session.user_id)
            .bind(&name)
            .fetch_one(&state.pool)
            .await;
    match made {
        Ok((id, name)) => (StatusCode::CREATED, Json(BoardItem { id, name })).into_response(),
        Err(err) if is_name_taken(&err) => name_taken(),
        Err(err) => internal(&err, "creating a Board"),
    }
}

/// Renames one of the signed-in User's Boards.
///
/// # Errors
/// Returns 404 for a Board that is not the User's, 409 when the User already
/// has a Board of that name, 422 when the name is refused, and 500 when the
/// database fails.
#[utoipa::path(
    patch,
    path = "/api/boards/{id}",
    params(
        ("id" = i64, Path, description = "The Board's id."),
    ),
    request_body = BoardRequest,
    responses(
        (status = 200, description = "The Board is renamed", body = BoardItem),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No such Board of this User", body = ErrorBody),
        (status = 409, description = "The User already has a Board of that name", body = ErrorBody),
        (status = 422, description = "The Board name is refused", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn rename_board(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<i64>,
    Json(request): Json<BoardRequest>,
) -> Response {
    let Some(name) = valid_board_name(&request.name) else {
        return invalid_name();
    };
    let renamed: Result<Option<(i64, String)>, sqlx::Error> = sqlx::query_as(
        "UPDATE board SET name = $1 WHERE id = $2 AND user_id = $3 RETURNING id, name",
    )
    .bind(&name)
    .bind(id)
    .bind(session.user_id)
    .fetch_optional(&state.pool)
    .await;
    match renamed {
        Ok(Some((id, name))) => Json(BoardItem { id, name }).into_response(),
        Ok(None) => not_found(),
        Err(err) if is_name_taken(&err) => name_taken(),
        Err(err) => internal(&err, "renaming a Board"),
    }
}

/// Deletes one of the signed-in User's Boards, and its Saves with it.
///
/// # Errors
/// Returns 404 for a Board that is not the User's and 500 when the database
/// fails.
#[utoipa::path(
    delete,
    path = "/api/boards/{id}",
    params(
        ("id" = i64, Path, description = "The Board's id."),
    ),
    responses(
        (status = 204, description = "The Board is gone"),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No such Board of this User", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn delete_board(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<i64>,
) -> Response {
    let deleted = sqlx::query("DELETE FROM board WHERE id = $1 AND user_id = $2")
        .bind(id)
        .bind(session.user_id)
        .execute(&state.pool)
        .await;
    match deleted {
        Ok(result) if result.rows_affected() > 0 => StatusCode::NO_CONTENT.into_response(),
        Ok(_) => not_found(),
        Err(err) => internal(&err, "deleting a Board"),
    }
}

/// Saves an Image to one of the signed-in User's Boards, or answers as if it
/// did: a second Save leaves one row.
///
/// # Errors
/// Returns 400 for an Image id that is not positive, 404 for a Board that is
/// not the User's, and 500 when the database fails.
#[utoipa::path(
    put,
    path = "/api/boards/{id}/saves/{image_id}",
    params(
        ("id" = i64, Path, description = "The Board's id."),
        ("image_id" = i64, Path, description = "The Image's id."),
    ),
    responses(
        (status = 204, description = "The Image is on the Board"),
        (status = 400, description = "The Image id is not positive", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No such Board of this User", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn save_image(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path((id, image_id)): Path<(i64, i64)>,
) -> Response {
    match owned(&state, session.user_id, id).await {
        Ok(true) => {}
        Ok(false) => return not_found(),
        Err(err) => return internal(&err, "reading a Board"),
    }
    if let Err(response) = positive_image_id(image_id) {
        return response;
    }
    let saved = sqlx::query(
        "INSERT INTO save (board_id, image_id) VALUES ($1, $2)
         ON CONFLICT (board_id, image_id) DO NOTHING",
    )
    .bind(id)
    .bind(image_id)
    .execute(&state.pool)
    .await;
    match saved {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(err) if is_foreign_key(&err, "save_board_id_fkey") => not_found(),
        Err(err) => internal(&err, "Saving an Image"),
    }
}

/// Removes an Image from one of the signed-in User's Boards, or answers as if
/// it did: removing an absent Save is fine.
///
/// # Errors
/// Returns 404 for a Board that is not the User's and 500 when the database
/// fails.
#[utoipa::path(
    delete,
    path = "/api/boards/{id}/saves/{image_id}",
    params(
        ("id" = i64, Path, description = "The Board's id."),
        ("image_id" = i64, Path, description = "The Image's id."),
    ),
    responses(
        (status = 204, description = "The Image is not on the Board"),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No such Board of this User", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn unsave_image(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path((id, image_id)): Path<(i64, i64)>,
) -> Response {
    match owned(&state, session.user_id, id).await {
        Ok(true) => {}
        Ok(false) => return not_found(),
        Err(err) => return internal(&err, "reading a Board"),
    }
    let removed = sqlx::query("DELETE FROM save WHERE board_id = $1 AND image_id = $2")
        .bind(id)
        .bind(image_id)
        .execute(&state.pool)
        .await;
    match removed {
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => internal(&err, "removing a Save"),
    }
}

/// A Board's Saves, newest first, paged by the site's keyset cursor. The
/// Images come from one batch call, and an id the Catalogue API reports as
/// `missing` is left out while its row keeps the cursor going.
///
/// # Errors
/// Returns 400 for a malformed cursor or limit, 404 for a Board that is not the
/// User's, 502 when the Catalogue API fails, 504 when it times out, and 500
/// when the database fails.
#[utoipa::path(
    get,
    path = "/api/boards/{id}/saves",
    params(
        ("id" = i64, Path, description = "The Board's id."),
        ("limit" = Option<i64>, Query, description = "The most Saves to return, 1 to 100; 50 when absent."),
        ("cursor" = Option<String>, Query, description = "The site's opaque cursor of the previous page's next_cursor; absent for the first page."),
    ),
    responses(
        (status = 200, description = "A page of the Board's Saves, newest first", body = ImageList),
        (status = 400, description = "The cursor or limit cannot be read", body = ErrorBody),
        (status = 401, description = "No live session", body = ErrorBody),
        (status = 404, description = "No such Board of this User", body = ErrorBody),
        (status = 502, description = "The Catalogue API failed", body = ErrorBody),
        (status = 504, description = "The Catalogue API timed out", body = ErrorBody),
        (status = 500, description = "The request failed", body = ErrorBody)
    ),
    security(("session" = []))
)]
pub async fn board_saves(
    State(state): State<Arc<AppState>>,
    Extension(session): Extension<SessionUser>,
    Path(id): Path<i64>,
    Query(query): Query<ImagePageQuery>,
) -> Response {
    match owned(&state, session.user_id, id).await {
        Ok(true) => {}
        Ok(false) => return not_found(),
        Err(err) => return internal(&err, "reading a Board"),
    }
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
        id,
        limit,
        cursor,
        SAVES_FIRST,
        SAVES_NEXT,
    )
    .await
    {
        Ok(page) => Json(page).into_response(),
        Err(response) => response,
    }
}

/// Whether the Board is the User's; another User's Board is no Board at all.
async fn owned(state: &AppState, user_id: i64, id: i64) -> Result<bool, sqlx::Error> {
    sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM board WHERE id = $1 AND user_id = $2)")
        .bind(id)
        .bind(user_id)
        .fetch_one(&state.pool)
        .await
}

fn is_name_taken(err: &sqlx::Error) -> bool {
    err.as_database_error()
        .and_then(sqlx::error::DatabaseError::constraint)
        == Some("board_user_name_key")
}

fn is_foreign_key(err: &sqlx::Error, name: &str) -> bool {
    err.as_database_error()
        .and_then(sqlx::error::DatabaseError::constraint)
        == Some(name)
}

fn invalid_name() -> Response {
    error::fail(
        StatusCode::UNPROCESSABLE_ENTITY,
        "invalid_name",
        "the Board name must be 1 to 100 characters with no control characters",
    )
}

fn name_taken() -> Response {
    error::fail(
        StatusCode::CONFLICT,
        "board_name_taken",
        "you already have a Board of that name",
    )
}

fn not_found() -> Response {
    error::fail(StatusCode::NOT_FOUND, "not_found", "no such Board of yours")
}

fn internal(err: &sqlx::Error, doing: &str) -> Response {
    tracing::error!(error = %err, "the database failed while {doing}");
    error::internal()
}
