# Users sign in with an email address and a password

Users sign up and sign in with an email address and a password, following NIST SP 800-63B-4 (August 2025) for a password that is the only factor: at least 15 characters, up to at least 64, any characters and no composition rules, refused when it is on a blocklist of common or breached passwords, failed attempts throttled, hashed with Argon2id as runway hashes its Admins' passwords (NIST recommends a scheme approved in SP 800-132, which so far approves only PBKDF2, so Argon2id is a deliberate departure from that SHOULD). Email proves the address: a User is Verified by following a link, resets a forgotten password by a link, and changes address by verifying the new one. The site sends mail through an SMTP relay the Operator provides. A session ends at most 30 days after sign-in: NIST requires a definite overall timeout at this level and recommends (SHOULD) no more than 30 days, and the site takes the full 30. Findings: [docs/research/accounts.md](../research/accounts.md).

## Considered Options

- Passkeys only: rejected for now; they resist phishing, but recovering a lost passkey still needs email, and a designer moving between shared or studio machines may not have one. They can be added later as a second way in.
- A link by email at every sign-in: rejected; NIST SP 800-63B-4 forbids email as an out-of-band authenticator, and every sign-in would wait on mail delivery.
- Sign-in with Google or Apple: rejected; it ties every account to a third party and needs the site registered with each.
