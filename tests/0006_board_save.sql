-- Tests for migration 0006: Boards, Saves and marks.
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
  ('gone@example.com', 'Gone', pg_temp.phc('gone')),
  ('lister@example.com', 'Lister', pg_temp.phc('lister')),
  ('saver@example.com', 'Saver', pg_temp.phc('saver')),
  ('marker@example.com', 'Marker', pg_temp.phc('marker'));

CREATE TEMP TABLE users (email text PRIMARY KEY, id bigint NOT NULL);
INSERT INTO users SELECT email, id FROM site_user;
CREATE FUNCTION pg_temp.uid(email text) RETURNS bigint
  LANGUAGE sql STABLE
AS $$ SELECT id FROM users WHERE email = $1 $$;

-- A User creates a Board with a name of their own; the name is stored as typed.
INSERT INTO board (user_id, name, created_at)
VALUES (pg_temp.uid('ada@example.com'), 'Linen', timestamptz '2026-02-01 08:00:00+00');

DO $$
BEGIN
  IF (SELECT count(*) FROM board WHERE user_id = pg_temp.uid('ada@example.com')) <> 1 THEN
    RAISE EXCEPTION 'the Board was not stored';
  END IF;
  IF (SELECT name FROM board WHERE user_id = pg_temp.uid('ada@example.com')) <> 'Linen' THEN
    RAISE EXCEPTION 'the Board name was not stored as typed';
  END IF;
END
$$;

-- A name colliding without regard to case, for the same User, raises
-- unique_violation on board_user_name_key. Full case folding means "Straße" and
-- "STRASSE" collide too, and a name in other capitals is the same key.
INSERT INTO board (user_id, name) VALUES (pg_temp.uid('ada@example.com'), 'Straße');

DO $$
BEGIN
  PERFORM pg_temp.refused(
    format('INSERT INTO board (user_id, name) VALUES (%s, %L)',
           pg_temp.uid('ada@example.com'), 'LINEN'),
    '23505', 'board_user_name_key');
  PERFORM pg_temp.refused(
    format('INSERT INTO board (user_id, name) VALUES (%s, %L)',
           pg_temp.uid('ada@example.com'), 'STRASSE'),
    '23505', 'board_user_name_key');
  PERFORM pg_temp.refused(
    format('INSERT INTO board (user_id, name) VALUES (%s, %L)',
           pg_temp.uid('ada@example.com'), 'linen'),
    '23505', 'board_user_name_key');
END
$$;

-- Another User may use the name.
INSERT INTO board (user_id, name) VALUES (pg_temp.uid('grace@example.com'), 'Linen');

-- Renaming a Board to the same name in other capitals is accepted, keeps its
-- id, and keeps its Saves.
INSERT INTO save (board_id, image_id, saved_at)
SELECT id, 10, timestamptz '2026-02-02 09:00:00+00'
  FROM board WHERE user_id = pg_temp.uid('ada@example.com') AND name = 'Linen';

DO $$
DECLARE
  linen_board bigint;
BEGIN
  SELECT id INTO linen_board
    FROM board WHERE user_id = pg_temp.uid('ada@example.com') AND name = 'Linen';

  UPDATE board SET name = 'LINEN' WHERE id = linen_board;

  IF (SELECT name FROM board WHERE id = linen_board) <> 'LINEN' THEN
    RAISE EXCEPTION 'the rename did not take';
  END IF;
  IF (SELECT count(*) FROM save s WHERE s.board_id = linen_board) <> 1 THEN
    RAISE EXCEPTION 'the rename lost the Board''s Saves';
  END IF;
  IF (SELECT count(*) FROM board WHERE id = linen_board) <> 1 THEN
    RAISE EXCEPTION 'the rename changed the Board''s id';
  END IF;
END
$$;

-- A rename onto a name another Board of the User already folds to is refused.
INSERT INTO board (user_id, name) VALUES (pg_temp.uid('ada@example.com'), 'Denim');

SELECT pg_temp.refused(
  format('UPDATE board SET name = %L WHERE user_id = %s AND name = %L',
         'linen', pg_temp.uid('ada@example.com'), 'Denim'),
  '23505', 'board_user_name_key');

-- A Board never changes User: the trigger refuses it, alone or with a rename,
-- with check_violation on board_never_changes_user, and the row is unchanged.
DO $$
DECLARE
  linen_board bigint;
BEGIN
  SELECT id INTO linen_board
    FROM board WHERE user_id = pg_temp.uid('ada@example.com') AND name = 'LINEN';

  PERFORM pg_temp.refused(
    format('UPDATE board SET user_id = %s WHERE id = %s',
           pg_temp.uid('grace@example.com'), linen_board),
    '23514', 'board_never_changes_user');
  PERFORM pg_temp.refused(
    format('UPDATE board SET name = %L, user_id = %s WHERE id = %s',
           'Chambray', pg_temp.uid('grace@example.com'), linen_board),
    '23514', 'board_never_changes_user');

  IF (SELECT user_id FROM board WHERE id = linen_board) IS DISTINCT FROM pg_temp.uid('ada@example.com') THEN
    RAISE EXCEPTION 'a refused update changed the Board''s User';
  END IF;
  IF (SELECT name FROM board WHERE id = linen_board) <> 'LINEN' THEN
    RAISE EXCEPTION 'a refused update changed the Board''s name';
  END IF;
