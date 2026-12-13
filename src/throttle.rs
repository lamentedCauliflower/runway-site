//! The in-memory limits that slow guessing and mail flooding.
//!
//! Each account path has a limiter per client IP and one per email address. The
//! address's limiter counts every request for that address, whether or not it
//! has an account, so a 429 says nothing about the account. The client IP is
//! the peer, or the right-most `X-Forwarded-For` entry when the peer is a
//! trusted proxy.

use std::net::{IpAddr, SocketAddr};
use std::num::NonZeroU32;
use std::time::Duration;

use axum::http::HeaderMap;
use governor::clock::{Clock, DefaultClock};
use governor::state::keyed::DefaultKeyedStateStore;
use governor::{Quota, RateLimiter};
use sha2::{Digest, Sha256};

use crate::settings::Settings;

/// One keyed rate limiter, as `governor` builds it.
type Keyed<K> = RateLimiter<K, DefaultKeyedStateStore<K>, DefaultClock>;

/// The limiter pair of one account path.
struct Endpoint {
    by_ip: Keyed<IpAddr>,
    by_address: Keyed<[u8; 32]>,
}

impl Endpoint {
    fn new(by_ip: Quota, by_address: Quota) -> Self {
        Self {
            by_ip: RateLimiter::keyed(by_ip),
            by_address: RateLimiter::keyed(by_address),
        }
    }

    fn check(&self, ip: IpAddr, address: &str) -> Result<(), Duration> {
        if let Err(not_until) = self.by_ip.check_key(&ip) {
            return Err(not_until.wait_time_from(DefaultClock::default().now()));
        }
        if let Err(not_until) = self.by_address.check_key(&address_key(address)) {
            return Err(not_until.wait_time_from(DefaultClock::default().now()));
        }
        Ok(())
    }
}

// The address is folded the way sign-up stores it, so every spelling of one
// address shares a limit, and hashed so a request adds at most 32 bytes to the
// limiter's map: it is otherwise as long as the body it arrived in.
fn address_key(address: &str) -> [u8; 32] {
    Sha256::digest(address.trim().to_ascii_lowercase().as_bytes()).into()
}

/// The limiters of the four paths that need one, each tracked on its own.
pub struct Limits {
    sign_up: Endpoint,
    sign_in: Endpoint,
    resend: Endpoint,
    reset: Endpoint,
}

impl Limits {
    /// Builds one pair of limiters per endpoint from the settings.
    pub fn new(settings: &Settings) -> Self {
        let by_ip = quota(
            settings.rate_limit_ip_requests,
            settings.rate_limit_ip_seconds,
        );
        let by_address = quota(
            settings.rate_limit_address_requests,
            settings.rate_limit_address_seconds,
        );
        Self {
            sign_up: Endpoint::new(by_ip, by_address),
            sign_in: Endpoint::new(by_ip, by_address),
            resend: Endpoint::new(by_ip, by_address),
            reset: Endpoint::new(by_ip, by_address),
        }
    }

    /// Counts a sign-up, or says how long to wait.
    pub fn sign_up(&self, ip: IpAddr, address: &str) -> Result<(), Duration> {
        self.sign_up.check(ip, address)
    }

    /// Counts a sign-in, or says how long to wait.
    pub fn sign_in(&self, ip: IpAddr, address: &str) -> Result<(), Duration> {
        self.sign_in.check(ip, address)
    }

    /// Counts a verification resend, or says how long to wait.
    pub fn resend(&self, ip: IpAddr, address: &str) -> Result<(), Duration> {
        self.resend.check(ip, address)
    }

    /// Counts a reset request, or says how long to wait.
    pub fn reset(&self, ip: IpAddr, address: &str) -> Result<(), Duration> {
        self.reset.check(ip, address)
    }
}

// `N` requests in `seconds`: a burst of `N`, then one every `seconds / N`.
fn quota(requests: u32, seconds: u64) -> Quota {
    let burst = NonZeroU32::new(requests).unwrap_or(NonZeroU32::MIN);
    let period = Duration::from_secs(seconds) / burst.get();
    Quota::with_period(period)
        .unwrap_or_else(|| Quota::per_second(NonZeroU32::MIN))
        .allow_burst(burst)
}

/// The client's address: the peer, unless a trusted proxy forwarded it.
pub fn client_ip(peer: SocketAddr, headers: &HeaderMap, trusted: &[IpAddr]) -> IpAddr {
    if !trusted.contains(&peer.ip()) {
        return peer.ip();
    }
    headers
        .get_all("x-forwarded-for")
        .iter()
        .next_back()
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.rsplit(',').next())
        .and_then(|value| value.trim().parse().ok())
        .unwrap_or(peer.ip())
}

#[cfg(test)]
mod tests {
    use super::address_key;

    #[test]
    fn an_address_key_is_fixed_size_and_ignores_spelling() {
        let key = address_key("  Ada@Example.com ");
        assert_eq!(key.len(), 32);
        assert_eq!(key, address_key("ada@example.com"));
        assert_ne!(key, address_key("bob@example.com"));
    }
}
