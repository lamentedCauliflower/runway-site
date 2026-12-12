//! `runway-site`: the site's backend. Logging is set up in the library, so
//! this is only the entry point.

use std::process::ExitCode;

#[tokio::main]
async fn main() -> ExitCode {
    runway_site::run().await
}