END
$$;

-- A Board belongs to a User: an id that is no User is refused.
SELECT pg_temp.refused(
  format('INSERT INTO board (user_id, name) VALUES (%s, %L)',
         pg_temp.uid('ada@example.com') + 100000, 'Orphan'),
  '23503', 'board_user_id_fkey');

-- Saving an Image twice to one Board raises unique_violation on the primary
-- key, even at another time; the same Image on two Boards is accepted, whether
-- the Boards belong to one User or two.
INSERT INTO save (board_id, image_id, saved_at)
SELECT id, 11, timestamptz '2026-02-03 10:00:00+00'
  FROM board WHERE user_id = pg_temp.uid('ada@example.com') AND name = 'LINEN';

SELECT pg_temp.refused(
  format('INSERT INTO save (board_id, image_id, saved_at) SELECT id, 11, now() FROM board WHERE user_id = %s AND name = %L',
         pg_temp.uid('ada@example.com'), 'LINEN'),
  '23505', 'save_pkey');

INSERT INTO save (board_id, image_id)
SELECT id, 11 FROM board WHERE user_id = pg_temp.uid('ada@example.com') AND name = 'Denim';

INSERT INTO save (board_id, image_id)
SELECT id, 11 FROM board WHERE user_id = pg_temp.uid('grace@example.com') AND name = 'Linen';

DO $$
BEGIN
  IF (SELECT count(*) FROM save s JOIN board b ON b.id = s.board_id
       WHERE b.user_id = pg_temp.uid('ada@example.com') AND s.image_id = 11) <> 2 THEN
    RAISE EXCEPTION 'the same Image is not Saved to two Boards of one User';
  END IF;
  IF (SELECT count(*) FROM save s JOIN board b ON b.id = s.board_id
       WHERE b.user_id = pg_temp.uid('grace@example.com') AND s.image_id = 11) <> 1 THEN
    RAISE EXCEPTION 'the same Image is not Saved to another User''s Board';
  END IF;
END
$$;

-- The image_id domain refuses a Save of an Image id of zero or less.
SELECT pg_temp.refused(
  format('INSERT INTO save (board_id, image_id) SELECT id, 0 FROM board WHERE user_id = %s AND name = %L',
         pg_temp.uid('ada@example.com'), 'Denim'),
  '23514', 'image_id_positive');

-- Deleting a Board deletes its Saves, and leaves another Board's alone.
DO $$
DECLARE
  doomed bigint;
  kept bigint;
  deleted bigint;
BEGIN
  INSERT INTO board (user_id, name) VALUES (pg_temp.uid('ada@example.com'), 'Doomed')
    RETURNING id INTO doomed;
  INSERT INTO save (board_id, image_id) VALUES (doomed, 20), (doomed, 21);

  SELECT id INTO kept FROM board
   WHERE user_id = pg_temp.uid('ada@example.com') AND name = 'Denim';

  DELETE FROM board WHERE id = doomed;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  IF deleted <> 1 THEN
    RAISE EXCEPTION 'deleting a Board deleted % rows, expected 1', deleted;
  END IF;
  IF (SELECT count(*) FROM save WHERE board_id = doomed) <> 0 THEN
    RAISE EXCEPTION 'deleting a Board left its Saves';
  END IF;
  IF (SELECT count(*) FROM save WHERE board_id = kept) <> 1 THEN
    RAISE EXCEPTION 'deleting a Board removed another Board''s Saves';
  END IF;
END
$$;

-- Deleting a User deletes their Boards and their Saves, and leaves another
-- User's alone.
DO $$
DECLARE
  ada_saves bigint;
  ada_boards bigint;
BEGIN
  INSERT INTO board (user_id, name) VALUES (pg_temp.uid('gone@example.com'), 'Gone Board');
  INSERT INTO save (board_id, image_id)
  SELECT id, 30 FROM board WHERE user_id = pg_temp.uid('gone@example.com');

  SELECT count(*) INTO ada_saves FROM save s JOIN board b ON b.id = s.board_id
   WHERE b.user_id = pg_temp.uid('ada@example.com');
  SELECT count(*) INTO ada_boards FROM board WHERE user_id = pg_temp.uid('ada@example.com');

  DELETE FROM site_user WHERE id = pg_temp.uid('gone@example.com');

  IF (SELECT count(*) FROM board WHERE user_id = pg_temp.uid('gone@example.com')) <> 0 THEN
    RAISE EXCEPTION 'deleting the User left their Boards';
  END IF;
  IF (SELECT count(*) FROM save s JOIN board b ON b.id = s.board_id
       WHERE b.user_id = pg_temp.uid('gone@example.com')) <> 0 THEN
    RAISE EXCEPTION 'deleting the User left their Saves';
  END IF;
  IF (SELECT count(*) FROM board WHERE user_id = pg_temp.uid('ada@example.com')) <> ada_boards THEN
    RAISE EXCEPTION 'deleting a User removed another User''s Boards';
  END IF;
  IF (SELECT count(*) FROM save s JOIN board b ON b.id = s.board_id
       WHERE b.user_id = pg_temp.uid('ada@example.com')) <> ada_saves THEN
    RAISE EXCEPTION 'deleting a User removed another User''s Saves';
  END IF;
