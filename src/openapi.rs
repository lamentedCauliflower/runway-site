//! The `OpenAPI` 3 document, generated from the handlers' types.

use utoipa::OpenApi;
use utoipa::openapi::OpenApi as Document;
use utoipa::openapi::security::{ApiKey, ApiKeyValue, SecurityScheme};

use crate::accounts::{Accepted, ResendRequest, SignUpRequest, Verified, VerifyEmailRequest};
use crate::error::{ErrorBody, ErrorDetail};
use crate::me::{ChangePasswordRequest, DeleteAccountRequest, DisplayNameRequest};
use crate::passwords::PASSWORD_GUIDANCE;
use crate::sessions::{SESSION_COOKIE, SignInRequest, SignedInUser};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "runway-site API",
        version = "0.1.0",
        description = "The site's JSON API. Sign-up, sign-in, verification and the OpenAPI document are readable without sign-in; every other path needs the session cookie. An unsafe request must have a JSON body and a same-origin Sec-Fetch-Site or Origin header."
    ),
    paths(
        crate::accounts::sign_up,
        crate::accounts::verify_email,
        crate::accounts::resend,
        crate::sessions::sign_in,
        crate::sessions::sign_out,
        crate::sessions::me,
        crate::me::change_display_name,
        crate::me::change_password,
        crate::me::delete_account
    ),
    components(schemas(
        ErrorBody,
        ErrorDetail,
        SignUpRequest,
        VerifyEmailRequest,
        ResendRequest,
        Accepted,
        Verified,
        SignInRequest,
        SignedInUser,
        DisplayNameRequest,
        ChangePasswordRequest,
        DeleteAccountRequest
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
         `Origin` matching the public URL.\n\nPasswords: {PASSWORD_GUIDANCE}",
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
