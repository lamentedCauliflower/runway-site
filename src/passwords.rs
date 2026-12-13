//! The password policy: the bundled blocklist of common and breached
//! passwords, and the checks that also refuse the site's name and the User's
//! email address.
//!
//! `data/blocklist.txt` ships in the crate, embedded with [`include_str!`], so
//! neither the build nor the tests need the network. Its source, commit and
//! licence are in `data/README.md`, and `scripts/generate-blocklist.sh`
//! reproduces it.

use caseless::default_case_fold_str;
use unicode_normalization::UnicodeNormalization;

/// The shortest password, counted in Unicode code points after NFC.
pub const PASSWORD_MIN: usize = 15;

/// The longest password, so the hash's cost stays bounded.
pub const PASSWORD_MAX: usize = 1024;

/// What NIST SP 800-63B-4 asks the site to tell a User choosing a password.
pub const PASSWORD_GUIDANCE: &str = "Choose a long password you do not use anywhere else, at least 15 characters; a password manager can make and remember one for you.";

/// The site's name, refused as a password as NIST asks for the service's name.
pub const SITE_NAME: &str = "runway-site";

/// The bundled list, one case-folded entry per line, sorted.
static BLOCKLIST: &str = include_str!("../data/blocklist.txt");

/// The bundled list of common and breached passwords, ready to search.
///
/// The entries borrow the text embedded in the binary, so loading it copies no
/// strings: it only records where each of them starts.
pub struct Blocklist {
    entries: Vec<&'static str>,
}

impl Blocklist {
    /// Reads the embedded list. Every entry is sorted, so a lookup is a binary
    /// search over the borrowed lines.
    #[must_use]
    pub fn load() -> Self {
        Self {
            entries: BLOCKLIST.lines().collect(),
        }
    }

    /// How many passwords the list holds.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Whether the list holds no password at all.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Whether this whole password, already case-folded, is on the list.
    #[must_use]
    pub fn contains(&self, folded: &str) -> bool {
        self.entries.binary_search(&folded).is_ok()
    }
}

/// Why a password was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The whole password is on the bundled blocklist.
    Listed,
    /// The whole password is the site's name.
    SiteName,
    /// The password is the User's email address or its local part.
    Email,
}

/// The password as it is compared: NFC then default case folded, so a case
/// variant of a listed password is refused too. The length check is the
/// caller's, in [`PASSWORD_MIN`] code points.
#[must_use]
pub fn normalise(raw: &str) -> String {
    let normalised: String = raw.nfc().collect();
    default_case_fold_str(&normalised)
}

/// Why the site refuses this password, if it does.
///
/// The password is compared whole against the list, never as a fragment of
/// itself, and also refused when it is the site's name and when it is the
/// User's email address or that address's local part.
#[must_use]
pub fn refusal(blocklist: &Blocklist, password: &str, email: &str) -> Option<Refusal> {
    let folded = normalise(password);
    if blocklist.contains(&folded) {
        return Some(Refusal::Listed);
    }
    if folded == normalise(SITE_NAME) {
        return Some(Refusal::SiteName);
    }
    let address = normalise(email.trim());
    let local_part = address
        .split_once('@')
        .map_or(address.as_str(), |(local, _)| local);
    if folded == address || folded == local_part {
        return Some(Refusal::Email);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocklist() -> Blocklist {
        Blocklist::load()
    }

    #[test]
    fn the_list_is_loaded_and_sorted() {
        let list = blocklist();
        assert!(
            list.len() > 100_000,
            "the list holds the filtered Pwdb entries, not {} of them",
            list.len()
        );
        assert!(
            list.entries.windows(2).all(|pair| pair[0] < pair[1]),
            "the entries are sorted and unique, so binary search finds them"
        );
    }

    #[test]
    fn case_folding_makes_a_listed_password_refused_in_any_case() {
        let list = blocklist();
        for password in ["password1234567", "PASSWORD1234567", "PassWord1234567"] {
            assert_eq!(
                refusal(&list, password, "ada@example.com"),
                Some(Refusal::Listed),
                "{password} is on the list"
            );
        }
    }

    #[test]
    fn the_site_name_is_refused() {
        let list = blocklist();
        assert_eq!(
            refusal(&list, "runway-site", "ada@example.com"),
            Some(Refusal::SiteName)
        );
        assert_eq!(
            refusal(&list, "Runway-Site", "ada@example.com"),
            Some(Refusal::SiteName),
            "the comparison is case-folded"
        );
        assert_eq!(
            refusal(&list, "runway-site-runway-site", "ada@example.com"),
            None,
            "only the whole site name is refused, not a password that contains it"
        );
    }

    #[test]
    fn the_email_address_and_its_local_part_are_refused() {
        let list = blocklist();
        assert_eq!(
            refusal(&list, "ada@example.com", "ada@example.com"),
            Some(Refusal::Email)
        );
        assert_eq!(
            refusal(&list, "ada@example.com", "Ada@Example.com"),
            Some(Refusal::Email)
        );
        assert_eq!(
            refusal(
                &list,
                "a-very-long-local-part",
                "a-very-long-local-part@example.com"
            ),
            Some(Refusal::Email)
        );
    }

    #[test]
    fn a_long_unlisted_password_is_allowed() {
        assert_eq!(
            refusal(&blocklist(), "zq7Xv!mN2pLw#8RtY", "ada@example.com"),
            None
        );
    }

    #[test]
    fn nfc_is_applied_before_the_comparison() {
        // "e" plus a combining acute is one code point after NFC.
        let decomposed = "e\u{301}tude-de-la-mode";
        assert_eq!(normalise(decomposed), normalise("étude-de-la-mode"));
    }
}