END
$$;

-- The three queries of the migration header, PREPAREd as the backend runs them.
PREPARE board_list(bigint, timestamptz, bigint, integer) AS
SELECT b.id, b.name, b.created_at,
       coalesce(s.newest_saved_at, b.created_at) AS board_key,
       s.saves AS save_count,
       s.cover_image_id
  FROM board AS b
  LEFT JOIN LATERAL (
    SELECT count(*) AS saves,
           max(saved_at) AS newest_saved_at,
           (array_agg(image_id ORDER BY saved_at DESC, image_id DESC))[1]
             AS cover_image_id
      FROM save
     WHERE save.board_id = b.id
  ) AS s ON true
 WHERE b.user_id = $1
   AND (coalesce(s.newest_saved_at, b.created_at), b.id) < ($2, $3)
 ORDER BY board_key DESC, b.id DESC
 LIMIT $4;

PREPARE board_saves(bigint, timestamptz, bigint, integer) AS
SELECT image_id, saved_at
  FROM save
 WHERE board_id = $1
   AND (saved_at, image_id) < ($2, $3)
 ORDER BY saved_at DESC, image_id DESC
 LIMIT $4;

PREPARE image_marks(bigint, bigint[]) AS
SELECT ids.image_id,
       coalesce(ids.image_id = ANY(liked.liked_ids), false) AS liked,
       coalesce(held.board_ids, ARRAY[]::bigint[]) AS board_ids
  FROM unnest($2::bigint[]) AS ids(image_id)
  LEFT JOIN (
    SELECT array_agg(image_id) AS liked_ids
      FROM image_like
     WHERE user_id = $1 AND image_id = ANY($2::bigint[])
  ) AS liked ON true
  LEFT JOIN (
    SELECT s.image_id, array_agg(s.board_id ORDER BY s.board_id) AS board_ids
      FROM board AS b
      JOIN LATERAL (
        SELECT board_id, image_id
          FROM save
         WHERE save.board_id = b.id
           AND save.image_id = ANY($2::bigint[])
         OFFSET 0
      ) AS s ON true
     WHERE b.user_id = $1
     GROUP BY s.image_id
  ) AS held ON held.image_id = ids.image_id
 ORDER BY ids.image_id;

-- A User's Boards list shows each Board's count and cover and the derived
-- order, with empty Boards placed by their creation, paged without loss or
-- repeats. The lister has 11 Boards: some empty, some saved to, with ties in
-- the derived key and in save times.
DO $$
DECLARE
  lister bigint := pg_temp.uid('lister@example.com');
  b_new bigint;
  b_old_saves bigint;
  b_empty_tie bigint;
  b_middle bigint;
  b_empty_old bigint;
  b_tie_low bigint;
  b_many bigint;
  b_8 bigint;
  b_9 bigint;
  b_10 bigint;
  b_11 bigint;
BEGIN
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Empty New',   timestamptz '2026-05-01 00:00:00+00') RETURNING id INTO b_new;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Old Saves',   timestamptz '2025-01-01 00:00:00+00') RETURNING id INTO b_old_saves;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Empty Tie',   timestamptz '2026-03-01 12:00:00+00') RETURNING id INTO b_empty_tie;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Middle',      timestamptz '2026-01-01 00:00:00+00') RETURNING id INTO b_middle;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Empty Old',   timestamptz '2025-06-01 00:00:00+00') RETURNING id INTO b_empty_old;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Tie Low',     timestamptz '2025-06-01 00:00:00+00') RETURNING id INTO b_tie_low;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Many',        timestamptz '2024-01-01 00:00:00+00') RETURNING id INTO b_many;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Empty 8',     timestamptz '2024-06-01 00:00:00+00') RETURNING id INTO b_8;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Empty 9',     timestamptz '2024-05-01 00:00:00+00') RETURNING id INTO b_9;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Empty 10',    timestamptz '2024-04-01 00:00:00+00') RETURNING id INTO b_10;
  INSERT INTO board (user_id, name, created_at) VALUES
    (lister, 'Empty 11',    timestamptz '2024-03-01 00:00:00+00') RETURNING id INTO b_11;

  -- Two Saves at one time: the Image id breaks the tie, so 43 is the cover.
  INSERT INTO save (board_id, image_id, saved_at) VALUES
    (b_old_saves, 42, timestamptz '2026-03-01 12:00:00+00'),
    (b_old_saves, 43, timestamptz '2026-03-01 12:00:00+00');
  INSERT INTO save (board_id, image_id, saved_at) VALUES
    (b_middle, 50, timestamptz '2026-02-01 00:00:00+00');
  INSERT INTO save (board_id, image_id, saved_at) VALUES
    (b_many, 60, timestamptz '2024-01-02 00:00:00+00'),
    (b_many, 61, timestamptz '2024-02-01 00:00:00+00'),
    (b_many, 62, timestamptz '2024-03-01 00:00:00+00');
