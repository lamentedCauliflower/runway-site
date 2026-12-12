-- Migration 0001: the shared domains, Users, and whether they are Verified or
-- Disabled.
--
-- A visitor signs up as a User with an email address, a Display name and an
-- Argon2id password hash. The address is stored as typed and is unique without
-- regard to case. A User is Verified or Disabled by a row of its own, never by
-- a column, so no state needs a null. Deleting a User deletes both rows with
-- it by ON DELETE CASCADE. The backend deletes Users who never verified 7 days
-- after signing up with one statement, which site_user_signed_up_at_idx
-- serves:
--
--   DELETE FROM site_user u
--    WHERE u.signed_up_at < now() - interval '7 days'
--      AND NOT EXISTS (
--        SELECT 1 FROM site_user_verified v WHERE v.user_id = u.id
--      );
--
-- Domains
--   email_address  text matching the WHATWG "valid email address" pattern,
--                  ^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$
--                  under pg_c_utf8 (email_address_format): the subset that
--                  <input type=email> accepts, a deliberate subset of RFC 5322.
--                  At most 254 octets (email_address_length), the most RFC 5321
--                  allows for a path without its angle brackets, and a local
--                  part of at most 64 octets (email_address_local_length). The
--                  syntax is ASCII only, so lower(email COLLATE "C") folds
--                  exactly the letters that can occur, and the C collation is
--                  stable across Postgres versions.
--   display_name   text in NFC (display_name_nfc), 1 to 50 characters
--                  (display_name_length), with no leading or trailing
--                  whitespace (display_name_trimmed) and no control characters
--                  (display_name_control). The backend trims and normalises;
--                  the domain refuses anything else.
--   board_name     text with the same rules as display_name, 1 to 100
--                  characters (board_name_length, board_name_trimmed,
--                  board_name_control, board_name_nfc). It is not used until a
--                  later migration, but it belongs to the same set of shared
--                  domains.
--   argon2id_phc   text matching
--                  ^\$argon2id\$v=19\$m=[0-9]{1,10},t=[0-9]{1,10},p=[0-9]{1,3}\$[A-Za-z0-9+/]{11,64}\$[A-Za-z0-9+/]{16,86}$
--                  under pg_c_utf8 (argon2id_phc_format): a PHC string of the
--                  C2SP spec,
--                  https://github.com/C2SP/C2SP/blob/main/phc-strings.md.
--                  The salt is B64 without padding of 8 to 48 bytes, which is
--                  11 to 64 characters, and the hash is of 12 to 64 bytes,
--                  which is 16 to 86 characters. Neither keyid nor data is
--                  admitted. m, t and p are the memory, iterations and
--                  parallelism, each a whole number of at most ten, ten and
--                  three digits. Matching under pg_c_utf8 keeps [A-Za-z0-9+/]
--                  ASCII.
--   sha256_digest  bytea of exactly 32 octets (sha256_digest_length), the
--                  sha256 of a token or of bytes.
--   image_id       bigint greater than 0 (image_id_positive): runway's Image
--                  id, which never changes. It is not a foreign key: nothing in
--                  this database checks that the Image exists or is visible.
--
-- Table site_user
--   Domains
--     id             bigint, GENERATED ALWAYS AS IDENTITY: 1 or more, never
--                    supplied by the caller.
--     email          email_address, the address as the User typed it, so that
--                    mail goes to exactly that local part.
--     display_name   display_name, the name the site greets the User by.
--     password_hash  argon2id_phc, the User's password as an Argon2id PHC
--                    string; the password itself is never stored.
--     signed_up_at   timestamptz, when the User signed up.
--   Candidate keys
--     {id}     PRIMARY KEY (site_user_pkey).
--     {email}  UNIQUE INDEX site_user_email_key on (lower(email COLLATE "C")):
--              two addresses that differ only in case fold to one key, so one
--              address names one User. The index is on an expression, so it is
--              an index rather than a table constraint, but it is still the
--              candidate key {email}.
--   Functional dependencies
--     The attributes are A = {id, email, display_name, password_hash,
--     signed_up_at}. Each candidate key determines every attribute, so
--     id -> A and email -> A, and every left side that contains one of them is
--     a superkey. No other left side determines another attribute: a Display
--     name need not be unique (Users are told apart by their address), a
--     password hash need not be either (two Users may choose one password), and
--     a sign-up time need not be (two rows written in one transaction share the
--     value now() returns, and two rows written apart may hold the same
--     explicit time). So two Users may even share a Display name, a hash and a
--     time, and neither attribute determines anything.
--   Join dependencies
--     The attributes are A, and {id} and {email} are both candidate keys, each
--     a single attribute. A component of a JD that lies inside another adds
--     nothing to the join and drops out, so take the components pairwise
--     incomparable. 5NF asks that every nontrivial JD that holds have a
--     component containing a candidate key. Every component set covers A, so id
--     lies in some component and email in some component; a component that
--     holds id contains {id} and one that holds email contains {email}, so each
--     is a superkey. So every nontrivial JD has such a component, and every JD
--     that holds is implied by {id} or {email}. In particular the table is in
--     3NF with no candidate key of more than one attribute, which -- by Date
--     and Fagin, "Simple conditions for guaranteeing higher normal forms in
--     relational databases", ACM TODS 17(3), 1992 -- already gives 5NF. The
--     binary JDs, whose components are disjoint, do not hold in any case: two
--     Users that differ in all five attributes refute all of them at once,
--     because each join of two projections is their cross product, 4 rows for
--     the 2, and they refute the five-way
--     *[{id}][{email}][{display_name}][{password_hash}][{signed_up_at}] too,
--     32 rows for the 2. No nontrivial JD holds that a candidate key does not
--     imply.
--   Rules
--     site_user_signed_up_at_idx indexes signed_up_at, so the cleanup statement
--     above finds the Users older than 7 days without reading the table.
--     Deleting a User is one DELETE: site_user_verified and site_user_disabled
--     cascade.
--
-- Table site_user_verified
--   Domains
--     user_id      bigint, site_user.id: the User who is Verified.
--     verified_at  timestamptz, when the User followed the link.
--   Candidate keys
--     {user_id}  PRIMARY KEY (site_user_verified_pkey): at most one Verified
--                row per User. A row means Verified and the absence of one
--                means not Verified, so no column needs a null, as the absence
--                of an admin_disabled row means enabled in runway.
--   Functional dependencies
--     The attributes are {user_id, verified_at}. {user_id} determines
--     verified_at, the only FD. verified_at does not determine user_id: two
--     Users verified in one transaction share the value now() returns, and two
--     may be given the same explicit time.
--   Join dependencies
--     The attributes are {user_id, verified_at}, so the only nontrivial JD is
--     *[{user_id}][{verified_at}]. Its components share no attribute, so no
--     candidate key lies in their intersection and it is not implied; it does
--     not hold either: two Users verified at different times give
--     π_user_id × π_verified_at, 4 rows for the 2. Every other nontrivial JD
--     has a component that holds user_id, because a component set covers the
--     attributes and so user_id lies in one of its components; that component
--     then contains the candidate key {user_id}. The table is therefore in BCNF
--     and 5NF.
--   Rules
--     user_id references site_user (id) ON DELETE CASCADE: a Verified row goes
--     with its User.
--     site_user_verified_never_updated refuses every UPDATE with SQLSTATE
--     23514 (check_violation) and CONSTRAINT =
--     'site_user_verified_never_updated': a Verified row is written once and
--     never changes, so the time it records stays the time it happened. The
--     FK's cascade is a DELETE, which is allowed.
--
-- Table site_user_disabled
--   Domains
--     user_id      bigint, site_user.id: the User who is Disabled.
--     disabled_at  timestamptz, when the User was Disabled.
--   Candidate keys
--     {user_id}  PRIMARY KEY (site_user_disabled_pkey): at most one Disabled
--                row per User. Inserting a row Disables the User; deleting it
--                enables them again; the User's own row is untouched either
--                way.
--   Functional dependencies
--     The attributes are {user_id, disabled_at}. {user_id} determines
--     disabled_at, the only FD. disabled_at does not determine user_id: two
--     Users disabled in one transaction share the value now() returns, and two
--     may be given the same explicit time.
--   Join dependencies
--     The attributes are {user_id, disabled_at}, exactly as
--     site_user_verified's: the only nontrivial JD is
--     *[{user_id}][{disabled_at}], which is not implied by the key and does not
--     hold, since two Users disabled at different times give 4 rows for the 2.
--     Every other nontrivial JD has a component holding user_id, because a
--     component set covers the attributes and so user_id lies in one of its
--     components, and that component contains the single-attribute candidate
--     key {user_id}. The table is therefore in BCNF and 5NF.
--   Rules
--     user_id references site_user (id) ON DELETE CASCADE: a Disabled row goes
--     with its User.
--     site_user_disabled_never_updated refuses every UPDATE with SQLSTATE
--     23514 (check_violation) and CONSTRAINT =
--     'site_user_disabled_never_updated': Disabling and enabling are the
--     insertion and deletion of the row, never a change of it. Deleting the
--     row is how a User is enabled again, so DELETE is allowed.
--
-- DKNF: every rule beyond the domains and the keys is an inclusion dependency
-- across tables -- the two foreign keys -- so every table is in DKNF too.

