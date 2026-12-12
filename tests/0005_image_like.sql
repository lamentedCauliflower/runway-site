-- Tests for migration 0005: Likes, a User's private mark on an Image.
--
-- Each assertion raises an exception when the schema accepts something it must
-- refuse, or refuses something it must accept. psql runs with ON_ERROR_STOP=on,
-- so a raise fails the harness. The file runs in one transaction and rolls it
-- back, so it leaves nothing behind for later files.

BEGIN;

-- A deterministic argon2id PHC string from a seed, as tests/0001_site_user.sql
-- makes one: the C2SP form, within the domain's bounds.
CREATE FUNCTION pg_temp.phc(seed text) RETURNS text
  LANGUAGE sql IMMUTABLE
AS $$
  SELECT '$argon2id$v=19$m=65536,t=3,p=4$' || md5('salt' || seed) || '$' || md5(seed)
$$;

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

-- The plan of a query as JSONB, for the index assertions below.
CREATE FUNCTION pg_temp.plan(query text) RETURNS jsonb
  LANGUAGE plpgsql
AS $$
DECLARE
  line text;
  result jsonb;
BEGIN
  FOR line IN EXECUTE 'EXPLAIN (FORMAT JSON) ' || query LOOP
    result := line::jsonb;
  END LOOP;
  RETURN result;
END
$$;

INSERT INTO site_user (email, display_name, password_hash) VALUES
  ('ada@example.com', 'Ada', pg_temp.phc('ada')),
  ('grace@example.com', 'Ada', pg_temp.phc('grace')),
  ('pager@example.com', 'Pager', pg_temp.phc('pager'));

CREATE TEMP TABLE users (email text PRIMARY KEY, id bigint NOT NULL);
INSERT INTO users SELECT email, id FROM site_user;
CREATE FUNCTION pg_temp.uid(email text) RETURNS bigint
  LANGUAGE sql STABLE
AS $$ SELECT id FROM users WHERE email = $1 $$;

-- A User Likes an Image, and the Like records when they did.
INSERT INTO image_like (user_id, image_id) VALUES (pg_temp.uid('ada@example.com'), 10);

DO $$
BEGIN
  IF (SELECT count(*) FROM image_like
       WHERE user_id = pg_temp.uid('ada@example.com') AND image_id = 10) <> 1 THEN
    RAISE EXCEPTION 'the Like was not stored';
  END IF;
  IF (SELECT count(*) FROM image_like WHERE liked_at IS NULL) <> 0 THEN
    RAISE EXCEPTION 'a Like was stored without its time';
  END IF;
END
$$;

-- A second Like of the same pair raises unique_violation on the primary key,
-- even at another time: one User Likes one Image once.
SELECT pg_temp.refused(
  format('INSERT INTO image_like (user_id, image_id, liked_at) VALUES (%s, 10, now())',
         pg_temp.uid('ada@example.com')),
  '23505', 'image_like_pkey');

-- A different User may Like the same Image, and the same User a different one.
INSERT INTO image_like (user_id, image_id) VALUES
  (pg_temp.uid('grace@example.com'), 10),
  (pg_temp.uid('ada@example.com'), 11);

-- The image_id domain refuses a Like of an Image id of zero or less.
DO $$
DECLARE
  bad bigint;
BEGIN
  FOREACH bad IN ARRAY ARRAY[0, -1, -9223372036854775808] LOOP
    PERFORM pg_temp.refused(
      format('INSERT INTO image_like (user_id, image_id) VALUES (%s, %s)',
             pg_temp.uid('ada@example.com'), bad),
      '23514', 'image_id_positive');
  END LOOP;
END
$$;

-- The Like belongs to a User: an id that is no User is refused.
SELECT pg_temp.refused(
  format('INSERT INTO image_like (user_id, image_id) VALUES (%s, 12)',
         pg_temp.uid('ada@example.com') + 100000),
  '23503', 'image_like_user_id_fkey');