END
$$;

-- The Boards list pages by keyset on (key, id) without loss or repeats, in the
-- derived order. The paged loop runs the same query as board_list, binded by
-- position because plpgsql cannot EXECUTE a prepared statement by name.
CREATE TEMP TABLE listed (
  id bigint,
  board_key timestamptz,
  save_count bigint,
  cover_image_id bigint
);

DO $$
DECLARE
  page_size constant integer := 3;
  cursor_key timestamptz := 'infinity';
  cursor_id bigint := 9223372036854775807;
  got integer;
  rec record;
BEGIN
  LOOP
    got := 0;
    FOR rec IN EXECUTE $q$
      SELECT b.id, b.name, b.created_at,
             coalesce(s.newest_saved_at, b.created_at) AS board_key,
             s.saves AS save_count,
             s.cover_image_id
        FROM board AS b
        LEFT JOIN LATERAL (
          SELECT count(*) AS saves,
                 max(saved_at) AS newest_saved_at,
                 (array_agg(image_id ORDER BY saved_at DESC, image_id DESC))[1]
                   AS cover_image_id
            FROM save
           WHERE save.board_id = b.id
        ) AS s ON true
       WHERE b.user_id = $1
         AND (coalesce(s.newest_saved_at, b.created_at), b.id) < ($2, $3)
       ORDER BY board_key DESC, b.id DESC
       LIMIT $4
    $q$ USING pg_temp.uid('lister@example.com'), cursor_key, cursor_id, page_size LOOP
      got := got + 1;
      INSERT INTO listed (id, board_key, save_count, cover_image_id)
      VALUES (rec.id, rec.board_key, rec.save_count, rec.cover_image_id);
      cursor_key := rec.board_key;
      cursor_id := rec.id;
    END LOOP;
    EXIT WHEN got = 0;
  END LOOP;

  IF (SELECT count(*) FROM listed) <> 11 THEN
    RAISE EXCEPTION 'the pages returned % Boards, expected 11', (SELECT count(*) FROM listed);
  END IF;
  IF (SELECT count(DISTINCT id) FROM listed) <> 11 THEN
    RAISE EXCEPTION 'the pages returned a Board twice';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (
        SELECT expected_row.*,
               row_number() OVER (ORDER BY board_key DESC, id DESC) AS n
          FROM (
            SELECT b.id,
                   coalesce((SELECT max(s.saved_at) FROM save s WHERE s.board_id = b.id),
                            b.created_at) AS board_key,
                   (SELECT count(*) FROM save s WHERE s.board_id = b.id) AS save_count,
                   (SELECT s.image_id FROM save s WHERE s.board_id = b.id
                     ORDER BY s.saved_at DESC, s.image_id DESC LIMIT 1) AS cover_image_id
              FROM board b
             WHERE b.user_id = pg_temp.uid('lister@example.com')
          ) AS expected_row
      ) AS expected
      FULL JOIN (
        SELECT id, board_key, save_count, cover_image_id,
               row_number() OVER (ORDER BY board_key DESC, id DESC) AS n
          FROM listed
      ) AS paged USING (n)
     WHERE expected.id IS DISTINCT FROM paged.id
        OR expected.board_key IS DISTINCT FROM paged.board_key
        OR expected.save_count IS DISTINCT FROM paged.save_count
        OR expected.cover_image_id IS DISTINCT FROM paged.cover_image_id
  ) THEN
    RAISE EXCEPTION 'the pages are not the User''s Boards in derived order: %',
      (SELECT string_agg(id::text || ':' || board_key::text || ':' || save_count::text,
                         ',' ORDER BY board_key DESC, id DESC) FROM listed);
  END IF;
END
$$;

-- A Board's count and cover are what its Saves say, and an empty Board has
-- none, no cover, and its creation time as its key. The pages above are the
-- Boards list's rows, which the comparison before already checked against an
-- independent count, cover and order.
DO $$
DECLARE
  lister bigint := pg_temp.uid('lister@example.com');
  row_count bigint;
  cover bigint;
  key timestamptz;
