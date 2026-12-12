//! The `OpenAPI` 3 document, generated from the handlers' types.

use utoipa::OpenApi;
use utoipa::openapi::OpenApi as Document;

use crate::error::{ErrorBody, ErrorDetail};

#[derive(OpenApi)]
#[openapi(
    info(
        title = "runway-site API",
        version = "0.1.0",
        description = "The site's JSON API. Only the `OpenAPI` document is readable without sign-in."
    ),
    components(schemas(ErrorBody, ErrorDetail))
)]
struct ApiDoc;

/// The document; later tickets add their paths and schemas.
pub fn document() -> Document {
    ApiDoc::openapi()
}
