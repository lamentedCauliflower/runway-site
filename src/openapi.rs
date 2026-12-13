//! The `OpenAPI` 3 document, generated from the handlers' types.

use utoipa::OpenApi;
use utoipa::openapi::OpenApi as Document;

use crate::accounts::{Accepted, ResendRequest, SignUpRequest, Verified, VerifyEmailRequest};
use crate::error::{ErrorBody, ErrorDetail};
use crate::passwords::PASSWORD_GUIDANCE;

#[derive(OpenApi)]
#[openapi(
    info(
        title = "runway-site API",
        version = "0.1.0",
        description = "The site's JSON API. Sign-up and verification are readable without sign-in; every other path is not."
    ),
    paths(
        crate::accounts::sign_up,
        crate::accounts::verify_email,
        crate::accounts::resend
    ),
    components(schemas(
        ErrorBody,
        ErrorDetail,
        SignUpRequest,
        VerifyEmailRequest,
        ResendRequest,
        Accepted,
        Verified
    ))
)]
struct ApiDoc;

/// The document; later tickets add their paths and schemas.
pub fn document() -> Document {
    let mut document = ApiDoc::openapi();
    document.info.description = Some(format!(
        "{}\n\nPasswords: {PASSWORD_GUIDANCE}",
        document.info.description.unwrap_or_default()
    ));
    document
}
