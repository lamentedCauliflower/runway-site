-- Tests for migration 0007: guards that keep sessions and email links from
-- being rewritten.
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

-- Ada, Grace and Blocked are Verified; Blocked is then Disabled. Cascade
-- becomes Verified below by following a verification link, so it holds a used
-- verification link. The rest stay unverified, so that a link of each purpose
-- and an expired link of each purpose have a User of their own.
INSERT INTO site_user (email, display_name, password_hash) VALUES
  ('ada@example.com', 'Ada', pg_temp.phc('ada')),
  ('grace@example.com', 'Grace', pg_temp.phc('grace')),
  ('blocked@example.com', 'Blocked', pg_temp.phc('blocked')),
  ('verify@example.com', 'Verify', pg_temp.phc('verify')),
  ('reset@example.com', 'Reset', pg_temp.phc('reset')),
  ('change@example.com', 'Change', pg_temp.phc('change')),
  ('other@example.com', 'Other', pg_temp.phc('other')),
  ('cascade@example.com', 'Cascade', pg_temp.phc('cascade')),
  ('expiredv@example.com', 'Expired Verify', pg_temp.phc('expiredv')),
  ('expiredr@example.com', 'Expired Reset', pg_temp.phc('expiredr')),
  ('expiredc@example.com', 'Expired Change', pg_temp.phc('expiredc'));

CREATE TEMP TABLE user_ids (email text PRIMARY KEY, id bigint NOT NULL);
INSERT INTO user_ids SELECT email, id FROM site_user;
CREATE FUNCTION pg_temp.uid(email text) RETURNS bigint
  LANGUAGE sql STABLE
AS $$ SELECT id FROM user_ids WHERE email = $1 $$;

INSERT INTO site_user_verified (user_id)
SELECT pg_temp.uid(email) FROM unnest(ARRAY[
  'ada@example.com',
  'grace@example.com',
  'blocked@example.com'
]) AS email;

-- Deleting a User's Verified row ends every session of that User in the same
-- statement: their old tokens authenticate nobody, and another User's session
-- is left alone.
INSERT INTO site_session (token_hash, user_id, expires_at) VALUES
  (pg_temp.sha('ada one'), pg_temp.uid('ada@example.com'), now() + interval '1 day'),
  (pg_temp.sha('ada two'), pg_temp.uid('ada@example.com'), now() + interval '1 day'),
  (pg_temp.sha('grace live'), pg_temp.uid('grace@example.com'), now() + interval '1 day');

DO $$
DECLARE
  deleted bigint;
  ada_sessions bigint;
  grace_sessions bigint;
BEGIN
  DELETE FROM site_user_verified WHERE user_id = pg_temp.uid('ada@example.com');
  GET DIAGNOSTICS deleted = ROW_COUNT;

  PERFORM pg_temp.expect(deleted = 1, 'the Verified row is deleted');
  SELECT count(*) INTO ada_sessions
    FROM site_session WHERE user_id = pg_temp.uid('ada@example.com');
  SELECT count(*) INTO grace_sessions
    FROM site_session WHERE user_id = pg_temp.uid('grace@example.com');
  PERFORM pg_temp.expect(ada_sessions = 0,
                         'losing Verified ends every session of the User');
  PERFORM pg_temp.expect(grace_sessions = 1,
                         'losing Verified leaves another User''s sessions');
  PERFORM pg_temp.expect(site_session_user(pg_temp.sha('ada one')) IS NULL,
                         'the old token of an Unverified User is dead');
  PERFORM pg_temp.expect(site_session_user(pg_temp.sha('ada two')) IS NULL,
                         'every old token of an Unverified User is dead');
  PERFORM pg_temp.expect(
    site_session_user(pg_temp.sha('grace live'))
      IS NOT DISTINCT FROM pg_temp.uid('grace@example.com'),
    'another User''s session still signs in');
END
$$;

-- Ada is not Verified any more, so no new session may be written for her until
-- she verifies again.
SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, expires_at)
          VALUES (%L, %s, now() + interval ''1 day'')',
         pg_temp.sha('ada after loss'), pg_temp.uid('ada@example.com')),
  '23514', 'site_session_user_verified');

INSERT INTO site_user_verified (user_id) VALUES (pg_temp.uid('ada@example.com'));
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('ada reverified'), pg_temp.uid('ada@example.com'),
        now() + interval '1 day');

DO $$
BEGIN
  PERFORM pg_temp.expect(
    site_session_user(pg_temp.sha('ada reverified'))
      IS NOT DISTINCT FROM pg_temp.uid('ada@example.com'),
    'a session written after verifying again signs in');
