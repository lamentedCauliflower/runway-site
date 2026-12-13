//! The `OpenAPI` 3 document, generated from the handlers' types.

use utoipa::OpenApi;
use utoipa::openapi::OpenApi as Document;
use utoipa::openapi::security::{ApiKey, ApiKeyValue, SecurityScheme};

use crate::accounts::{
    Accepted, ConfirmEmailChangeRequest, ConfirmPasswordResetRequest, EmailChangeRequest,
    EmailChanged, PasswordReset, PasswordResetRequest, ResendRequest, SignUpRequest, Verified,
    VerifyEmailRequest,
};
use crate::boards::{BoardItem, BoardList, BoardRequest, BoardSummary};
use crate::catalogue::{
    CityItem, CityList, CollectionDetail, CollectionItem, CollectionWithCover, DesignerDetail,
    DesignerItem, DesignerList, DesignerWithCover, ImageCollectionItem, ImageItem, ImageList,
    ImageRendition, ImageRenditions, SeasonItem, SeasonList,
};
use crate::error::{ErrorBody, ErrorDetail};
use crate::me::{ChangePasswordRequest, DeleteAccountRequest, DisplayNameRequest};
use crate::passwords::PASSWORD_GUIDANCE;
use crate::sessions::{SESSION_COOKIE, SignInRequest, SignedInUser};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "runway-site API",
        version = "0.1.0",
        description = "The site's JSON API. Sign-up, sign-in, verification, password reset and the OpenAPI document are readable without sign-in; every other path needs the session cookie. An unsafe request must have a JSON body and a same-origin Sec-Fetch-Site or Origin header."
    ),
    paths(
        crate::accounts::sign_up,
        crate::accounts::verify_email,
        crate::accounts::resend,
        crate::accounts::request_password_reset,
        crate::accounts::confirm_password_reset,
        crate::sessions::sign_in,
        crate::sessions::sign_out,
        crate::sessions::me,
        crate::me::change_display_name,
        crate::me::change_password,
        crate::me::delete_account,
        crate::catalogue::images,
        crate::catalogue::image,
        crate::catalogue::image_collection_images,
        crate::catalogue::collection,
        crate::catalogue::like_image,
        crate::catalogue::unlike_image,
        crate::catalogue::likes,
        crate::catalogue::cities,
        crate::catalogue::seasons,
        crate::catalogue::designers,
        crate::catalogue::designer,
        crate::accounts::request_email_change,
        crate::accounts::confirm_email_change,
        crate::boards::create_board,
        crate::boards::list_boards,
        crate::boards::rename_board,
        crate::boards::delete_board,
        crate::boards::board_saves,
        crate::boards::save_image,
        crate::boards::unsave_image
    ),
    components(schemas(
        ErrorBody,
        ErrorDetail,
        SignUpRequest,
        VerifyEmailRequest,
        ResendRequest,
        PasswordResetRequest,
        ConfirmPasswordResetRequest,
        PasswordReset,
        Accepted,
        Verified,
        SignInRequest,
        SignedInUser,
        DisplayNameRequest,
        ChangePasswordRequest,
        DeleteAccountRequest,
        ImageItem,
        ImageList,
        ImageCollectionItem,
        CollectionDetail,
        CollectionItem,
        CollectionWithCover,
        DesignerItem,
        DesignerWithCover,
        DesignerList,
        DesignerDetail,
        SeasonItem,
        SeasonList,
        ImageRendition,
        ImageRenditions,
        CityItem,
        CityList,
        BoardItem,
        BoardList,
        BoardSummary,
        BoardRequest,
        EmailChangeRequest,
        ConfirmEmailChangeRequest,
        EmailChanged
    ))
)]
struct ApiDoc;

/// The document; later tickets add their paths and schemas.
pub fn document() -> Document {
    let mut document = ApiDoc::openapi();
    document.info.description = Some(format!(
        "{}\n\nSessions: the `{SESSION_COOKIE}` cookie is `Secure`, `HttpOnly`, \
         `SameSite=Lax` and `Path=/`, and expires with the session. Unsafe \
         methods require a JSON body and a same-origin `Sec-Fetch-Site`, or an \
         `Origin` matching the public URL.\n\nCatalogue paths answer 502 when \
         the Catalogue API fails and 504 when it times out.\n\nPasswords: {PASSWORD_GUIDANCE}",
        document.info.description.unwrap_or_default()
    ));
    document
        .components
        .get_or_insert_with(Default::default)
        .add_security_scheme(
            "session",
            SecurityScheme::ApiKey(ApiKey::Cookie(ApiKeyValue::with_description(
                SESSION_COOKIE,
                "The session token set by POST /api/sign-in. Secure, HttpOnly, SameSite=Lax, Path=/, and expires with the session.",
            ))),
        );
    document
}