BEGIN
  SELECT l.save_count, l.cover_image_id
    INTO row_count, cover
    FROM listed AS l JOIN board AS b ON b.id = l.id
   WHERE b.name = 'Old Saves';
  IF row_count <> 2 THEN
    RAISE EXCEPTION 'Old Saves has count %, expected 2', row_count;
  END IF;
  IF cover IS DISTINCT FROM 43 THEN
    RAISE EXCEPTION 'Old Saves has cover %, expected 43 (the tie is broken by Image id)', cover;
  END IF;

  SELECT l.save_count, l.cover_image_id, l.board_key
    INTO row_count, cover, key
    FROM listed AS l JOIN board AS b ON b.id = l.id
   WHERE b.name = 'Many';
  IF row_count <> 3 THEN
    RAISE EXCEPTION 'Many has count %, expected 3', row_count;
  END IF;
  IF cover IS DISTINCT FROM 62 THEN
    RAISE EXCEPTION 'Many has cover %, expected 62', cover;
  END IF;
  IF key IS DISTINCT FROM timestamptz '2024-03-01 00:00:00+00' THEN
    RAISE EXCEPTION 'Many has order key %, expected its newest Save', key;
  END IF;

  SELECT l.save_count, l.cover_image_id, l.board_key
    INTO row_count, cover, key
    FROM listed AS l JOIN board AS b ON b.id = l.id
   WHERE b.name = 'Empty Old';
  IF row_count <> 0 OR cover IS NOT NULL THEN
    RAISE EXCEPTION 'Empty Old has count % and cover %, expected 0 and none', row_count, cover;
  END IF;
  IF key IS DISTINCT FROM timestamptz '2025-06-01 00:00:00+00' THEN
    RAISE EXCEPTION 'Empty Old has order key %, expected its creation', key;
  END IF;
END
$$;

-- A new Board leads at once, before every Board that has Saves, ready to Save
-- into, and deleting it removes it from the list.
DO $$
DECLARE
  lister bigint := pg_temp.uid('lister@example.com');
  newest bigint;
  first_id bigint;
  got boolean := false;
  rec record;
BEGIN
  INSERT INTO board (user_id, name) VALUES (lister, 'Brand New') RETURNING id INTO newest;

  FOR rec IN EXECUTE $q$
    SELECT b.id, b.name, b.created_at,
           coalesce(s.newest_saved_at, b.created_at) AS board_key,
           s.saves AS save_count,
           s.cover_image_id
      FROM board AS b
      LEFT JOIN LATERAL (
        SELECT count(*) AS saves,
               max(saved_at) AS newest_saved_at,
               (array_agg(image_id ORDER BY saved_at DESC, image_id DESC))[1]
                 AS cover_image_id
          FROM save
         WHERE save.board_id = b.id
      ) AS s ON true
     WHERE b.user_id = $1
       AND (coalesce(s.newest_saved_at, b.created_at), b.id) < ($2, $3)
     ORDER BY board_key DESC, b.id DESC
     LIMIT $4
  $q$ USING lister, 'infinity'::timestamptz, 9223372036854775807, 1 LOOP
    first_id := rec.id;
    got := true;
  END LOOP;

  IF NOT got OR first_id IS DISTINCT FROM newest THEN
    RAISE EXCEPTION 'a new empty Board is not first: got %, expected %', first_id, newest;
  END IF;

  DELETE FROM board WHERE id = newest;
END
$$;

-- A Board's Saves page newest first, ties by Image id, without loss or repeats.
DO $$
DECLARE
  saver bigint := pg_temp.uid('saver@example.com');
  saver_board bigint;
BEGIN
  INSERT INTO board (user_id, name) VALUES (saver, 'Saver Board') RETURNING id INTO saver_board;
  INSERT INTO save (board_id, image_id, saved_at)
  SELECT saver_board, image_id, saved_at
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
    ) AS saver_save(image_id, saved_at);
END
$$;

CREATE TEMP TABLE saves_paged (image_id bigint, saved_at timestamptz);

DO $$
DECLARE
  page_size constant integer := 3;
  saver_board bigint;
  cursor_time timestamptz := 'infinity';
  cursor_image bigint := 9223372036854775807;
  got integer;
  rec record;
