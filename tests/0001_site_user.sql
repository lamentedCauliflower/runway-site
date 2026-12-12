-- Tests for migration 0001: the shared domains, Users, and whether they are
-- Verified or Disabled.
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

-- A deterministic sha256 digest from a seed: md5's 32 hex digits twice are 64
-- hex digits, which decode to the digest's 32 bytes.
CREATE FUNCTION pg_temp.sha(seed text) RETURNS bytea
  LANGUAGE sql IMMUTABLE
AS $$ SELECT decode(md5($1) || md5($1), 'hex') $$;

-- Run a statement that must be refused, and pin the SQLSTATE and the constraint
-- or rule that refused it. An empty constraint name is how a refusal that is
-- not a constraint (a generated id, say) reports itself.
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

-- The email_address domain accepts the WHATWG form, including every punctuation
-- character it allows in the local part, a 64-octet local part, and an address
-- of exactly 254 octets.
DO $$
DECLARE
  good text;
BEGIN
  FOREACH good IN ARRAY ARRAY[
    'a@example.com',
    'first.last+tag@sub.example.co.uk',
    'x.!#$%&''*+/=?^_`{|}~-y@example.com',
    repeat('a', 64) || '@example.com',
    repeat('a', 64) || '@' || repeat('b', 63) || '.' || repeat('c', 63) || '.' || repeat('d', 61)
  ] LOOP
    PERFORM good::email_address;
  END LOOP;
END
$$;

-- Anything outside that syntax is refused by email_address_format.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[
    'not-an-address',
    'a@@example.com',
    'a b@example.com',
    '@example.com',
    'a@',
    'a@-example.com',
    'a@example..com',
    'a@example.com.',
    'é@example.com',
    'a@example.com ',
    'a@exa_mple.com'
  ] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::email_address', bad),
      '23514', 'email_address_format');
  END LOOP;
END
$$;

-- The local part is at most 64 octets and the whole address at most 254.
SELECT pg_temp.refused(
  format('SELECT %L::email_address', repeat('a', 65) || '@example.com'),
  '23514', 'email_address_local_length');

SELECT pg_temp.refused(
  format('SELECT %L::email_address',
         repeat('a', 64) || '@' || repeat('b', 63) || '.' || repeat('c', 63) || '.' || repeat('d', 62)),
  '23514', 'email_address_length');

-- The display_name domain accepts 1 to 50 characters in NFC, spaces inside, and
-- accented and non-Latin letters.
DO $$
DECLARE
  good text;
BEGIN
  FOREACH good IN ARRAY ARRAY[
    'A',
    'Ada Lovelace',
    'a-b_c 1',
    repeat('a', 50),
    E'Chlo\u00e9',
    E'\u4f60\u597d'
  ] LOOP
    PERFORM good::display_name;
  END LOOP;
END
$$;

-- A Display name that is empty or too long is refused by its length.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY['', repeat('a', 51)] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::display_name', bad),
      '23514', 'display_name_length');
  END LOOP;
END
$$;

-- A Display name with leading or trailing space is refused as untrimmed.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[' Ada', 'Ada ', ' ', E'\u00a0Ada', E'Ada\u3000'] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::display_name', bad),
      '23514', 'display_name_trimmed');
  END LOOP;
END
$$;

-- A Display name with a control character in it is refused, wherever it sits.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[E'Ada\tLovelace', E'Ada\nLovelace', E'Ada\u0007'] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::display_name', bad),
      '23514', 'display_name_control');
  END LOOP;
END
$$;

-- A Display name that is not NFC is refused; the precomposed form is accepted.
SELECT pg_temp.refused(
  format('SELECT %L::display_name', E'Chloe\u0301'),
  '23514', 'display_name_nfc');

-- The board_name domain has the same rules, with a limit of 100 characters.
DO $$
DECLARE
  good text;
BEGIN
  FOREACH good IN ARRAY ARRAY['B', 'Boards and ideas', repeat('a', 100), E'Chlo\u00e9'] LOOP
    PERFORM good::board_name;
  END LOOP;
END
$$;

DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY['', repeat('a', 101)] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::board_name', bad),
      '23514', 'board_name_length');
  END LOOP;
END
$$;

DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[' Board', 'Board ', ' ', E'\u00a0Board', E'Board\u3000'] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::board_name', bad),
      '23514', 'board_name_trimmed');
  END LOOP;
END
$$;

DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[E'Board\tname', E'Board\nname', E'Board\u0007'] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::board_name', bad),
      '23514', 'board_name_control');
  END LOOP;
END
$$;

SELECT pg_temp.refused(
  format('SELECT %L::board_name', E'Chloe\u0301'),
  '23514', 'board_name_nfc');

-- The argon2id_phc domain accepts the C2SP PHC form with the shortest and the
-- longest salt and hash the spec allows: 8 and 48 salt bytes, 11 and 64
-- characters; 12 and 64 hash bytes, 16 and 86 characters.
DO $$
DECLARE
  good text;
