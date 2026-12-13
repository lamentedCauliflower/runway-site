# The password blocklist

`blocklist.txt` holds the passwords the site refuses at sign-up. A password
reset and a password change (#24, #25) will reuse the same check. It is bundled
into the binary with `include_str!`, so neither the build nor the tests need the
network.

- **Source:** SecLists, `Passwords/Common-Credentials/Pwdb_top-10000000.txt`,
  from [ignis-sec/Pwdb-Public](https://github.com/ignis-sec/Pwdb-Public) ("1
  billion leaked credentials"), pinned at commit
  [`d5bda8ae2d59`](https://github.com/danielmiessler/SecLists/blob/d5bda8ae2d59ef644dec34d6da5e76f78d62f807/Passwords/Common-Credentials/Pwdb_top-10000000.txt).
  The pinned file's sha256 is
  `18dc49ca32b62455a61e3398f4ab9f93eb700ff142fa0d4b9fd11a727f3b80e4`.
- **Licence:** both projects are MIT. SecLists is © 2018 Daniel Miessler
  ([LICENSE-SecLists](LICENSE-SecLists)); Pwdb-Public is © 2020 Ata Hakçıl
  ([LICENSE-Pwdb-Public](LICENSE-Pwdb-Public), from its `master`
  at commit `9b53917431ed` (2026-12-13)).
- **Filtering**, as research §2 of [the backend plan](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway-site/issues/3#issuecomment-4689)
  describes: strip CR, NFC, keep entries of at least 15 Unicode code points
  (the site's minimum, so a shorter one could never match), default case fold,
  sort and dedupe. One entry per line, LF, no trailing spaces.
- **Size:** 122,473 entries, 2,117,019 bytes of text. The researched 124,086
  lines of 15+ code points dedupe to this after case folding.
- **Regenerate:** from the repository root,

  ```sh
  devenv shell -- ./scripts/generate-blocklist.sh
  ```

  It downloads the pinned source, checks its sha256, and pipes it through
  `examples/generate-blocklist.rs`, which calls the server's own
  `passwords::normalise`, so a run reproduces this file byte for byte or fails.
  Pass `--update` to replace this file with the generated one deliberately, and
  a path after it to write somewhere else (a plain run only writes such a copy
  when it reproduces this file).

The check compares the whole password, after NFC and case folding, with these
entries; a password that only contains a listed one is not refused for that.
The site's name and the User's email address (whole, and its local part) are
refused separately, as NIST SP 800-63B-4 Sec. 3.1.1.2 asks for the service's
name and the username.