CREATE DOMAIN email_address AS text
  CONSTRAINT email_address_format
  CHECK (VALUE COLLATE pg_c_utf8 ~ '^[a-zA-Z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$')
  CONSTRAINT email_address_length
  CHECK (octet_length(VALUE) <= 254)
  CONSTRAINT email_address_local_length
  CHECK (octet_length(split_part(VALUE, '@', 1)) <= 64);

CREATE DOMAIN display_name AS text
  CONSTRAINT display_name_length
  CHECK (char_length(VALUE) BETWEEN 1 AND 50)
  CONSTRAINT display_name_trimmed
  CHECK (VALUE = btrim(VALUE)
         AND VALUE COLLATE pg_c_utf8 !~ '^\s'
         AND VALUE COLLATE pg_c_utf8 !~ '\s$')
  CONSTRAINT display_name_control
  CHECK (VALUE COLLATE pg_c_utf8 !~ '[[:cntrl:]]')
  CONSTRAINT display_name_nfc
  CHECK (VALUE IS NFC NORMALIZED);

CREATE DOMAIN board_name AS text
  CONSTRAINT board_name_length
  CHECK (char_length(VALUE) BETWEEN 1 AND 100)
  CONSTRAINT board_name_trimmed
  CHECK (VALUE = btrim(VALUE)
         AND VALUE COLLATE pg_c_utf8 !~ '^\s'
         AND VALUE COLLATE pg_c_utf8 !~ '\s$')
  CONSTRAINT board_name_control
  CHECK (VALUE COLLATE pg_c_utf8 !~ '[[:cntrl:]]')
  CONSTRAINT board_name_nfc
  CHECK (VALUE IS NFC NORMALIZED);

