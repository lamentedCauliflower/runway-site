-- Tests for migration 0003: email links -- verification, password reset and
-- email change.
--
-- Each assertion raises an exception when the schema accepts something it must
-- refuse, or refuses something it must accept. psql runs with ON_ERROR_STOP=on,
-- so a raise fails the harness. The file runs in one transaction and rolls it
-- back, so it leaves nothing behind for later files.

BEGIN;

-- The same helpers as tests/0001_site_user.sql: a deterministic Argon2id PHC
-- string, a deterministic sha256 digest, and a statement that must be refused.
CREATE FUNCTION pg_temp.phc(seed text) RETURNS text
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT '$argon2id$v=19$m=65536,t=3,p=4$' || md5('salt' || seed) || '$' || md5(seed)
$$;

CREATE FUNCTION pg_temp.sha(seed text) RETURNS bytea
  LANGUAGE sql IMMUTABLE
AS $$ SELECT decode(md5($1) || md5($1), 'hex') $$;

CREATE FUNCTION pg_temp.refused(
  stmt text,
  expected_sqlstate text,
  expected_constraint text
) RETURNS void
  LANGUAGE plpgsql
AS $$
DECLARE
  state text;
  came_from text;
BEGIN
  BEGIN
    EXECUTE stmt;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS
      state = RETURNED_SQLSTATE,
      came_from = CONSTRAINT_NAME;
    IF state IS DISTINCT FROM expected_sqlstate THEN
      RAISE EXCEPTION 'refused with SQLSTATE %, expected %: %',
        state, expected_sqlstate, stmt;
    END IF;
    IF coalesce(came_from, '') IS DISTINCT FROM expected_constraint THEN
      RAISE EXCEPTION 'refused by constraint %, expected %: %',
        quote_literal(coalesce(came_from, '')),
        quote_literal(expected_constraint),
        stmt;
    END IF;
    RETURN;
  END;
  RAISE EXCEPTION 'the schema accepted: %', stmt;
END
$$;

-- A helper that raises unless a boolean holds.
CREATE FUNCTION pg_temp.expect(ok boolean, what text) RETURNS void
  LANGUAGE plpgsql
AS $$
BEGIN
  IF NOT coalesce(ok, false) THEN
    RAISE EXCEPTION 'expected: %', what;
  END IF;
END
$$;

INSERT INTO site_user (email, display_name, password_hash) VALUES
  ('verify@example.com', 'Verify', pg_temp.phc('verify')),
  ('replace@example.com', 'Replace', pg_temp.phc('replace')),
  ('reset@example.com', 'Reset', pg_temp.phc('reset')),
  ('change@example.com', 'Change', pg_temp.phc('change')),
  ('other@example.com', 'Other', pg_temp.phc('other')),
  ('cascade@example.com', 'Cascade', pg_temp.phc('cascade')),
  ('p1@example.com', 'Pending One', pg_temp.phc('p1')),
  ('p2@example.com', 'Pending Two', pg_temp.phc('p2'));

CREATE TEMP TABLE site_user_ids (email text PRIMARY KEY, id bigint NOT NULL);
INSERT INTO site_user_ids SELECT email, id FROM site_user;
CREATE FUNCTION pg_temp.uid(email text) RETURNS bigint
  LANGUAGE sql STABLE
AS $$ SELECT id FROM site_user_ids WHERE email = $1 $$;

-- A verification link works once: the first follow makes the User Verified and
-- marks it used, the second takes no further effect.
INSERT INTO email_verification_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('v1'), pg_temp.uid('verify@example.com'), now() + interval '24 hours');

DO $$
DECLARE
  first boolean;
  second boolean;
  verified integer;
  used boolean;
BEGIN
  first := follow_email_verification_link(pg_temp.sha('v1'));
  second := follow_email_verification_link(pg_temp.sha('v1'));
  PERFORM pg_temp.expect(first, 'the first follow takes effect');
  PERFORM pg_temp.expect(NOT second, 'the second follow does not');
  SELECT count(*) INTO verified
    FROM site_user_verified WHERE user_id = pg_temp.uid('verify@example.com');
  SELECT l.used INTO used
    FROM email_verification_link l WHERE l.token_hash = pg_temp.sha('v1');
  PERFORM pg_temp.expect(verified = 1, 'exactly one Verified row');
  PERFORM pg_temp.expect(used, 'the link is marked used');
END
$$;

