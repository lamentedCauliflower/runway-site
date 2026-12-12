-- Migration 0003: email links -- the link that makes a new User Verified, the
-- link that resets a forgotten password, and the link that changes a User's
-- email address.
--
-- A link is a random token whose sha256 is stored; the token itself never is.
-- A User has at most one link per purpose ({user_id} is a candidate key), and
-- the newest replaces the older: issuing one deletes the old row and inserts
-- the new token, in one transaction, so an old mail stops working at once. A
-- used row is never turned back into an unused one (the triggers below refuse
-- it), so the replacement is a DELETE and an INSERT, never an UPDATE of the
-- old row. The oldest mail keeps working until then. A link lasts 24 hours for
-- verification, 1 hour for a password reset and 24 hours for an email change;
-- the database refuses one that lasts longer than its purpose allows. Following
-- a link marks it used; a used mark is final. Following is one function per
-- purpose, so the mark and the effect it causes happen in one statement:
--
--   follow_email_verification_link(token_hash)  inserts the site_user_verified
--                                               row, making the User Verified.
--   follow_password_reset_link(token_hash, new_password_hash)
--                                               replaces the User's
--                                               password_hash. The sessions are
--                                               ended by migration 0002, which
--                                               is built on this schema in
--                                               parallel.
--   follow_email_change_link(token_hash)        sets the User's email to the
--                                               link's new_email.
--
-- Each returns true only when it marked an unused, unexpired link, and false
-- for an unknown, used or expired token, in which case it changes nothing. An
-- email change whose new address has been taken meanwhile raises
-- unique_violation on site_user_email_key and the statement fails, so the link
-- stays unused. A pending change does not hold its address: new_email is not a
-- key, so another User may sign up with it, or change to it, in the meantime.
-- Deleting a User deletes a link of each purpose with them by ON DELETE CASCADE.
--
-- Domains
--   token_hash   sha256_digest, the sha256 of the token that the mail carried.
--   user_id      bigint, site_user.id: the User the link belongs to.
--   created_at   timestamptz, when the link was issued.
--   expires_at   timestamptz, when it stops working: after created_at and at
--                most its purpose's lifetime later.
--   used         boolean, whether a link has been followed.
--   new_email    email_address, the address an email_change_link changes the
--                User's email to, as the User typed it.
--
-- Table email_verification_link
--   Domains
--     token_hash  sha256_digest, NOT NULL.
--     user_id     bigint, site_user.id, NOT NULL.
--     created_at  timestamptz, NOT NULL, DEFAULT now().
--     expires_at  timestamptz, NOT NULL.
--     used        boolean, NOT NULL, DEFAULT false.
--   Candidate keys
--     {token_hash}  PRIMARY KEY (email_verification_link_pkey): one link per
--                   token.
--     {user_id}     UNIQUE (email_verification_link_user_id_key): one
--                   verification link per User, so the newest replaces the
--                   older.
--   Functional dependencies
--     The attributes are A = {token_hash, user_id, created_at, expires_at,
--     used}. Each candidate key determines every attribute, so
--     token_hash -> A and user_id -> A, and every left side that contains one
--     of them is a superkey. No other left side determines another attribute:
--     two links issued in one statement share created_at (now() returns one
--     value per statement), two may be given the same explicit created_at or
--     expires_at, two may be used or unused, so none of created_at, expires_at
--     or used determines anything.
--   Join dependencies
--     A component of a JD that lies inside another adds nothing, so take the
--     components pairwise incomparable. Both candidate keys are single
--     attributes, so -- by Date and Fagin, "Simple conditions for guaranteeing
--     higher normal forms in relational databases", ACM TODS 17(3), 1992 --
--     every nontrivial JD that holds has a component holding token_hash or
--     user_id, and that component is then a superkey: the table is in 5NF. The
--     disjoint JDs do not hold: two links for two Users with different tokens,
--     times and used marks refute every split that separates token_hash from
--     user_id, because the join of the two projections holds 4 rows for the 2
--     (for instance *[{token_hash}][{user_id, created_at, expires_at, used}],
--     whose projections join to the 2 x 2 = 4 rows, and
--     *[{token_hash, user_id}][{created_at, expires_at, used}], whose
--     projections join to the 2 x 2 = 4). No nontrivial JD holds that a
--     candidate key does not imply.
--   Rules
--     email_verification_link_user_id_fkey: user_id references site_user (id)
--       ON DELETE CASCADE.
--     email_verification_link_lifetime: created_at < expires_at <= created_at
--       + interval '24 hours', the verification link's lifetime.
--     email_verification_link_used_final (trigger): used may not be set back to
--       false, SQLSTATE 23514.
--     email_verification_link_user_not_verified (trigger): a link may not be
--       written for a User who is Verified, SQLSTATE 23514. A Verified User has
--       nothing left to verify.
--
-- Table password_reset_link
--   The same attributes, candidate keys, functional dependencies, join
--   dependencies and user_id cascade as email_verification_link, with the
--   password reset lifetime of 1 hour (password_reset_link_lifetime) and its
--   own finality trigger. It carries no new address.
--
-- Table email_change_link
--   Domains
--     token_hash  sha256_digest, NOT NULL.
--     user_id     bigint, site_user.id, NOT NULL.
--     new_email   email_address, NOT NULL, not unique.
--     created_at  timestamptz, NOT NULL, DEFAULT now().
--     expires_at  timestamptz, NOT NULL.
--     used        boolean, NOT NULL, DEFAULT false.
--   Candidate keys
--     {token_hash}  PRIMARY KEY (email_change_link_pkey).
--     {user_id}     UNIQUE (email_change_link_user_id_key): one pending change
--                   per User.
--   Functional dependencies
--     The attributes are B = {token_hash, user_id, new_email, created_at,
--     expires_at, used}. token_hash -> B and user_id -> B, and every left side
--     containing one of them is a superkey. new_email determines nothing: two
--     Users may have pending changes to one address, and it is deliberately not
--     a key, so a pending change does not hold the address against anyone.
--     created_at, expires_at and used determine nothing, as above.
--   Join dependencies
--     Both candidate keys are single attributes, so the table is in 5NF by
--     Date and Fagin 1992 for the same reason as email_verification_link. The
--     disjoint JDs do not hold: two changes for two Users to two addresses, at
--     different times, refute every split that separates token_hash from
--     user_id or new_email, since their projections join to more rows than the
--     2.
--   Rules
--     email_change_link_user_id_fkey: user_id references site_user (id)
--       ON DELETE CASCADE.
--     email_change_link_lifetime: created_at < expires_at <= created_at +
--       interval '24 hours'.
--     email_change_link_used_final (trigger): used may not be set back to
--       false, SQLSTATE 23514.
--
-- DKNF: the inclusion dependencies are the three foreign keys to site_user;
-- the lifetime checks are domain rules fixing the times each purpose allows, as
-- the domains of migration 0001 fix an address or a hash's form; and the
-- triggers state the transitions of a link, as site_user_verified_never_updated
-- states that a Verified row never changes. Every other constraint is a domain
-- or a key constraint, so every table is in DKNF as well as 5NF.

