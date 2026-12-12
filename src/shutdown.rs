//! Stopping `runway-site`: SIGTERM stops the server cleanly, so the process
//! exits 0.

use std::io;

use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::watch;

/// A stop requested by SIGTERM. Cloning one gives another handle on the same
/// request.
#[derive(Debug, Clone)]
pub struct Shutdown {
    requested: watch::Receiver<bool>,
}

/// Install the signal handler and return the handle that watches it. The
/// SIGTERM handler is installed before this returns, so a failure is an `Err`
/// and a later signal is never lost to the default action.
///
/// # Errors
/// Returns the error when the process cannot install its signal handler.
pub fn install() -> io::Result<Shutdown> {
    let mut sigterm = signal(SignalKind::terminate())?;
    let (sender, requested) = watch::channel(false);
    // Detached on purpose: it must outlive every handle that watches the
    // request, it ends with the process, and aborting it would hand the next
    // signal back to the default action.
    tokio::spawn(async move {
        sigterm.recv().await;
        tracing::info!(step = "stop", signal = "SIGTERM", "shutting down");
        let _ = sender.send(true);
    });
    Ok(Shutdown { requested })
}

impl Shutdown {
    /// Whether a stop has already been requested.
    pub fn requested(&self) -> bool {
        *self.requested.borrow()
    }

    /// Wait until a stop is requested; returns at once if one already is.
    pub async fn wait(&mut self) {
        if self.requested() {
            return;
        }
        let _ = self.requested.changed().await;
    }
}