-- An unknown token takes no effect and returns false.
DO $$
BEGIN
  PERFORM pg_temp.expect(
    NOT follow_email_verification_link(pg_temp.sha('unknown')),
    'an unknown token does nothing');
  PERFORM pg_temp.expect(
    NOT follow_password_reset_link(pg_temp.sha('unknown'), pg_temp.phc('unknown')),
    'an unknown reset token does nothing');
  PERFORM pg_temp.expect(
    NOT follow_email_change_link(pg_temp.sha('unknown')),
    'an unknown email change token does nothing');
END
$$;

-- A verification link may not be issued for a User who is already Verified.
SELECT pg_temp.refused(
  format('INSERT INTO email_verification_link (token_hash, user_id, expires_at)
          VALUES (%L, %s, now() + interval ''24 hours'')',
         pg_temp.sha('v-again'), pg_temp.uid('verify@example.com')),
  '23514', 'email_verification_link_user_not_verified');

-- An expired link takes no effect: it stays unused and its User stays as they
-- were.
INSERT INTO password_reset_link (token_hash, user_id, created_at, expires_at)
VALUES (pg_temp.sha('r-expired'), pg_temp.uid('reset@example.com'),
        now() - interval '2 hours', now() - interval '1 hour');

DO $$
DECLARE
  took boolean;
  used boolean;
  stored text;
BEGIN
  took := follow_password_reset_link(pg_temp.sha('r-expired'), pg_temp.phc('expired'));
  PERFORM pg_temp.expect(NOT took, 'an expired reset link does nothing');
  SELECT l.used INTO used
    FROM password_reset_link l WHERE l.token_hash = pg_temp.sha('r-expired');
  SELECT password_hash INTO stored
    FROM site_user WHERE id = pg_temp.uid('reset@example.com');
  PERFORM pg_temp.expect(NOT used, 'the expired link stays unused');
  PERFORM pg_temp.expect(stored = pg_temp.phc('reset'), 'the hash is unchanged');
END
$$;

-- The same holds for the other two purposes: an expired verification link and
-- an expired email change link do nothing and stay unused.
INSERT INTO email_verification_link (token_hash, user_id, created_at, expires_at)
VALUES (pg_temp.sha('v-expired'), pg_temp.uid('p2@example.com'),
        now() - interval '2 hours', now() - interval '1 hour');

INSERT INTO email_change_link (token_hash, user_id, new_email, created_at, expires_at)
VALUES (pg_temp.sha('e-expired'), pg_temp.uid('reset@example.com'),
        'expired-change@example.com',
        now() - interval '2 hours', now() - interval '1 hour');

DO $$
DECLARE
  took boolean;
  used boolean;
  verified integer;
  stored text;
BEGIN
  took := follow_email_verification_link(pg_temp.sha('v-expired'));
  PERFORM pg_temp.expect(NOT took, 'an expired verification link does nothing');
  SELECT l.used INTO used
    FROM email_verification_link l WHERE l.token_hash = pg_temp.sha('v-expired');
  SELECT count(*) INTO verified
    FROM site_user_verified WHERE user_id = pg_temp.uid('p2@example.com');
  PERFORM pg_temp.expect(NOT used, 'the expired verification link stays unused');
  PERFORM pg_temp.expect(verified = 0, 'the User stays unverified');

  took := follow_email_change_link(pg_temp.sha('e-expired'));
  PERFORM pg_temp.expect(NOT took, 'an expired email change link does nothing');
  SELECT l.used INTO used
    FROM email_change_link l WHERE l.token_hash = pg_temp.sha('e-expired');
  SELECT email INTO stored
    FROM site_user WHERE id = pg_temp.uid('reset@example.com');
  PERFORM pg_temp.expect(NOT used, 'the expired email change link stays unused');
  PERFORM pg_temp.expect(stored = 'reset@example.com', 'the address is unchanged');
END
$$;

-- The newest link replaces the older: after the row is replaced, the older
-- token fails and only the newer one works.
INSERT INTO email_verification_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('v-old'), pg_temp.uid('replace@example.com'), now() + interval '24 hours');

DELETE FROM email_verification_link WHERE user_id = pg_temp.uid('replace@example.com');
INSERT INTO email_verification_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('v-new'), pg_temp.uid('replace@example.com'), now() + interval '24 hours');

DO $$
DECLARE
  old_took boolean;
  new_took boolean;
BEGIN
  old_took := follow_email_verification_link(pg_temp.sha('v-old'));
  PERFORM pg_temp.expect(NOT old_took, 'the older token fails after replacement');
  new_took := follow_email_verification_link(pg_temp.sha('v-new'));
  PERFORM pg_temp.expect(new_took, 'the newer token works');
END
$$;