BEGIN
  SELECT b.id INTO saver_board
    FROM board b WHERE b.user_id = pg_temp.uid('saver@example.com') AND b.name = 'Saver Board';

  LOOP
    got := 0;
    FOR rec IN EXECUTE $q$
      SELECT image_id, saved_at
        FROM save
       WHERE board_id = $1
         AND (saved_at, image_id) < ($2, $3)
       ORDER BY saved_at DESC, image_id DESC
       LIMIT $4
    $q$ USING saver_board, cursor_time, cursor_image, page_size LOOP
      got := got + 1;
      INSERT INTO saves_paged VALUES (rec.image_id, rec.saved_at);
      cursor_time := rec.saved_at;
      cursor_image := rec.image_id;
    END LOOP;
    EXIT WHEN got = 0;
  END LOOP;

  IF (SELECT count(*) FROM saves_paged) <> 11 THEN
    RAISE EXCEPTION 'the pages returned % Saves, expected 11', (SELECT count(*) FROM saves_paged);
  END IF;
  IF (SELECT count(DISTINCT image_id) FROM saves_paged) <> 11 THEN
    RAISE EXCEPTION 'the pages returned a Save twice';
  END IF;
  IF EXISTS (
    SELECT 1
      FROM (
        SELECT image_id, saved_at,
               row_number() OVER (ORDER BY saved_at DESC, image_id DESC) AS n
          FROM saves_paged
      ) AS paged
      FULL JOIN (
        SELECT image_id, saved_at,
               row_number() OVER (ORDER BY saved_at DESC, image_id DESC) AS n
          FROM save WHERE board_id = saver_board
      ) AS expected USING (n)
     WHERE paged.image_id IS DISTINCT FROM expected.image_id
        OR paged.saved_at IS DISTINCT FROM expected.saved_at
  ) THEN
    RAISE EXCEPTION 'the pages are not the Board''s Saves newest first, ties by Image id';
  END IF;
END
$$;

-- Marks for 100 Image ids return, per Image, whether the User Likes it and
-- which of their Boards hold it, in one query; another User's Boards are not
-- shown.
DO $$
DECLARE
  marker bigint := pg_temp.uid('marker@example.com');
  board_a bigint;
  board_b bigint;
BEGIN
  INSERT INTO board (user_id, name) VALUES (marker, 'Marker A') RETURNING id INTO board_a;
  INSERT INTO board (user_id, name) VALUES (marker, 'Marker B') RETURNING id INTO board_b;

  INSERT INTO save (board_id, image_id) VALUES
    (board_a, 1), (board_b, 1), (board_a, 2), (board_b, 3), (board_a, 5);

  INSERT INTO image_like (user_id, image_id) VALUES (marker, 5), (marker, 42), (marker, 100);

  -- Another User's Board holds Image 1 too; the marks must not show it.
  INSERT INTO save (board_id, image_id)
  SELECT id, 1 FROM board WHERE user_id = pg_temp.uid('grace@example.com') AND name = 'Linen';
END
$$;

CREATE TEMP TABLE marks (image_id bigint, liked boolean, board_ids bigint[]);

DO $$
DECLARE
  marker bigint := pg_temp.uid('marker@example.com');
  ids bigint[] := ARRAY(SELECT g::bigint FROM generate_series(1, 100) AS g);
  rec record;
BEGIN
  FOR rec IN EXECUTE $q$
    SELECT ids.image_id,
           coalesce(ids.image_id = ANY(liked.liked_ids), false) AS liked,
           coalesce(held.board_ids, ARRAY[]::bigint[]) AS board_ids
      FROM unnest($2::bigint[]) AS ids(image_id)
      LEFT JOIN (
        SELECT array_agg(image_id) AS liked_ids
          FROM image_like
         WHERE user_id = $1 AND image_id = ANY($2::bigint[])
      ) AS liked ON true
      LEFT JOIN (
        SELECT s.image_id, array_agg(s.board_id ORDER BY s.board_id) AS board_ids
          FROM board AS b
          JOIN LATERAL (
            SELECT board_id, image_id
              FROM save
             WHERE save.board_id = b.id
               AND save.image_id = ANY($2::bigint[])
             OFFSET 0
          ) AS s ON true
         WHERE b.user_id = $1
         GROUP BY s.image_id
      ) AS held ON held.image_id = ids.image_id
     ORDER BY ids.image_id
  $q$ USING marker, ids LOOP
    INSERT INTO marks VALUES (rec.image_id, rec.liked, rec.board_ids);
  END LOOP;

  IF (SELECT count(*) FROM marks) <> 100 THEN
    RAISE EXCEPTION 'marks returned % rows, expected one per Image (100)', (SELECT count(*) FROM marks);
  END IF;
  IF (SELECT count(DISTINCT image_id) FROM marks) <> 100 THEN
    RAISE EXCEPTION 'marks returned an Image twice';
  END IF;
  IF EXISTS (
    SELECT 1 FROM (SELECT image_id, row_number() OVER () AS n FROM marks) AS ordered
     WHERE ordered.image_id <> ordered.n
  ) THEN
    RAISE EXCEPTION 'marks are not one row per id in id order';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (SELECT i.image_id,
                   EXISTS (SELECT 1 FROM image_like l
                            WHERE l.user_id = pg_temp.uid('marker@example.com')
                              AND l.image_id = i.image_id) AS liked,
                   coalesce((SELECT array_agg(b.id ORDER BY b.id)
                               FROM board b JOIN save s ON s.board_id = b.id
                              WHERE b.user_id = pg_temp.uid('marker@example.com')
                                AND s.image_id = i.image_id), ARRAY[]::bigint[]) AS board_ids
              FROM generate_series(1, 100) AS i(image_id)) AS expected
      FULL JOIN marks USING (image_id)
     WHERE expected.image_id IS NULL
        OR marks.image_id IS NULL
        OR expected.liked IS DISTINCT FROM marks.liked
        OR expected.board_ids IS DISTINCT FROM marks.board_ids
  ) THEN
    RAISE EXCEPTION 'the marks do not match the User''s Likes and Boards: %',
      (SELECT string_agg(image_id || ':' || liked || ':' || board_ids::text, ',' ORDER BY image_id)
         FROM marks WHERE liked OR cardinality(board_ids) > 0);
  END IF;

  IF (SELECT board_ids FROM marks WHERE image_id = 1)
     IS DISTINCT FROM ARRAY[(SELECT id FROM board WHERE user_id = marker AND name = 'Marker A'),
                            (SELECT id FROM board WHERE user_id = marker AND name = 'Marker B')]
       -- board A was inserted first, so its id is lower and sorts first
  THEN
    RAISE EXCEPTION 'Image 1 is not held by both of the User''s Boards';
  END IF;
  IF (SELECT liked FROM marks WHERE image_id = 5) IS NOT TRUE THEN
    RAISE EXCEPTION 'Image 5 is Liked but the marks do not say so';
  END IF;
  IF (SELECT liked FROM marks WHERE image_id = 42) IS NOT TRUE
     OR (SELECT cardinality(board_ids) FROM marks WHERE image_id = 42) <> 0 THEN
    RAISE EXCEPTION 'Image 42 is Liked and on no Board, but the marks disagree';
  END IF;
  IF (SELECT liked FROM marks WHERE image_id = 6) IS NOT FALSE
     OR (SELECT cardinality(board_ids) FROM marks WHERE image_id = 6) <> 0 THEN
    RAISE EXCEPTION 'Image 6 is neither Liked nor Saved, but the marks disagree';
  END IF;