END
$$;

-- A session is never updated: moving its start, its end, its token or its User
-- is refused, and each refusal names the guard. The session itself is left as
-- it was.
DO $$
DECLARE
  changed bigint;
BEGIN
  PERFORM pg_temp.refused(
    format('UPDATE site_session SET started_at = started_at - interval %L
             WHERE token_hash = %L',
           '1 hour', pg_temp.sha('grace live')),
    '23514', 'site_session_never_updated');

  PERFORM pg_temp.refused(
    format('UPDATE site_session SET expires_at = expires_at - interval %L
             WHERE token_hash = %L',
           '1 minute', pg_temp.sha('grace live')),
    '23514', 'site_session_never_updated');

  PERFORM pg_temp.refused(
    format('UPDATE site_session SET token_hash = %L WHERE token_hash = %L',
           pg_temp.sha('grace moved token'), pg_temp.sha('grace live')),
    '23514', 'site_session_never_updated');

  PERFORM pg_temp.refused(
    format('UPDATE site_session SET user_id = %s WHERE token_hash = %L',
           pg_temp.uid('ada@example.com'), pg_temp.sha('grace live')),
    '23514', 'site_session_never_updated');

  SELECT count(*) INTO changed
    FROM site_session
   WHERE token_hash = pg_temp.sha('grace live')
     AND user_id = pg_temp.uid('grace@example.com');
  PERFORM pg_temp.expect(changed = 1, 'a refused update leaves the session as it was');
  PERFORM pg_temp.expect(
    site_session_user(pg_temp.sha('grace live'))
      IS NOT DISTINCT FROM pg_temp.uid('grace@example.com'),
    'a refused update leaves the session signing in');
END
$$;

-- A Disabled row is never updated either: changing its time or rekeying it onto
-- another User is refused, so Disabling cannot be moved or have its time
-- rewritten. Deleting the row still enables the User.
INSERT INTO site_user_disabled (user_id) VALUES (pg_temp.uid('blocked@example.com'));

SELECT pg_temp.refused(
  format('UPDATE site_user_disabled SET disabled_at = now() WHERE user_id = %s',
         pg_temp.uid('blocked@example.com')),
  '23514', 'site_user_disabled_never_updated');

SELECT pg_temp.refused(
  format('UPDATE site_user_disabled SET user_id = %s WHERE user_id = %s',
         pg_temp.uid('grace@example.com'), pg_temp.uid('blocked@example.com')),
  '23514', 'site_user_disabled_never_updated');

DO $$
DECLARE
  rekeyed bigint;
BEGIN
  SELECT count(*) INTO rekeyed
    FROM site_user_disabled WHERE user_id = pg_temp.uid('grace@example.com');
  PERFORM pg_temp.expect(rekeyed = 0,
                         'a refused rekey leaves the Disabled row with its User');
END
$$;

DELETE FROM site_user_disabled WHERE user_id = pg_temp.uid('blocked@example.com');
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('blocked enabled'), pg_temp.uid('blocked@example.com'),
        now() + interval '1 day');

DO $$
BEGIN
  PERFORM pg_temp.expect(
    site_session_user(pg_temp.sha('blocked enabled'))
      IS NOT DISTINCT FROM pg_temp.uid('blocked@example.com'),
    'deleting the Disabled row enables the User');
END
$$;

-- A link's only change is being used. For each purpose, an update of its token,
-- its User, its created or its expiry time is refused with that table's guard,
-- and so is an update of an email change's new address.
INSERT INTO email_verification_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('v live'), pg_temp.uid('verify@example.com'),
        now() + interval '24 hours');

SELECT pg_temp.refused(
  format('UPDATE email_verification_link SET token_hash = %L WHERE token_hash = %L',
         pg_temp.sha('v retokened'), pg_temp.sha('v live')),
  '23514', 'email_verification_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE email_verification_link SET user_id = %s WHERE token_hash = %L',
         pg_temp.uid('other@example.com'), pg_temp.sha('v live')),
  '23514', 'email_verification_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE email_verification_link SET created_at = created_at - interval %L
           WHERE token_hash = %L',
         '1 minute', pg_temp.sha('v live')),
  '23514', 'email_verification_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE email_verification_link SET expires_at = expires_at - interval %L
           WHERE token_hash = %L',
         '1 minute', pg_temp.sha('v live')),
  '23514', 'email_verification_link_only_used_changes');

