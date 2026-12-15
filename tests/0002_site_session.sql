-- Tests for migration 0002: sessions and failed sign-ins.
--
-- Each assertion raises an exception when the schema accepts something it must
-- refuse, or refuses something it must accept. psql runs with ON_ERROR_STOP=on,
-- so a raise fails the harness. The file runs in one transaction and rolls it
-- back, so it leaves nothing behind for later files.

BEGIN;

-- A deterministic argon2id PHC string from a seed: the C2SP form, with a 32
-- character salt and a 32 character hash, both B64 without padding, so within
-- the domain's bounds of 11 to 64 and 16 to 86 characters.
CREATE FUNCTION pg_temp.phc(seed text) RETURNS text
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT '$argon2id$v=19$m=65536,t=3,p=4$' || md5('salt' || seed) || '$' || md5(seed)
$$;

-- A deterministic sha256 digest from a seed, as in 0001's tests: md5's 32 hex
-- digits twice are 64 hex digits, which decode to the digest's 32 bytes.
CREATE FUNCTION pg_temp.sha(seed text) RETURNS bytea
  LANGUAGE sql IMMUTABLE
AS $$ SELECT decode(md5($1) || md5($1), 'hex') $$;

-- Run a statement that must be refused, and pin the SQLSTATE and the constraint
-- or rule that refused it.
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

-- Ada and Grace are Verified and enabled, `unverified` is not Verified,
-- `disabled` is Verified and Disabled, `shadow` is Verified and enabled, and
-- `cascade` exists only so that deleting it can be tested.
INSERT INTO site_user (email, display_name, password_hash)
VALUES
  ('ada@example.com', 'Ada', pg_temp.phc('ada')),
  ('grace@example.com', 'Grace', pg_temp.phc('grace')),
  ('unverified@example.com', 'Unverified', pg_temp.phc('unverified')),
  ('disabled@example.com', 'Disabled', pg_temp.phc('disabled')),
  ('shadow@example.com', 'Shadow', pg_temp.phc('shadow')),
  ('cascade@example.com', 'Cascade', pg_temp.phc('cascade'));

CREATE TEMP TABLE user_ids (email text PRIMARY KEY, id bigint NOT NULL);
INSERT INTO user_ids SELECT email, id FROM site_user;
CREATE FUNCTION pg_temp.uid(email text) RETURNS bigint
  LANGUAGE sql STABLE
AS $$ SELECT id FROM user_ids WHERE email = $1 $$;

INSERT INTO site_user_verified (user_id)
SELECT id FROM site_user
 WHERE email <> 'unverified@example.com';

INSERT INTO site_user_disabled (user_id)
VALUES (pg_temp.uid('disabled@example.com'));

-- A User who is not Verified has no session, and the refusal names its guard.
SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, expires_at)'
         ' VALUES (%L, %s, now() + interval %L)',
         pg_temp.sha('unverified'), pg_temp.uid('unverified@example.com'), '1 day'),
  '23514', 'site_session_user_verified');

-- A User who is Disabled has no session, and the refusal names its own guard.
SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, expires_at)'
         ' VALUES (%L, %s, now() + interval %L)',
         pg_temp.sha('disabled'), pg_temp.uid('disabled@example.com'), '1 day'),
  '23514', 'site_session_user_enabled');

-- A session names a User who exists.
SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, expires_at)'
         ' VALUES (%L, %s, now() + interval %L)',
         pg_temp.sha('nobody'), 999999999, '1 day'),
  '23503', 'site_session_user_id_fkey');

-- A session ends after it starts: an earlier end and an equal end are refused.
SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, started_at, expires_at)'
         ' VALUES (%L, %s, %L, %L)',
         pg_temp.sha('ends first'), pg_temp.uid('ada@example.com'),
         '2026-01-01 00:00:00+00', '2025-12-31 00:00:00+00'),
  '23514', 'site_session_expires_after_start');

SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, started_at, expires_at)'
         ' VALUES (%L, %s, %L, %L)',
         pg_temp.sha('ends at start'), pg_temp.uid('ada@example.com'),
         '2026-01-01 00:00:00+00', '2026-01-01 00:00:00+00'),
  '23514', 'site_session_expires_after_start');