BEGIN
  FOREACH good IN ARRAY ARRAY[
    '$argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 16),
    '$argon2id$v=19$m=9999999999,t=9999999999,p=999$' || repeat('A', 64) || '$' || repeat('B', 86),
    pg_temp.phc('a typical string')
  ] LOOP
    PERFORM good::argon2id_phc;
  END LOOP;
END
$$;

-- A malformed PHC string is refused by argon2id_phc_format.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[
    '$argon2i$v=19$m=1,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 16),
    'argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 16),
    '$argon2id$v=19$m=,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 16),
    '$argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 10) || '$' || repeat('B', 16),
    '$argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 65) || '$' || repeat('B', 16),
    '$argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 15),
    '$argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 87),
    '$argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 16) || '$keyid',
    '$argon2id$v=19$m=1,t=1,p=1$' || repeat('A', 11) || '$' || repeat('B', 16) || E'\n',
    ''
  ] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::argon2id_phc', bad),
      '23514', 'argon2id_phc_format');
  END LOOP;
END
$$;

-- The sha256_digest domain accepts exactly 32 octets and nothing else.
DO $$
BEGIN
  PERFORM pg_temp.sha('digest')::sha256_digest;
END
$$;

DO $$
DECLARE
  bad bytea;
BEGIN
  FOREACH bad IN ARRAY ARRAY[
    decode(repeat('00', 31), 'hex'),
    decode(repeat('00', 33), 'hex'),
    ''::bytea
  ] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::sha256_digest', bad),
      '23514', 'sha256_digest_length');
  END LOOP;
END
$$;

-- The image_id domain accepts a positive bigint and refuses zero or a negative.
DO $$
BEGIN
  PERFORM 1::image_id;
  PERFORM 9223372036854775807::image_id;
END
$$;

DO $$
DECLARE
  bad bigint;
BEGIN
  FOREACH bad IN ARRAY ARRAY[0, -1] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::image_id', bad),
      '23514', 'image_id_positive');
  END LOOP;
END
$$;

-- The site_user table stores the address as typed and generates the id.
INSERT INTO site_user (email, display_name, password_hash)
VALUES ('MiXeD@Example.com', 'Mixed', pg_temp.phc('mixed'));

DO $$
DECLARE
  stored text;
BEGIN
  SELECT email INTO stored FROM site_user WHERE email = 'MiXeD@Example.com';
  IF stored IS DISTINCT FROM 'MiXeD@Example.com' THEN
    RAISE EXCEPTION 'the address was not stored as typed: %', quote_literal(stored);
  END IF;
END
$$;

-- A caller cannot supply an id.
SELECT pg_temp.refused(
  format('INSERT INTO site_user (id, email, display_name, password_hash) VALUES (42, %L, %L, %L)',
         'given@example.com', 'Given', pg_temp.phc('given')),
  '428C9', '');

-- The email address is unique without regard to case, through the unique index
-- site_user_email_key; the Display name need not be.
INSERT INTO site_user (email, display_name, password_hash)
VALUES ('a@example.com', 'Ada', pg_temp.phc('ada'));

SELECT pg_temp.refused(
  format('INSERT INTO site_user (email, display_name, password_hash) VALUES (%L, %L, %L)',
         'A@Example.com', 'Another Ada', pg_temp.phc('another ada')),
  '23505', 'site_user_email_key');

INSERT INTO site_user (email, display_name, password_hash)
VALUES ('grace@example.com', 'Ada', pg_temp.phc('grace'));

-- signed_up_at defaults to the time the row is written, and id is generated.
DO $$
DECLARE
  missing integer;
BEGIN
  SELECT count(*) INTO missing
    FROM site_user
   WHERE signed_up_at IS NULL OR id IS NULL OR id <= 0;
  IF missing <> 0 THEN
    RAISE EXCEPTION '% Users have no generated id or no sign-up time', missing;
  END IF;
END
$$;

CREATE TEMP TABLE site_user_ids (email text PRIMARY KEY, id bigint NOT NULL);
INSERT INTO site_user_ids SELECT email, id FROM site_user;
CREATE FUNCTION pg_temp.uid(email text) RETURNS bigint
  LANGUAGE sql STABLE
AS $$ SELECT id FROM site_user_ids WHERE email = $1 $$;

-- A User is Verified at most once, and the Verified row is never updated.
INSERT INTO site_user_verified (user_id) VALUES (pg_temp.uid('a@example.com'));

SELECT pg_temp.refused(
  format('INSERT INTO site_user_verified (user_id) VALUES (%s)', pg_temp.uid('a@example.com')),
  '23505', 'site_user_verified_pkey');

SELECT pg_temp.refused(
  format('UPDATE site_user_verified SET verified_at = now() WHERE user_id = %s',
         pg_temp.uid('a@example.com')),
  '23514', 'site_user_verified_never_updated');

SELECT pg_temp.refused(
  format('INSERT INTO site_user_verified (user_id) VALUES (%s)',
         pg_temp.uid('a@example.com') + 100000),
  '23503', 'site_user_verified_user_id_fkey');