-- The same for a reset and an email change: one link per purpose per User.
DELETE FROM password_reset_link WHERE user_id = pg_temp.uid('reset@example.com');
INSERT INTO password_reset_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('r-old'), pg_temp.uid('reset@example.com'), now() + interval '1 hour');
DELETE FROM password_reset_link WHERE user_id = pg_temp.uid('reset@example.com');
INSERT INTO password_reset_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('r-new'), pg_temp.uid('reset@example.com'), now() + interval '1 hour');

INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
VALUES (pg_temp.sha('e-old'), pg_temp.uid('change@example.com'),
        'old-change@example.com', now() + interval '24 hours');
DELETE FROM email_change_link WHERE user_id = pg_temp.uid('change@example.com');
INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
VALUES (pg_temp.sha('e-new'), pg_temp.uid('change@example.com'),
        'new-change@example.com', now() + interval '24 hours');

DO $$
BEGIN
  PERFORM pg_temp.expect(
    NOT follow_password_reset_link(pg_temp.sha('r-old'), pg_temp.phc('old')),
    'the older reset token fails after replacement');
  PERFORM pg_temp.expect(
    NOT follow_email_change_link(pg_temp.sha('e-old')),
    'the older change token fails after replacement');
END
$$;

-- A link that outlives its purpose's lifetime is refused by the check: 24
-- hours for verification and an email change, 1 hour for a reset.
SELECT pg_temp.refused(
  format('INSERT INTO email_verification_link (token_hash, user_id, created_at, expires_at)
          VALUES (%L, %s, now(), now() + interval %L)',
         pg_temp.sha('v-long'), pg_temp.uid('p1@example.com'), '25 hours'),
  '23514', 'email_verification_link_lifetime');

SELECT pg_temp.refused(
  format('INSERT INTO password_reset_link (token_hash, user_id, created_at, expires_at)
          VALUES (%L, %s, now(), now() + interval %L)',
         pg_temp.sha('r-long'), pg_temp.uid('p1@example.com'), '2 hours'),
  '23514', 'password_reset_link_lifetime');

SELECT pg_temp.refused(
  format('INSERT INTO email_change_link (token_hash, user_id, new_email, created_at, expires_at)
          VALUES (%L, %s, %L, now(), now() + interval %L)',
         pg_temp.sha('e-long'), pg_temp.uid('p1@example.com'),
         'long@example.com', '25 hours'),
  '23514', 'email_change_link_lifetime');

-- A link that expires before it is created is refused too.
SELECT pg_temp.refused(
  format('INSERT INTO password_reset_link (token_hash, user_id, created_at, expires_at)
          VALUES (%L, %s, now(), now())',
         pg_temp.sha('r-zero'), pg_temp.uid('p1@example.com')),
  '23514', 'password_reset_link_lifetime');

-- A used mark is final: every purpose's table refuses turning it back to false.
INSERT INTO email_verification_link (token_hash, user_id, expires_at, used)
VALUES (pg_temp.sha('v-used'), pg_temp.uid('p1@example.com'), now() + interval '24 hours', true);
INSERT INTO password_reset_link (token_hash, user_id, expires_at, used)
VALUES (pg_temp.sha('r-used'), pg_temp.uid('p1@example.com'), now() + interval '1 hour', true);
INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at, used)
VALUES (pg_temp.sha('e-used'), pg_temp.uid('p1@example.com'), 'used@example.com',
        now() + interval '24 hours', true);

SELECT pg_temp.refused(
  format('UPDATE email_verification_link SET used = false WHERE token_hash = %L',
         pg_temp.sha('v-used')),
  '23514', 'email_verification_link_used_final');

SELECT pg_temp.refused(
  format('UPDATE password_reset_link SET used = false WHERE token_hash = %L',
         pg_temp.sha('r-used')),
  '23514', 'password_reset_link_used_final');

SELECT pg_temp.refused(
  format('UPDATE email_change_link SET used = false WHERE token_hash = %L',
         pg_temp.sha('e-used')),
  '23514', 'email_change_link_used_final');

-- Following a reset link replaces the hash, once: the second follow changes
-- nothing more.
DO $$
DECLARE
  first boolean;
  second boolean;
  stored text;
BEGIN
  first := follow_password_reset_link(pg_temp.sha('r-new'), pg_temp.phc('reset-new'));
  PERFORM pg_temp.expect(first, 'the reset link takes effect');
  SELECT password_hash INTO stored
    FROM site_user WHERE id = pg_temp.uid('reset@example.com');
  PERFORM pg_temp.expect(stored = pg_temp.phc('reset-new'), 'the hash is replaced');

  second := follow_password_reset_link(pg_temp.sha('r-new'), pg_temp.phc('reset-again'));
  PERFORM pg_temp.expect(NOT second, 'the second reset takes no effect');
  SELECT password_hash INTO stored
    FROM site_user WHERE id = pg_temp.uid('reset@example.com');
  PERFORM pg_temp.expect(stored = pg_temp.phc('reset-new'),
                         'the hash stays the first new one');