-- A session is at most 30 days long; one second more is refused.
SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, started_at, expires_at)'
         ' VALUES (%L, %s, %L, %L)',
         pg_temp.sha('too long'), pg_temp.uid('ada@example.com'),
         '2026-01-01 00:00:00+00', '2026-01-31 00:00:01+00'),
  '23514', 'site_session_expires_within_30_days');

-- Two live sessions and one session of exactly 30 days (expired now) for Ada,
-- one expired session for Ada, and one live session for Grace.
INSERT INTO site_session (token_hash, user_id, started_at, expires_at)
VALUES
  (pg_temp.sha('ada live'), pg_temp.uid('ada@example.com'),
   now() - interval '1 hour', now() + interval '1 hour'),
  (pg_temp.sha('ada second'), pg_temp.uid('ada@example.com'),
   now() - interval '30 minutes', now() + interval '1 hour'),
  (pg_temp.sha('ada 30 days'), pg_temp.uid('ada@example.com'),
   '2025-12-01 00:00:00+00', '2025-12-31 00:00:00+00'),
  (pg_temp.sha('ada expired'), pg_temp.uid('ada@example.com'),
   now() - interval '2 hours', now() - interval '1 hour'),
  (pg_temp.sha('grace live'), pg_temp.uid('grace@example.com'),
   now() - interval '1 hour', now() + interval '1 hour');

-- A token hash names one session.
SELECT pg_temp.refused(
  format('INSERT INTO site_session (token_hash, user_id, expires_at)'
         ' VALUES (%L, %s, now() + interval %L)',
         pg_temp.sha('ada live'), pg_temp.uid('grace@example.com'), '1 day'),
  '23505', 'site_session_pkey');

-- Moving a session to another User is guarded as creating one: an UPDATE of
-- user_id cannot hand a session to a User who is not Verified, nor to one who
-- is Disabled, and each refusal names its guard.
SELECT pg_temp.refused(
  format('UPDATE site_session SET user_id = %s WHERE token_hash = %L',
         pg_temp.uid('unverified@example.com'), pg_temp.sha('ada live')),
  '23514', 'site_session_user_verified');

SELECT pg_temp.refused(
  format('UPDATE site_session SET user_id = %s WHERE token_hash = %L',
         pg_temp.uid('disabled@example.com'), pg_temp.sha('ada live')),
  '23514', 'site_session_user_enabled');

-- A refused move leaves the session with the User it named.
DO $$
DECLARE
  still_ada bigint;
BEGIN
  still_ada := site_session_user(pg_temp.sha('ada live'));

  IF still_ada IS DISTINCT FROM pg_temp.uid('ada@example.com') THEN
    RAISE EXCEPTION 'a refused move left the session with %, expected %',
      still_ada, pg_temp.uid('ada@example.com');
  END IF;
END
$$;

-- site_session_user returns the User of a live session, and NULL for an expired
-- session, a session of exactly 30 days that has since expired, and an unknown
-- hash.
DO $$
DECLARE
  live_ada bigint;
  live_grace bigint;
  expired bigint;
  boundary bigint;
  unknown bigint;
BEGIN
  live_ada := site_session_user(pg_temp.sha('ada live'));
  live_grace := site_session_user(pg_temp.sha('grace live'));
  expired := site_session_user(pg_temp.sha('ada expired'));
  boundary := site_session_user(pg_temp.sha('ada 30 days'));
  unknown := site_session_user(pg_temp.sha('no such token'));

  IF live_ada IS DISTINCT FROM pg_temp.uid('ada@example.com') THEN
    RAISE EXCEPTION 'the live session of ada returned %, expected %',
      live_ada, pg_temp.uid('ada@example.com');
  END IF;
  IF live_grace IS DISTINCT FROM pg_temp.uid('grace@example.com') THEN
    RAISE EXCEPTION 'the live session of grace returned %, expected %',
      live_grace, pg_temp.uid('grace@example.com');
  END IF;
  IF expired IS NOT NULL THEN
    RAISE EXCEPTION 'the expired session returned %, expected NULL', expired;
  END IF;
  IF boundary IS NOT NULL THEN
    RAISE EXCEPTION 'the 30-day session returned %, expected NULL', boundary;
  END IF;
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'an unknown token hash returned %, expected NULL', unknown;
  END IF;