CREATE TABLE email_verification_link (
  token_hash sha256_digest NOT NULL,
  user_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used boolean NOT NULL DEFAULT false,
  CONSTRAINT email_verification_link_pkey PRIMARY KEY (token_hash),
  CONSTRAINT email_verification_link_user_id_key UNIQUE (user_id),
  CONSTRAINT email_verification_link_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE,
  CONSTRAINT email_verification_link_lifetime
    CHECK (created_at < expires_at
           AND expires_at <= created_at + interval '24 hours')
);

CREATE TABLE password_reset_link (
  token_hash sha256_digest NOT NULL,
  user_id bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used boolean NOT NULL DEFAULT false,
  CONSTRAINT password_reset_link_pkey PRIMARY KEY (token_hash),
  CONSTRAINT password_reset_link_user_id_key UNIQUE (user_id),
  CONSTRAINT password_reset_link_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE,
  CONSTRAINT password_reset_link_lifetime
    CHECK (created_at < expires_at
           AND expires_at <= created_at + interval '1 hour')
);

CREATE TABLE email_change_link (
  token_hash sha256_digest NOT NULL,
  user_id bigint NOT NULL,
  new_email email_address NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used boolean NOT NULL DEFAULT false,
  CONSTRAINT email_change_link_pkey PRIMARY KEY (token_hash),
  CONSTRAINT email_change_link_user_id_key UNIQUE (user_id),
  CONSTRAINT email_change_link_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE,
  CONSTRAINT email_change_link_lifetime
    CHECK (created_at < expires_at
           AND expires_at <= created_at + interval '24 hours')
);