INSERT INTO password_reset_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('r live'), pg_temp.uid('reset@example.com'),
        now() + interval '1 hour');

SELECT pg_temp.refused(
  format('UPDATE password_reset_link SET token_hash = %L WHERE token_hash = %L',
         pg_temp.sha('r retokened'), pg_temp.sha('r live')),
  '23514', 'password_reset_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE password_reset_link SET user_id = %s WHERE token_hash = %L',
         pg_temp.uid('other@example.com'), pg_temp.sha('r live')),
  '23514', 'password_reset_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE password_reset_link SET created_at = created_at - interval %L
           WHERE token_hash = %L',
         '1 minute', pg_temp.sha('r live')),
  '23514', 'password_reset_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE password_reset_link SET expires_at = expires_at - interval %L
           WHERE token_hash = %L',
         '1 second', pg_temp.sha('r live')),
  '23514', 'password_reset_link_only_used_changes');

INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
VALUES (pg_temp.sha('e live'), pg_temp.uid('change@example.com'),
        'changed@example.com', now() + interval '24 hours');

SELECT pg_temp.refused(
  format('UPDATE email_change_link SET token_hash = %L WHERE token_hash = %L',
         pg_temp.sha('e retokened'), pg_temp.sha('e live')),
  '23514', 'email_change_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE email_change_link SET user_id = %s WHERE token_hash = %L',
         pg_temp.uid('other@example.com'), pg_temp.sha('e live')),
  '23514', 'email_change_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE email_change_link SET new_email = %L WHERE token_hash = %L',
         'elsewhere@example.com', pg_temp.sha('e live')),
  '23514', 'email_change_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE email_change_link SET created_at = created_at - interval %L
           WHERE token_hash = %L',
         '1 minute', pg_temp.sha('e live')),
  '23514', 'email_change_link_only_used_changes');

SELECT pg_temp.refused(
  format('UPDATE email_change_link SET expires_at = expires_at - interval %L
           WHERE token_hash = %L',
         '1 minute', pg_temp.sha('e live')),
  '23514', 'email_change_link_only_used_changes');

-- Marking a link used is still allowed, which is how each purpose is followed:
-- the guard refuses the other columns and leaves `used` alone.
DO $$
DECLARE
  first boolean;
  second boolean;
  verified integer;
  stored text;
BEGIN
  first := follow_email_verification_link(pg_temp.sha('v live'));
  PERFORM pg_temp.expect(first, 'a live verification link takes effect');
  second := follow_email_verification_link(pg_temp.sha('v live'));
  PERFORM pg_temp.expect(NOT second, 'a used verification link does nothing');
  SELECT count(*) INTO verified
    FROM site_user_verified WHERE user_id = pg_temp.uid('verify@example.com');
  PERFORM pg_temp.expect(verified = 1, 'the live link made its User Verified');

  first := follow_password_reset_link(pg_temp.sha('r live'), pg_temp.phc('reset new'));
  PERFORM pg_temp.expect(first, 'a live reset link takes effect');
  second := follow_password_reset_link(pg_temp.sha('r live'), pg_temp.phc('reset again'));
  PERFORM pg_temp.expect(NOT second, 'a used reset link does nothing');
  SELECT password_hash INTO stored
    FROM site_user WHERE id = pg_temp.uid('reset@example.com');
  PERFORM pg_temp.expect(stored = pg_temp.phc('reset new'),
                         'the live reset link replaced the hash');

  first := follow_email_change_link(pg_temp.sha('e live'));
  PERFORM pg_temp.expect(first, 'a live email change link takes effect');
  second := follow_email_change_link(pg_temp.sha('e live'));
  PERFORM pg_temp.expect(NOT second, 'a used email change link does nothing');
  SELECT email INTO stored
    FROM site_user WHERE id = pg_temp.uid('change@example.com');
  PERFORM pg_temp.expect(stored = 'changed@example.com',
                         'the live email change link changed the address');
END
$$;

-- The used mark is still final: after a follow, turning it back to false is
-- refused by the rule that was already there, not by the new guard.
SELECT pg_temp.refused(
  format('UPDATE password_reset_link SET used = false WHERE token_hash = %L',
         pg_temp.sha('r live')),
  '23514', 'password_reset_link_used_final');

-- An expired link still does nothing for every purpose.
INSERT INTO email_verification_link (token_hash, user_id, created_at, expires_at)
VALUES (pg_temp.sha('v expired'), pg_temp.uid('expiredv@example.com'),
        now() - interval '2 hours', now() - interval '1 hour');