END
$$;

-- Following an email change link changes the address, once.
DO $$
DECLARE
  first boolean;
  second boolean;
  stored text;
BEGIN
  first := follow_email_change_link(pg_temp.sha('e-new'));
  PERFORM pg_temp.expect(first, 'the email change link takes effect');
  SELECT email INTO stored
    FROM site_user WHERE id = pg_temp.uid('change@example.com');
  PERFORM pg_temp.expect(stored = 'new-change@example.com', 'the address is changed');

  second := follow_email_change_link(pg_temp.sha('e-new'));
  PERFORM pg_temp.expect(NOT second, 'the second email change takes no effect');
  SELECT email INTO stored
    FROM site_user WHERE id = pg_temp.uid('change@example.com');
  PERFORM pg_temp.expect(stored = 'new-change@example.com', 'the address stays changed');
END
$$;

-- An email change that finds its address taken meanwhile fails on
-- site_user_email_key and leaves the link unused; the User's address is
-- unchanged. The address being taken is exactly a pending change not holding
-- it: another User signs up with it after the link was issued.
INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
VALUES (pg_temp.sha('e-taken'), pg_temp.uid('other@example.com'),
        'contested@example.com', now() + interval '24 hours');

INSERT INTO site_user (email, display_name, password_hash)
VALUES ('contested@example.com', 'Contested', pg_temp.phc('contested'));

SELECT pg_temp.refused(
  format('SELECT follow_email_change_link(%L)', pg_temp.sha('e-taken')),
  '23505', 'site_user_email_key');

DO $$
DECLARE
  used boolean;
  stored text;
BEGIN
  SELECT l.used INTO used
    FROM email_change_link l WHERE l.token_hash = pg_temp.sha('e-taken');
  SELECT email INTO stored
    FROM site_user WHERE id = pg_temp.uid('other@example.com');
  PERFORM pg_temp.expect(NOT used, 'the failed change leaves the link unused');
  PERFORM pg_temp.expect(stored = 'other@example.com', 'the address is unchanged');
END
$$;

-- Two Users may have pending changes to the same address: new_email is not a
-- key, and a pending change does not hold the address.
DELETE FROM email_change_link WHERE user_id = pg_temp.uid('p1@example.com');
INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
VALUES
  (pg_temp.sha('e-shared-1'), pg_temp.uid('p1@example.com'),
   'shared@example.com', now() + interval '24 hours'),
  (pg_temp.sha('e-shared-2'), pg_temp.uid('p2@example.com'),
   'shared@example.com', now() + interval '24 hours');

DO $$
DECLARE
  pending integer;
BEGIN
  SELECT count(*) INTO pending
    FROM email_change_link WHERE new_email = 'shared@example.com';
  PERFORM pg_temp.expect(pending = 2, 'two pending changes to one address');
END
$$;

-- A link cannot name a User who does not exist.
SELECT pg_temp.refused(
  format('INSERT INTO email_verification_link (token_hash, user_id, expires_at)
          VALUES (%L, %s, now() + interval ''24 hours'')',
         pg_temp.sha('v-nouser'), pg_temp.uid('p1@example.com') + 100000),
  '23503', 'email_verification_link_user_id_fkey');

-- Deleting a User deletes a link of each purpose with them.
INSERT INTO email_verification_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('v-cascade'), pg_temp.uid('cascade@example.com'), now() + interval '24 hours');
INSERT INTO password_reset_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('r-cascade'), pg_temp.uid('cascade@example.com'), now() + interval '1 hour');
INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
VALUES (pg_temp.sha('e-cascade'), pg_temp.uid('cascade@example.com'),
        'cascade-new@example.com', now() + interval '24 hours');

DO $$
DECLARE
  verification integer;
  reset integer;
  change integer;
BEGIN
  DELETE FROM site_user WHERE id = pg_temp.uid('cascade@example.com');

  SELECT count(*) INTO verification
    FROM email_verification_link WHERE user_id = pg_temp.uid('cascade@example.com');
  SELECT count(*) INTO reset
    FROM password_reset_link WHERE user_id = pg_temp.uid('cascade@example.com');
  SELECT count(*) INTO change
    FROM email_change_link WHERE user_id = pg_temp.uid('cascade@example.com');
  PERFORM pg_temp.expect(verification = 0 AND reset = 0 AND change = 0,
                         'deleting the User deletes all three links');
END
$$;

ROLLBACK;