END
$$;

-- A session that expires while the transaction is open is expired at the
-- statement's clock, not the transaction's: insert one ending a second after
-- the insert, sleep past it, and site_session_user must return NULL.
INSERT INTO site_session (token_hash, user_id, started_at, expires_at)
VALUES
  (pg_temp.sha('ada expiring'), pg_temp.uid('ada@example.com'),
   statement_timestamp() - interval '1 second',
   statement_timestamp() + interval '1 second');

SELECT pg_sleep(2);

DO $$
DECLARE
  expiring bigint;
BEGIN
  expiring := site_session_user(pg_temp.sha('ada expiring'));

  IF expiring IS NOT NULL THEN
    RAISE EXCEPTION 'a session that expired mid-transaction returned %, expected NULL',
      expiring;
  END IF;
END
$$;

DELETE FROM site_session WHERE token_hash = pg_temp.sha('ada expiring');

-- Signing out one browser is one DELETE, and it ends only that session.
DO $$
DECLARE
  deleted bigint;
BEGIN
  DELETE FROM site_session WHERE token_hash = pg_temp.sha('ada live');
  GET DIAGNOSTICS deleted = ROW_COUNT;

  IF deleted <> 1 THEN
    RAISE EXCEPTION 'signing out one session deleted %, expected 1', deleted;
  END IF;
  IF (SELECT count(*) FROM site_session
       WHERE user_id = pg_temp.uid('ada@example.com')) <> 3 THEN
    RAISE EXCEPTION 'signing out one session left the wrong number of ada''s sessions';
  END IF;
END
$$;

-- Ending all of a User's sessions but one is one DELETE.
DO $$
DECLARE
  deleted bigint;
BEGIN
  DELETE FROM site_session
   WHERE user_id = pg_temp.uid('ada@example.com')
     AND token_hash <> pg_temp.sha('ada second');
  GET DIAGNOSTICS deleted = ROW_COUNT;

  IF deleted <> 2 THEN
    RAISE EXCEPTION 'ending all but one session deleted %, expected 2', deleted;
  END IF;
  IF (SELECT count(*) FROM site_session
       WHERE user_id = pg_temp.uid('ada@example.com')) <> 1 THEN
    RAISE EXCEPTION 'ending all but one session left the wrong number of ada''s sessions';
  END IF;
END
$$;

-- Ending every session of a User is one DELETE, and leaves another User's
-- sessions alone.
DO $$
DECLARE
  deleted bigint;
BEGIN
  DELETE FROM site_session WHERE user_id = pg_temp.uid('ada@example.com');
  GET DIAGNOSTICS deleted = ROW_COUNT;

  IF deleted <> 1 THEN
    RAISE EXCEPTION 'ending every session deleted %, expected 1', deleted;
  END IF;
  IF (SELECT count(*) FROM site_session
       WHERE user_id = pg_temp.uid('ada@example.com')) <> 0 THEN
    RAISE EXCEPTION 'ending every session left some of ada''s sessions';
  END IF;
  IF site_session_user(pg_temp.sha('grace live'))
       IS DISTINCT FROM pg_temp.uid('grace@example.com') THEN
    RAISE EXCEPTION 'ending ada''s sessions ended grace''s';
  END IF;
END
$$;

-- Disabling Ada deletes every session of hers in the same transaction and
-- leaves Grace's alone. Enabling her again restores none of them, and a new
-- session can then be signed in.
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES
  (pg_temp.sha('ada before disable 1'), pg_temp.uid('ada@example.com'), now() + interval '1 day'),
  (pg_temp.sha('ada before disable 2'), pg_temp.uid('ada@example.com'), now() + interval '1 day');

INSERT INTO site_user_disabled (user_id) VALUES (pg_temp.uid('ada@example.com'));

DO $$
DECLARE
  ada_sessions bigint;
  grace_sessions bigint;