INSERT INTO password_reset_link (token_hash, user_id, created_at, expires_at)
VALUES (pg_temp.sha('r expired'), pg_temp.uid('expiredr@example.com'),
        now() - interval '2 hours', now() - interval '1 hour');

INSERT INTO email_change_link (token_hash, user_id, new_email, created_at, expires_at)
VALUES (pg_temp.sha('e expired'), pg_temp.uid('expiredc@example.com'),
        'expired-change@example.com',
        now() - interval '2 hours', now() - interval '1 hour');

DO $$
BEGIN
  PERFORM pg_temp.expect(
    NOT follow_email_verification_link(pg_temp.sha('v expired')),
    'an expired verification link does nothing');
  PERFORM pg_temp.expect(
    NOT follow_password_reset_link(pg_temp.sha('r expired'), pg_temp.phc('expired')),
    'an expired reset link does nothing');
  PERFORM pg_temp.expect(
    NOT follow_email_change_link(pg_temp.sha('e expired')),
    'an expired email change link does nothing');
  PERFORM pg_temp.expect(
    NOT EXISTS (SELECT 1 FROM site_user_verified
                 WHERE user_id = pg_temp.uid('expiredv@example.com')),
    'the expired verification link did not verify its User');
  PERFORM pg_temp.expect(
    (SELECT password_hash FROM site_user WHERE id = pg_temp.uid('expiredr@example.com'))
      = pg_temp.phc('expiredr'),
    'the expired reset link did not replace the hash');
  PERFORM pg_temp.expect(
    (SELECT email FROM site_user WHERE id = pg_temp.uid('expiredc@example.com'))
      = 'expiredc@example.com',
    'the expired email change link did not change the address');
END
$$;

-- Deleting a User still deletes their Verified row, sessions and links in one
-- statement, with no error, even though deleting the Verified row now also
-- ends sessions. Cascade holds a used verification link, which a Verified User
-- can: following a link marks it used and then inserts the Verified row. It
-- reaches Verified by issuing and following the link.
INSERT INTO email_verification_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('v cascade'), pg_temp.uid('cascade@example.com'),
        now() + interval '24 hours');

DO $$
BEGIN
  PERFORM pg_temp.expect(
    follow_email_verification_link(pg_temp.sha('v cascade')),
    'the cascade User verifies by following a link');
END
$$;

INSERT INTO site_session (token_hash, user_id, expires_at) VALUES
  (pg_temp.sha('cascade one'), pg_temp.uid('cascade@example.com'), now() + interval '1 day'),
  (pg_temp.sha('cascade two'), pg_temp.uid('cascade@example.com'), now() + interval '1 day');

INSERT INTO password_reset_link (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('r cascade'), pg_temp.uid('cascade@example.com'),
        now() + interval '1 hour');

INSERT INTO email_change_link (token_hash, user_id, new_email, expires_at)
VALUES (pg_temp.sha('e cascade'), pg_temp.uid('cascade@example.com'),
        'cascade-new@example.com', now() + interval '24 hours');

DO $$
DECLARE
  deleted bigint;
BEGIN
  DELETE FROM site_user WHERE id = pg_temp.uid('cascade@example.com');
  GET DIAGNOSTICS deleted = ROW_COUNT;
  PERFORM pg_temp.expect(deleted = 1, 'deleting the User deletes the User');

  PERFORM pg_temp.expect(
    NOT EXISTS (SELECT 1 FROM site_user_verified
                 WHERE user_id = pg_temp.uid('cascade@example.com')),
    'deleting the User deletes the Verified row');
  PERFORM pg_temp.expect(
    NOT EXISTS (SELECT 1 FROM email_verification_link
                 WHERE user_id = pg_temp.uid('cascade@example.com')),
    'deleting the User deletes the verification link');
  PERFORM pg_temp.expect(
    NOT EXISTS (SELECT 1 FROM site_session
                 WHERE user_id = pg_temp.uid('cascade@example.com')),
    'deleting the User deletes the sessions');
  PERFORM pg_temp.expect(
    NOT EXISTS (SELECT 1 FROM password_reset_link
                 WHERE user_id = pg_temp.uid('cascade@example.com')),
    'deleting the User deletes the reset link');
  PERFORM pg_temp.expect(
    NOT EXISTS (SELECT 1 FROM email_change_link
                 WHERE user_id = pg_temp.uid('cascade@example.com')),
    'deleting the User deletes the email change link');
END
$$;

ROLLBACK;