-- Removing a Like is one DELETE, which leaves the User's other Likes alone.
DO $$
DECLARE
  deleted bigint;
BEGIN
  DELETE FROM image_like
   WHERE user_id = pg_temp.uid('ada@example.com') AND image_id = 10;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  IF deleted <> 1 THEN
    RAISE EXCEPTION 'removing a Like deleted % rows, expected 1', deleted;
  END IF;
  IF (SELECT count(*) FROM image_like
       WHERE user_id = pg_temp.uid('ada@example.com') AND image_id = 11) <> 1 THEN
    RAISE EXCEPTION 'removing a Like removed another Like of the same User';
  END IF;
END
$$;

-- Removing a Like that is not there deletes nothing.
DO $$
DECLARE
  deleted bigint;
BEGIN
  DELETE FROM image_like
   WHERE user_id = pg_temp.uid('ada@example.com') AND image_id = 10;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  IF deleted <> 0 THEN
    RAISE EXCEPTION 'removing an absent Like deleted % rows', deleted;
  END IF;
END
$$;

-- The keyset query, page after page, returns every Like of the User once,
-- newest first, with ties broken by the Image id. The pager has 11 Likes, and
-- pages of 3 split every tie group but one.
INSERT INTO image_like (user_id, image_id, liked_at)
SELECT pg_temp.uid('pager@example.com'), image_id, liked_at
  FROM (VALUES
    (1::bigint, timestamptz '2026-01-01 09:00:00+00'),
    (2,        timestamptz '2026-01-01 10:00:00+00'),
    (3,        timestamptz '2026-01-01 10:00:00+00'),
    (4,        timestamptz '2026-01-01 10:00:00+00'),
    (5,        timestamptz '2026-01-02 08:00:00+00'),
    (6,        timestamptz '2026-01-02 08:00:00+00'),
    (7,        timestamptz '2026-01-03 07:00:00+00'),
    (8,        timestamptz '2026-01-03 07:00:00+00'),
    (9,        timestamptz '2026-01-03 07:00:00+00'),
    (10,       timestamptz '2026-01-04 06:00:00+00'),
    (11,       timestamptz '2026-01-04 06:00:00+00')
  ) AS pager_like(image_id, liked_at);

CREATE TEMP TABLE paged (liked_at timestamptz, image_id bigint);
CREATE TEMP TABLE page (liked_at timestamptz, image_id bigint);

DO $$
DECLARE
  page_size constant integer := 3;
  cursor_time timestamptz := 'infinity';
  cursor_image bigint := 9223372036854775807;
  got integer;
BEGIN
  LOOP
    TRUNCATE page;
    INSERT INTO page
      SELECT liked_at, image_id
        FROM image_like
       WHERE user_id = pg_temp.uid('pager@example.com')
         AND (liked_at, image_id) < (cursor_time, cursor_image)
       ORDER BY liked_at DESC, image_id DESC
       LIMIT page_size;
    SELECT count(*) INTO got FROM page;
    EXIT WHEN got = 0;
    INSERT INTO paged SELECT liked_at, image_id FROM page;
    SELECT liked_at, image_id INTO cursor_time, cursor_image
      FROM page ORDER BY liked_at ASC, image_id ASC LIMIT 1;
  END LOOP;

  IF (SELECT count(*) FROM paged) <> 11 THEN
    RAISE EXCEPTION 'the pages returned % Likes, expected 11', (SELECT count(*) FROM paged);
  END IF;
  IF (SELECT count(DISTINCT image_id) FROM paged) <> 11 THEN
    RAISE EXCEPTION 'the pages returned a Like twice';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (SELECT liked_at, image_id,
                   row_number() OVER (ORDER BY liked_at DESC, image_id DESC) AS n
              FROM paged) AS paged_row
      FULL JOIN (SELECT liked_at, image_id,
                        row_number() OVER (ORDER BY liked_at DESC, image_id DESC) AS n
                   FROM image_like
                  WHERE user_id = pg_temp.uid('pager@example.com')) AS liked_row
        USING (n)
     WHERE paged_row.image_id IS DISTINCT FROM liked_row.image_id
  ) THEN
    RAISE EXCEPTION 'the pages are not the User''s Likes newest first, ties by Image id: %',
      (SELECT string_agg(image_id::text, ',' ORDER BY n) FROM (
         SELECT image_id, row_number() OVER (ORDER BY n) AS n FROM (
           SELECT image_id, liked_at,
                  row_number() OVER (ORDER BY liked_at DESC, image_id DESC) AS n
             FROM paged) AS ordered) AS listed);
  END IF;