BEGIN
  SELECT count(*) INTO ada_sessions
    FROM site_session WHERE user_id = pg_temp.uid('ada@example.com');
  SELECT count(*) INTO grace_sessions
    FROM site_session WHERE user_id = pg_temp.uid('grace@example.com');

  IF ada_sessions <> 0 THEN
    RAISE EXCEPTION 'disabling ada left % of her sessions, expected none', ada_sessions;
  END IF;
  IF grace_sessions <> 1 THEN
    RAISE EXCEPTION 'disabling ada left % of grace''s sessions, expected 1', grace_sessions;
  END IF;
  IF site_session_user(pg_temp.sha('ada before disable 1')) IS NOT NULL THEN
    RAISE EXCEPTION 'a session ended by disabling still returned its User';
  END IF;
END
$$;

DELETE FROM site_user_disabled WHERE user_id = pg_temp.uid('ada@example.com');

DO $$
BEGIN
  IF (SELECT count(*) FROM site_session
       WHERE user_id = pg_temp.uid('ada@example.com')) <> 0 THEN
    RAISE EXCEPTION 'enabling ada restored some of her sessions';
  END IF;
END
$$;

INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('ada reenabled'), pg_temp.uid('ada@example.com'), now() + interval '1 day');

DO $$
BEGIN
  IF site_session_user(pg_temp.sha('ada reenabled'))
       IS DISTINCT FROM pg_temp.uid('ada@example.com') THEN
    RAISE EXCEPTION 'a session signed in after enabling ada did not return her';
  END IF;
END
$$;

-- Replacing a password hash ends every session of that User, and only theirs.
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('ada again'), pg_temp.uid('ada@example.com'), now() + interval '1 day');

UPDATE site_user
   SET password_hash = pg_temp.phc('ada replacement')
 WHERE id = pg_temp.uid('ada@example.com');

DO $$
DECLARE
  ada_sessions bigint;
  grace_sessions bigint;
BEGIN
  SELECT count(*) INTO ada_sessions
    FROM site_session WHERE user_id = pg_temp.uid('ada@example.com');
  SELECT count(*) INTO grace_sessions
    FROM site_session WHERE user_id = pg_temp.uid('grace@example.com');

  IF ada_sessions <> 0 THEN
    RAISE EXCEPTION 'replacing ada''s hash left % of her sessions, expected none', ada_sessions;
  END IF;
  IF grace_sessions <> 1 THEN
    RAISE EXCEPTION 'replacing ada''s hash left % of grace''s sessions, expected 1', grace_sessions;
  END IF;
END
$$;

-- Writing the same hash again changes nothing, so it ends no session.
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('ada after change'), pg_temp.uid('ada@example.com'), now() + interval '1 day');

UPDATE site_user
   SET password_hash = pg_temp.phc('ada replacement')
 WHERE id = pg_temp.uid('ada@example.com');

DO $$
BEGIN
  IF (SELECT count(*) FROM site_session
       WHERE user_id = pg_temp.uid('ada@example.com')) <> 1 THEN
    RAISE EXCEPTION 'rewriting the same password hash ended a session';
  END IF;
END
$$;

-- A session row for a Disabled User cannot be written through the schema, but
-- site_session_user treats one as dead; make the state with the disable
-- trigger off to prove that clause of the function.
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('shadow live'), pg_temp.uid('shadow@example.com'), now() + interval '1 day');

ALTER TABLE site_user_disabled DISABLE TRIGGER site_user_disabled_ends_sessions;
INSERT INTO site_user_disabled (user_id) VALUES (pg_temp.uid('shadow@example.com'));

DO $$
BEGIN
  IF site_session_user(pg_temp.sha('shadow live')) IS NOT NULL THEN
    RAISE EXCEPTION 'a session of a Disabled User returned its User';
  END IF;
END
$$;

DELETE FROM site_user_disabled WHERE user_id = pg_temp.uid('shadow@example.com');
ALTER TABLE site_user_disabled ENABLE TRIGGER site_user_disabled_ends_sessions;
DELETE FROM site_session WHERE token_hash = pg_temp.sha('shadow live');