-- A used mark is final: the trigger refuses turning used back to false, and
-- names the table's constraint so that a caller sees which link refused.
CREATE FUNCTION refuse_used_link_reset() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.used AND NOT NEW.used THEN
    RAISE EXCEPTION 'the used mark of % is final', TG_TABLE_NAME
      USING ERRCODE = '23514', CONSTRAINT = TG_ARGV[0];
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER email_verification_link_used_final
  BEFORE UPDATE ON email_verification_link
  FOR EACH ROW EXECUTE FUNCTION refuse_used_link_reset('email_verification_link_used_final');

CREATE TRIGGER password_reset_link_used_final
  BEFORE UPDATE ON password_reset_link
  FOR EACH ROW EXECUTE FUNCTION refuse_used_link_reset('password_reset_link_used_final');

CREATE TRIGGER email_change_link_used_final
  BEFORE UPDATE ON email_change_link
  FOR EACH ROW EXECUTE FUNCTION refuse_used_link_reset('email_change_link_used_final');

-- A verification link is only for a User who is not Verified yet.
CREATE FUNCTION refuse_verified_user_verification_link() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM site_user_verified WHERE user_id = NEW.user_id) THEN
    RAISE EXCEPTION 'user % is already Verified', NEW.user_id
      USING ERRCODE = '23514',
            CONSTRAINT = 'email_verification_link_user_not_verified';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER email_verification_link_user_not_verified
  BEFORE INSERT OR UPDATE ON email_verification_link
  FOR EACH ROW EXECUTE FUNCTION refuse_verified_user_verification_link();

-- Follow a verification link: mark it used and make its User Verified, or do
-- nothing when the token is unknown, used or expired.
CREATE FUNCTION follow_email_verification_link(token sha256_digest)
  RETURNS boolean
  LANGUAGE plpgsql
AS $$
DECLARE
  link_user_id bigint;
BEGIN
  UPDATE email_verification_link
     SET used = true
   WHERE token_hash = token
     AND NOT used
     AND expires_at > now()
  RETURNING user_id INTO link_user_id;

  IF link_user_id IS NULL THEN
    RETURN false;
  END IF;

  INSERT INTO site_user_verified (user_id) VALUES (link_user_id);
  RETURN true;
END
$$;

-- Follow a password reset link: mark it used and replace the User's password
-- hash, or do nothing when the token is unknown, used or expired.
CREATE FUNCTION follow_password_reset_link(
  token sha256_digest,
  new_password_hash argon2id_phc
) RETURNS boolean
  LANGUAGE plpgsql
AS $$
DECLARE
  link_user_id bigint;
BEGIN
  UPDATE password_reset_link
     SET used = true
   WHERE token_hash = token
     AND NOT used
     AND expires_at > now()
  RETURNING user_id INTO link_user_id;

  IF link_user_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE site_user
     SET password_hash = new_password_hash
   WHERE id = link_user_id;
  RETURN true;
END
$$;

-- Follow an email change link: mark it used and set the User's email to the
-- new address. If another User holds the address, the statement fails on
-- site_user_email_key and the used mark rolls back with it.
CREATE FUNCTION follow_email_change_link(token sha256_digest)
  RETURNS boolean
  LANGUAGE plpgsql
AS $$
DECLARE
  link_user_id bigint;
  link_new_email email_address;
BEGIN
  UPDATE email_change_link
     SET used = true
   WHERE token_hash = token
     AND NOT used
     AND expires_at > now()
  RETURNING user_id, new_email INTO link_user_id, link_new_email;

  IF link_user_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE site_user
     SET email = link_new_email
   WHERE id = link_user_id;
  RETURN true;
END
$$;
