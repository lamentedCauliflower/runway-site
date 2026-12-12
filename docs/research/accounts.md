# User accounts: what NIST SP 800-63B-4 asks of a password sign-in

The site signs Users in with an email address and a password ([ADR 0003](../adr/0003-email-and-password-sign-in.md)). These are the requirements of NIST SP 800-63B-4, *Digital Identity Guidelines: Authentication and Authenticator Management*, final, August 2025 (https://pages.nist.gov/800-63-4/sp800-63b.html), that bear on it. A password as the only factor is Authentication Assurance Level 1 (AAL1).

## Passwords (Sec. 3.1.1)

- A password that is the only factor SHALL be at least 15 characters; 8 is allowed only when it is one of two factors.
- Verifiers SHOULD allow at least 64 characters, SHOULD accept every printing ASCII character and the space, and SHOULD accept Unicode.
- Each Unicode code point SHALL be counted as one character when the length is checked.
- When Unicode is accepted, the password SHOULD be normalised to NFC before it is hashed, and a User choosing Unicode characters SHOULD be told that some devices may represent them differently.
- No other composition rules (mixtures of character types) SHALL be imposed, and no periodic change SHALL be required; a change SHALL be forced on evidence of compromise.
- A new or changed password SHALL be compared, whole, against a blocklist of commonly used, expected or compromised passwords (breach corpuses, dictionary words, the service's name and the username), and a listed one refused with the reason. The list SHOULD be large enough to stop the passwords an attacker would likely guess before the throttle stops them; excessively large lists add little.
- The password SHALL be asked for and verified whole, never a subset of it nor truncated.
- No password hint readable without signing in SHALL be stored, and no security questions SHALL be asked for when a password is chosen.
- Guidance to help the User choose a strong password SHALL be offered, above all when a password is refused for being on the blocklist, so that the User does not just alter the refused one slightly. On the site this is a short text on the sign-up, reset and password-change forms, and the reason shown with a refusal.
- Password managers and autofill SHALL be allowed. Paste SHOULD be allowed, for when autofill is unavailable. Showing the password while it is typed SHOULD be offered.
- Passwords SHALL be salted and hashed with a suitable password hashing scheme; the salt SHALL be at least 32 bits, and the salt and the hash SHALL both be stored.
- The scheme's cost factor SHOULD be as high as practical without slowing the verifier, and SHOULD be raised over time as computers get faster. The scheme and its cost factor SHOULD be stored with each password, so passwords can move to a new one.
- A scheme approved in the latest revision of SP 800-132, or in later NIST guidance on password hashing, SHOULD be used. That revision (December 2010) approves only PBKDF2, and no later guidance approves another; NIST decided in 2023 to revise it to add a memory-hard scheme. The site uses Argon2id, which is memory-hard and what runway already hashes its Admins' passwords with (the `argon2` crate): a deliberate departure from this SHOULD. The crate's PHC strings store the scheme and its cost parameters with each hash.

## Throttling (Sec. 3.2.2)

- Consecutive failed attempts on one account SHALL be limited to no more than 100; techniques that keep an attacker from locking the real User out (a bot challenge, a growing wait after each failure) MAY be used. A successful sign-in SHOULD reset the count.

## Email (Sec. 3.1.3, 4.2)

- Email SHALL NOT be used as an out-of-band authenticator, so a link by email cannot replace the password at each sign-in. Codes that validate an email address, and recovery codes, are not authentication and are allowed.
- A recovery code sent by email SHALL be valid for at most 24 hours, carry at least six decimal digits' worth of randomness (or equivalent) and be throttled. Account recovery SHALL notify the User.

## Sessions (Sec. 2.1.3, 5)

- At AAL1, a definite overall timeout SHALL be set and SHOULD be no more than 30 days; an inactivity timeout is optional.
- Session cookies SHALL be HTTPS-only, SHALL be scoped to the fewest hosts and paths practical, and SHALL NOT hold cleartext personal information. They SHOULD be `HttpOnly`, have the `__Host-` prefix with `Path=/`, set `SameSite=Lax` or `Strict`, expire at or soon after the end of the session, and hold only an opaque identifier. The cookie's expiry SHALL NOT be what ends the session: the server enforces the overall timeout.
- Session secrets SHOULD NOT outlive a restart of the browser. The site keeps its session for up to 30 days across restarts, as consumer sites do; that is a deliberate departure from this SHOULD, so a User is not asked for a 15-character password at every visit.
- A sign-out SHOULD be readily available.