-- A failed sign-in is one upsert per User: the first inserts the row and each
-- later one raises the count.
INSERT INTO sign_in_failure (user_id)
VALUES (pg_temp.uid('ada@example.com'))
ON CONFLICT (user_id) DO UPDATE
  SET failures = sign_in_failure.failures + 1,
      last_failed_at = now();
INSERT INTO sign_in_failure (user_id)
VALUES (pg_temp.uid('ada@example.com'))
ON CONFLICT (user_id) DO UPDATE
  SET failures = sign_in_failure.failures + 1,
      last_failed_at = now();
INSERT INTO sign_in_failure (user_id)
VALUES (pg_temp.uid('ada@example.com'))
ON CONFLICT (user_id) DO UPDATE
  SET failures = sign_in_failure.failures + 1,
      last_failed_at = now();

INSERT INTO sign_in_failure (user_id)
VALUES (pg_temp.uid('grace@example.com'))
ON CONFLICT (user_id) DO UPDATE
  SET failures = sign_in_failure.failures + 1,
      last_failed_at = now();
INSERT INTO sign_in_failure (user_id)
VALUES (pg_temp.uid('grace@example.com'))
ON CONFLICT (user_id) DO UPDATE
  SET failures = sign_in_failure.failures + 1,
      last_failed_at = now();

DO $$
DECLARE
  ada_failures integer;
  grace_failures integer;
BEGIN
  SELECT failures INTO ada_failures
    FROM sign_in_failure WHERE user_id = pg_temp.uid('ada@example.com');
  SELECT failures INTO grace_failures
    FROM sign_in_failure WHERE user_id = pg_temp.uid('grace@example.com');

  IF ada_failures <> 3 THEN
    RAISE EXCEPTION 'ada has % failures, expected 3', ada_failures;
  END IF;
  IF grace_failures <> 2 THEN
    RAISE EXCEPTION 'grace has % failures, expected 2', grace_failures;
  END IF;
END
$$;

-- The count is at least one.
DO $$
DECLARE
  bad integer;
BEGIN
  FOREACH bad IN ARRAY ARRAY[0, -1] LOOP
    PERFORM pg_temp.refused(
      format('INSERT INTO sign_in_failure (user_id, failures) VALUES (%s, %s)',
             pg_temp.uid('grace@example.com'), bad),
      '23514', 'sign_in_failure_failures_positive');
  END LOOP;
END
$$;

-- A failure names a User who exists.
SELECT pg_temp.refused(
  format('INSERT INTO sign_in_failure (user_id) VALUES (%s)', 999999999),
  '23503', 'sign_in_failure_user_id_fkey');

-- A successful sign-in, one session insert, resets the User's count and leaves
-- another User's count alone.
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('ada signs in'), pg_temp.uid('ada@example.com'), now() + interval '1 day');

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM sign_in_failure
              WHERE user_id = pg_temp.uid('ada@example.com')) THEN
    RAISE EXCEPTION 'a successful sign-in left ada''s failure count';
  END IF;
  IF (SELECT failures FROM sign_in_failure
       WHERE user_id = pg_temp.uid('grace@example.com')) <> 2 THEN
    RAISE EXCEPTION 'a successful sign-in reset grace''s failure count';
  END IF;
END
$$;

-- Deleting a User deletes their sessions and their failure row.
INSERT INTO site_session (token_hash, user_id, expires_at)
VALUES (pg_temp.sha('cascade session'), pg_temp.uid('cascade@example.com'), now() + interval '1 day');
INSERT INTO sign_in_failure (user_id) VALUES (pg_temp.uid('cascade@example.com'));

DO $$
BEGIN
  DELETE FROM site_user WHERE id = pg_temp.uid('cascade@example.com');

  IF EXISTS (SELECT 1 FROM site_session
              WHERE user_id = pg_temp.uid('cascade@example.com')) THEN
    RAISE EXCEPTION 'deleting the User left a session';
  END IF;
  IF EXISTS (SELECT 1 FROM sign_in_failure
              WHERE user_id = pg_temp.uid('cascade@example.com')) THEN
    RAISE EXCEPTION 'deleting the User left a failure row';
  END IF;
END
$$;

ROLLBACK;