END
$$;

-- The keyset query is served by image_like_user_id_liked_at_idx on a table
-- seeded for many Users, never by a sequential scan of image_like. Each bulk
-- User's Likes come in pairs sharing a liked_at, so the time alone does not
-- order them: image_id DESC has to break the tie.
INSERT INTO site_user (email, display_name, password_hash)
SELECT 'bulk-' || g || '@example.com', 'Bulk ' || g, pg_temp.phc('bulk-' || g)
  FROM generate_series(1, 150) AS g;

INSERT INTO image_like (user_id, image_id, liked_at)
SELECT u.id, i,
       timestamptz '2026-01-01 00:00:00+00' + make_interval(mins => i / 2)
  FROM site_user AS u, generate_series(1, 400) AS i
 WHERE u.email LIKE 'bulk-%';

ANALYZE image_like;

DO $$
DECLARE
  bulk_user bigint;
  bulk_plan jsonb;
BEGIN
  SELECT id INTO bulk_user FROM site_user WHERE email = 'bulk-77@example.com';

  bulk_plan := pg_temp.plan(format(
    'SELECT image_id, liked_at FROM image_like WHERE user_id = %s AND (liked_at, image_id) < (%L::timestamptz, %s) ORDER BY liked_at DESC, image_id DESC LIMIT 20',
    bulk_user, '2026-01-01 03:20:00+00', 9223372036854775807));

  IF jsonb_path_exists(bulk_plan, '$.** ? (@."Node Type" == "Seq Scan")') THEN
    RAISE EXCEPTION 'the keyset query sequential-scans a table of % rows: %',
      (SELECT count(*) FROM image_like), bulk_plan::text;
  END IF;
  -- Sort and Incremental Sort both mean the index order is not the answer's.
  IF jsonb_path_exists(bulk_plan, '$.** ? (@."Node Type" like_regex "Sort$")') THEN
    RAISE EXCEPTION 'the keyset query sorts instead of reading the index order: %',
      bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Name" == "image_like_user_id_liked_at_idx")') THEN
    RAISE EXCEPTION 'the keyset query does not use image_like_user_id_liked_at_idx: %',
      bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Cond" like_regex "liked_at" && @."Index Cond" like_regex "image_id")') THEN
    RAISE EXCEPTION 'the keyset query''s index condition does not name liked_at and image_id together: %',
      bulk_plan::text;
  END IF;
END
$$;

-- Deleting a User deletes their Likes, and leaves another User's alone.
DO $$
DECLARE
  grace_likes integer;
  ada_likes integer;
BEGIN
  DELETE FROM site_user WHERE id = pg_temp.uid('grace@example.com');

  SELECT count(*) INTO grace_likes FROM image_like
   WHERE user_id = pg_temp.uid('grace@example.com');
  SELECT count(*) INTO ada_likes FROM image_like
   WHERE user_id = pg_temp.uid('ada@example.com');
  IF grace_likes <> 0 THEN
    RAISE EXCEPTION 'deleting the User left % Likes', grace_likes;
  END IF;
  IF ada_likes <> 1 THEN
    RAISE EXCEPTION 'deleting a User left % Likes of another User, expected 1', ada_likes;
  END IF;
END
$$;

ROLLBACK;