-- Disabling inserts a row and leaves the User's row alone; enabling deletes the
-- row and leaves the User's row alone, so a User may be disabled again later.
INSERT INTO site_user_disabled (user_id) VALUES (pg_temp.uid('grace@example.com'));

DO $$
DECLARE
  disabled integer;
  users integer;
BEGIN
  SELECT count(*) INTO disabled FROM site_user_disabled WHERE user_id = pg_temp.uid('grace@example.com');
  SELECT count(*) INTO users FROM site_user WHERE id = pg_temp.uid('grace@example.com');
  IF disabled <> 1 OR users <> 1 THEN
    RAISE EXCEPTION 'disabling grace left % Disabled rows and % User rows', disabled, users;
  END IF;
END
$$;

SELECT pg_temp.refused(
  format('UPDATE site_user_disabled SET disabled_at = now() WHERE user_id = %s',
         pg_temp.uid('grace@example.com')),
  '23514', 'site_user_disabled_never_updated');

DELETE FROM site_user_disabled WHERE user_id = pg_temp.uid('grace@example.com');

DO $$
DECLARE
  disabled integer;
  users integer;
BEGIN
  SELECT count(*) INTO disabled FROM site_user_disabled WHERE user_id = pg_temp.uid('grace@example.com');
  SELECT count(*) INTO users FROM site_user WHERE id = pg_temp.uid('grace@example.com');
  IF disabled <> 0 OR users <> 1 THEN
    RAISE EXCEPTION 'enabling grace left % Disabled rows and % User rows', disabled, users;
  END IF;
END
$$;

INSERT INTO site_user_disabled (user_id) VALUES (pg_temp.uid('grace@example.com'));

SELECT pg_temp.refused(
  format('INSERT INTO site_user_disabled (user_id) VALUES (%s)',
         pg_temp.uid('grace@example.com') + 100000),
  '23503', 'site_user_disabled_user_id_fkey');

-- The cleanup statement deletes exactly the Users who are not Verified and
-- whose sign-up is older than 7 days. A User exactly 7 days old is not older,
-- a recent User is not, and an old User who is Verified stays.
INSERT INTO site_user (email, display_name, password_hash, signed_up_at)
VALUES
  ('cleanup-old@example.com', 'Old', pg_temp.phc('cleanup old'), now() - interval '8 days'),
  ('cleanup-boundary@example.com', 'Boundary', pg_temp.phc('cleanup boundary'), now() - interval '7 days'),
  ('cleanup-recent@example.com', 'Recent', pg_temp.phc('cleanup recent'), now() - interval '6 days'),
  ('cleanup-verified@example.com', 'Verified', pg_temp.phc('cleanup verified'), now() - interval '8 days');

INSERT INTO site_user_verified (user_id)
SELECT id FROM site_user WHERE email = 'cleanup-verified@example.com';

DO $$
DECLARE
  deleted bigint;
  remaining text;
BEGIN
  DELETE FROM site_user u
   WHERE u.signed_up_at < now() - interval '7 days'
     AND NOT EXISTS (
       SELECT 1 FROM site_user_verified v WHERE v.user_id = u.id
     );
  GET DIAGNOSTICS deleted = ROW_COUNT;

  IF deleted <> 1 THEN
    RAISE EXCEPTION 'the cleanup deleted % Users, expected exactly 1', deleted;
  END IF;

  SELECT string_agg(email, ',' ORDER BY email) INTO remaining
    FROM site_user
   WHERE email LIKE 'cleanup-%';
  IF remaining IS DISTINCT FROM
     'cleanup-boundary@example.com,cleanup-recent@example.com,cleanup-verified@example.com' THEN
    RAISE EXCEPTION 'the cleanup left the wrong Users: %', quote_literal(remaining);
  END IF;
END
$$;

-- Deleting a User deletes their Verified and Disabled rows with it.
INSERT INTO site_user (email, display_name, password_hash)
VALUES ('cascade@example.com', 'Cascade', pg_temp.phc('cascade'));

INSERT INTO site_user_ids SELECT email, id FROM site_user WHERE email = 'cascade@example.com';

INSERT INTO site_user_verified (user_id) VALUES (pg_temp.uid('cascade@example.com'));
INSERT INTO site_user_disabled (user_id) VALUES (pg_temp.uid('cascade@example.com'));

DO $$
DECLARE
  verified integer;
  disabled integer;
BEGIN
  DELETE FROM site_user WHERE id = pg_temp.uid('cascade@example.com');

  SELECT count(*) INTO verified FROM site_user_verified WHERE user_id = pg_temp.uid('cascade@example.com');
  SELECT count(*) INTO disabled FROM site_user_disabled WHERE user_id = pg_temp.uid('cascade@example.com');
  IF verified <> 0 OR disabled <> 0 THEN
    RAISE EXCEPTION 'deleting the User left % Verified and % Disabled rows', verified, disabled;
  END IF;
END
$$;

ROLLBACK;
