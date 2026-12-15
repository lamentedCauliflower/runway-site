//! The HTTP side of `runway-site`: the `OpenAPI` document and the open
//! account paths are public, the rest of `/api` needs a live session, and
//! everything outside `/api` is the UI, served from `ui/`.

use std::sync::Arc;

use axum::routing::{any, get, patch, post, put};
use axum::{Json, Router, middleware};
use utoipa::openapi::OpenApi;

use crate::accounts;
use crate::boards;
use crate::catalogue;
use crate::csrf;
use crate::error;
use crate::me;
use crate::openapi;
use crate::sessions;
use crate::state::AppState;
use crate::ui;

/// The whole backend. `/api/openapi.json`, sign-up, sign-in, verification and
/// password reset are public; the rest of `/api` waits for a live session.
/// Everything outside `/api` is the UI: a file of `ui/` by name, and `index.html`
/// for every path whose last segment has no dot.
pub fn router(state: Arc<AppState>) -> Router {
    let signed_in = Router::new()
        .route("/sign-out", post(sessions::sign_out))
        .route(
            "/me",
            get(sessions::me)
                .patch(me::change_display_name)
                .delete(me::delete_account),
        )
        .route("/me/password", put(me::change_password))
        .route("/images", get(catalogue::images))
        .route("/images/{id}", get(catalogue::image))
        .route(
            "/image-collections/{id}/images",
            get(catalogue::image_collection_images),
        )
        .route("/collections/{id}", get(catalogue::collection))
        .route(
            "/images/{id}/like",
            put(catalogue::like_image).delete(catalogue::unlike_image),
        )
        .route("/likes", get(catalogue::likes))
        .route(
            "/boards",
            get(boards::list_boards).post(boards::create_board),
        )
        .route(
            "/boards/{id}",
            patch(boards::rename_board).delete(boards::delete_board),
        )
        .route("/boards/{id}/saves", get(boards::board_saves))
        .route(
            "/boards/{id}/saves/{image_id}",
            put(boards::save_image).delete(boards::unsave_image),
        )
        .route("/cities", get(catalogue::cities))
        .route("/seasons", get(catalogue::seasons))
        .route("/designers", get(catalogue::designers))
        .route("/designers/{id}", get(catalogue::designer))
        .route("/me/email", post(accounts::request_email_change))
        .route("/me/email/confirm", post(accounts::confirm_email_change))
        .route_layer(middleware::from_fn_with_state(
            Arc::clone(&state),
            sessions::require_session,
        ));

    let csrf_state = Arc::clone(&state);
    let ui = get(ui::serve).layer(middleware::from_fn_with_state(
        Arc::clone(&state),
        ui::harden,
    ));
    let api = Router::new()
        .route("/openapi.json", get(document))
        .route("/sign-up", post(accounts::sign_up))
        .route("/verify-email", post(accounts::verify_email))
        .route("/verify-email/resend", post(accounts::resend))
        .route("/password-reset", post(accounts::request_password_reset))
        .route(
            "/password-reset/confirm",
            post(accounts::confirm_password_reset),
        )
        .route("/sign-in", post(sessions::sign_in))
        .merge(signed_in)
        .layer(middleware::from_fn_with_state(
            Arc::clone(&csrf_state),
            csrf::guard,
        ))
        .fallback(any(unauthorized))
        .with_state(state);

    // `nest` sends the empty rest path to the top-level fallback, so the API
    // root needs a route of its own in both spellings, guarded like the rest.
    let api_root = Router::new()
        .route("/api", any(unauthorized))
        .route("/api/", any(unauthorized))
        .route_layer(middleware::from_fn_with_state(csrf_state, csrf::guard));

    Router::new()
        .nest("/api", api)
        .merge(api_root)
        .fallback_service(ui)
}

async fn document() -> Json<OpenApi> {
    Json(openapi::document())
}

async fn unauthorized() -> axum::response::Response {
    error::unauthorized()
}
