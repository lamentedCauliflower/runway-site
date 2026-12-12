//! Stopping `runway-site`: SIGTERM or SIGINT stops the server cleanly, so the
//! process exits 0.

use std::io;

use tokio::signal::unix::{SignalKind, signal};
use tokio::sync::watch;

/// A stop requested by SIGTERM or SIGINT. Cloning one gives another handle on
/// the same request.
#[derive(Debug, Clone)]
pub struct Shutdown {
    requested: watch::Receiver<bool>,
}

/// Install the signal handlers and return the handle that watches them. The
/// SIGTERM handler is installed before this returns, so a failure is an `Err`
/// and a later signal is never lost to the default action.
pub fn install() -> io::Result<Shutdown> {
    let mut sigterm = signal(SignalKind::terminate())?;
    let (sender, requested) = watch::channel(false);
    // Detached on purpose: it must outlive every handle that watches the
    // request, it ends with the process, and aborting it would hand the next
    // signal back to the default action.
    tokio::spawn(async move {
        let cause = tokio::select! {
            _ = sigterm.recv() => "SIGTERM",
            _ = tokio::signal::ctrl_c() => "SIGINT",
        };
        tracing::info!(step = "stop", signal = cause, "shutting down");
        let _ = sender.send(true);
    });
    Ok(Shutdown { requested })
}

impl Shutdown {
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