END
$$;

-- The prepared statements run as the backend runs them. psql binds the Board
-- id and the 100 ids as variables, since an EXECUTE parameter may be no
-- subquery.
EXECUTE board_list(pg_temp.uid('lister@example.com'), 'infinity', 9223372036854775807, 3);

SELECT b.id AS saver_board
  FROM board b
 WHERE b.user_id = pg_temp.uid('saver@example.com') AND b.name = 'Saver Board'
\gset
EXECUTE board_saves(:saver_board, 'infinity', 9223372036854775807, 3);

SELECT ARRAY(SELECT g::bigint FROM generate_series(1, 100) AS g) AS hundred_ids
\gset
EXECUTE image_marks(pg_temp.uid('marker@example.com'), :'hundred_ids'::bigint[]);

-- Each query is served by an index, with no sequential scan of board, save or
-- image_like, on tables seeded with many Users, Boards and Saves.
INSERT INTO site_user (email, display_name, password_hash)
SELECT 'bulk-' || g || '@example.com', 'Bulk ' || g, pg_temp.phc('bulk-' || g)
  FROM generate_series(1, 150) AS g;

INSERT INTO board (user_id, name, created_at)
SELECT u.id, 'Bulk ' || g, timestamptz '2026-01-01 00:00:00+00' + make_interval(mins => g)
  FROM site_user AS u, generate_series(1, 20) AS g
 WHERE u.email LIKE 'bulk-%';

CREATE TEMP TABLE bulk_board AS
SELECT b.id AS board_id, row_number() OVER (ORDER BY b.id) AS n
  FROM board AS b JOIN site_user AS u ON u.id = b.user_id
 WHERE u.email LIKE 'bulk-%';

-- Each Board holds 20 Images, and each Image is held by one Board only, so a
-- marks query for 100 ids is a small fraction of the table.
INSERT INTO save (board_id, image_id, saved_at)
SELECT bb.board_id, (bb.n - 1) * 20 + k,
       timestamptz '2026-01-01 00:00:00+00' + make_interval(mins => k)
  FROM bulk_board AS bb, generate_series(1, 20) AS k;

INSERT INTO image_like (user_id, image_id)
SELECT DISTINCT b.user_id, s.image_id
  FROM save AS s JOIN board AS b ON b.id = s.board_id
 WHERE b.user_id IN (SELECT id FROM site_user WHERE email LIKE 'bulk-%');

ANALYZE board;
ANALYZE save;
ANALYZE image_like;

DO $$
DECLARE
  bulk_user bigint;
  bulk_board_id bigint;
  bulk_ids bigint[];
  bulk_plan jsonb;