CREATE DOMAIN argon2id_phc AS text
  CONSTRAINT argon2id_phc_format
  CHECK (VALUE COLLATE pg_c_utf8 ~
    '^\$argon2id\$v=19\$m=[0-9]{1,10},t=[0-9]{1,10},p=[0-9]{1,3}\$[A-Za-z0-9+/]{11,64}\$[A-Za-z0-9+/]{16,86}$');

CREATE DOMAIN sha256_digest AS bytea
  CONSTRAINT sha256_digest_length
  CHECK (octet_length(VALUE) = 32);

CREATE DOMAIN image_id AS bigint
  CONSTRAINT image_id_positive
  CHECK (VALUE > 0);

CREATE TABLE site_user (
  id bigint GENERATED ALWAYS AS IDENTITY,
  email email_address NOT NULL,
  display_name display_name NOT NULL,
  password_hash argon2id_phc NOT NULL,
  signed_up_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT site_user_pkey PRIMARY KEY (id)
);

CREATE UNIQUE INDEX site_user_email_key
  ON site_user (lower(email COLLATE "C"));

CREATE INDEX site_user_signed_up_at_idx ON site_user (signed_up_at);

CREATE TABLE site_user_verified (
  user_id bigint NOT NULL,
  verified_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT site_user_verified_pkey PRIMARY KEY (user_id),
  CONSTRAINT site_user_verified_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE
);

CREATE TABLE site_user_disabled (
  user_id bigint NOT NULL,
  disabled_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT site_user_disabled_pkey PRIMARY KEY (user_id),
  CONSTRAINT site_user_disabled_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE
);

CREATE FUNCTION refuse_site_user_verified_change() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'the verification of user % is final', OLD.user_id
    USING ERRCODE = '23514', CONSTRAINT = 'site_user_verified_never_updated';
  RETURN NULL;
END
$$;

CREATE TRIGGER site_user_verified_never_updated
  BEFORE UPDATE ON site_user_verified
  FOR EACH ROW EXECUTE FUNCTION refuse_site_user_verified_change();

CREATE FUNCTION refuse_site_user_disabled_change() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'the disable of user % is written once', OLD.user_id
    USING ERRCODE = '23514', CONSTRAINT = 'site_user_disabled_never_updated';
  RETURN NULL;
END
$$;

CREATE TRIGGER site_user_disabled_never_updated
  BEFORE UPDATE ON site_user_disabled
  FOR EACH ROW EXECUTE FUNCTION refuse_site_user_disabled_change();
