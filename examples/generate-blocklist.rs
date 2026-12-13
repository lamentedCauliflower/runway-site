//! Prints the bundled blocklist from the pinned Pwdb list on stdin.
//!
//! `scripts/generate-blocklist.sh` downloads the pinned source, checks its
//! checksum and pipes it here, so the list is filtered by the same code that
//! checks a password at sign-up: NFC, at least [`PASSWORD_MIN`] code points,
//! default case folding, sorted and without duplicates.

use std::collections::BTreeSet;
use std::io::{self, BufWriter, Read, Write};

use caseless::default_case_fold_str;
use unicode_normalization::UnicodeNormalization;

use runway_site::passwords::PASSWORD_MIN;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut source = String::new();
    io::stdin().read_to_string(&mut source)?;

    let entries: BTreeSet<String> = source
        .lines()
        .filter_map(|line| {
            let normalised: String = line.nfc().collect();
            (normalised.chars().count() >= PASSWORD_MIN).then(|| default_case_fold_str(&normalised))
        })
        .collect();

    let stdout = io::stdout();
    let mut out = BufWriter::new(stdout.lock());
    for entry in &entries {
        writeln!(out, "{entry}")?;
    }
    Ok(())
}