BEGIN
  SELECT id INTO bulk_user FROM site_user WHERE email = 'bulk-77@example.com';
  SELECT board_id INTO bulk_board_id FROM bulk_board ORDER BY n LIMIT 1;
  SELECT array_agg(image_id) INTO bulk_ids
    FROM (SELECT s.image_id
            FROM save s JOIN board b ON b.id = s.board_id
           WHERE b.user_id = bulk_user
           ORDER BY s.image_id
           LIMIT 100) AS one_hundred;

  -- The Boards list: board_user_name_key finds the User's Boards, and
  -- save_board_id_saved_at_idx gives each its count and cover.
  bulk_plan := pg_temp.plan(format(
    'SELECT b.id, b.name, b.created_at, coalesce(s.newest_saved_at, b.created_at) AS board_key, s.saves AS save_count, s.cover_image_id FROM board AS b LEFT JOIN LATERAL (SELECT count(*) AS saves, max(saved_at) AS newest_saved_at, (array_agg(image_id ORDER BY saved_at DESC, image_id DESC))[1] AS cover_image_id FROM save WHERE save.board_id = b.id) AS s ON true WHERE b.user_id = %s AND (coalesce(s.newest_saved_at, b.created_at), b.id) < (%L::timestamptz, %s) ORDER BY board_key DESC, b.id DESC LIMIT 20',
    bulk_user, 'infinity', 9223372036854775807));

  IF jsonb_path_exists(bulk_plan, '$.** ? (@."Node Type" == "Seq Scan")') THEN
    RAISE EXCEPTION 'the Boards list sequential-scans a table: %', bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Name" == "board_user_name_key")') THEN
    RAISE EXCEPTION 'the Boards list does not use board_user_name_key: %', bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Name" == "save_board_id_saved_at_idx")') THEN
    RAISE EXCEPTION 'the Boards list does not use save_board_id_saved_at_idx for count and cover: %',
      bulk_plan::text;
  END IF;

  -- A Board's Saves: save_board_id_saved_at_idx serves a page of 10 in index
  -- order, so there is no sort.
  bulk_plan := pg_temp.plan(format(
    'SELECT image_id, saved_at FROM save WHERE board_id = %s AND (saved_at, image_id) < (%L::timestamptz, %s) ORDER BY saved_at DESC, image_id DESC LIMIT 10',
    bulk_board_id, 'infinity', 9223372036854775807));

  IF jsonb_path_exists(bulk_plan, '$.** ? (@."Node Type" == "Seq Scan")') THEN
    RAISE EXCEPTION 'a Board''s Saves sequential-scan: %', bulk_plan::text;
  END IF;
  IF jsonb_path_exists(bulk_plan, '$.** ? (@."Node Type" like_regex "Sort$")') THEN
    RAISE EXCEPTION 'a Board''s Saves sort instead of reading the index order: %', bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Name" == "save_board_id_saved_at_idx")') THEN
    RAISE EXCEPTION 'a Board''s Saves do not use save_board_id_saved_at_idx: %', bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Cond" like_regex "saved_at" && @."Index Cond" like_regex "image_id")') THEN
    RAISE EXCEPTION 'the Saves keyset''s index condition does not name saved_at and image_id together: %',
      bulk_plan::text;
  END IF;

  -- Marks: image_like_pkey probes the User's Likes, board_user_name_key finds
  -- the User's Boards, and save_pkey holds the Images under image_id = ANY.
  bulk_plan := pg_temp.plan(format(
    'SELECT ids.image_id, coalesce(ids.image_id = ANY(liked.liked_ids), false) AS liked, coalesce(held.board_ids, ARRAY[]::bigint[]) AS board_ids FROM unnest(%L::bigint[]) AS ids(image_id) LEFT JOIN (SELECT array_agg(image_id) AS liked_ids FROM image_like WHERE user_id = %s AND image_id = ANY(%L::bigint[])) AS liked ON true LEFT JOIN (SELECT s.image_id, array_agg(s.board_id ORDER BY s.board_id) AS board_ids FROM board AS b JOIN LATERAL (SELECT board_id, image_id FROM save WHERE save.board_id = b.id AND save.image_id = ANY(%L::bigint[]) OFFSET 0) AS s ON true WHERE b.user_id = %s GROUP BY s.image_id) AS held ON held.image_id = ids.image_id ORDER BY ids.image_id',
    bulk_ids::text, bulk_user, bulk_ids::text, bulk_ids::text, bulk_user));

  IF jsonb_path_exists(bulk_plan, '$.** ? (@."Node Type" == "Seq Scan")') THEN
    RAISE EXCEPTION 'the marks query sequential-scans a table: %', bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Name" == "image_like_pkey")') THEN
    RAISE EXCEPTION 'the marks query does not use image_like_pkey for Likes: %', bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Name" == "board_user_name_key")') THEN
    RAISE EXCEPTION 'the marks query does not use board_user_name_key for the User''s Boards: %',
      bulk_plan::text;
  END IF;
  IF NOT jsonb_path_exists(bulk_plan,
         '$.** ? (@."Index Name" == "save_pkey" && @."Index Cond" like_regex "image_id")') THEN
    RAISE EXCEPTION 'the marks query does not use save_pkey under image_id = ANY: %', bulk_plan::text;
  END IF;
END
$$;

ROLLBACK;
