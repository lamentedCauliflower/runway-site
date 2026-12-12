-- Migration 0006: Boards, a User's named and private sets of Images, and
-- Saves, one Image on one Board.
--
-- A User creates Boards with names of their own, renames and deletes them, and
-- Saves an Image to any number of their Boards, once per Board. A Board is
-- private (ADR 0004): only its User sees it, and nothing counts what it holds
-- for anyone else. A Save stays when runway Hides the Image, so image_id is the
-- shared image_id domain of migration 0001 and not a foreign key: nothing in
-- this database checks that the Image exists or is visible, and hiding it
-- changes no row here.
--
-- A Board's name is unique per User without regard to case: unique index
-- board_user_name_key on (user_id, normalize(casefold(name COLLATE
-- pg_unicode_fast), NFC)). "Linen" and "LINEN" fold alike, and so do "Straße"
-- and "STRASSE": casefold under pg_unicode_fast is Unicode full folding, and
-- normalize puts the result in NFC so that two spellings of one name that fold
-- to differently composed text still collide. The index is on an expression,
-- so it is an index rather than a table constraint, but it is still the
-- candidate key {user_id, folded name}. A Board never changes User: the
-- trigger board_never_changes_user refuses an UPDATE that would, and renaming
-- updates name alone, keeping id and Saves. (The index needs a REINDEX after a
-- Postgres major upgrade, as research §2 on #2 records; pg_upgrade already
-- does that for indexes on builtin collations.)
--
-- Count, cover and order are derived from Save, never stored:
--   * a Board's count is its number of Saves;
--   * its cover is its newest Save, ordered saved_at DESC, image_id DESC (the
--     Image id breaks a tie in time, as it does for a Like);
--   * its order key is coalesce(newest saved_at, created_at), newest first,
--     ties by id, paged by keyset on (key, id). An empty Board is placed by
--     when it was created, so a new Board leads at once, ready to Save into.
-- The Boards list query below returns the count, the cover and that order for
-- one User in one statement. Research §4 on #2 measured it as an index scan on
-- board for the User, then per Board an index scan of save; the cost grows
-- with that User's Boards and Saves, not with the tables. board_user_name_key
-- finds the User's Boards, and save_board_id_saved_at_idx holds every column
-- the count, the newest time and the cover Image need.
--
-- A Board's Saves are listed newest first, page by page. The keyset is
-- (saved_at, image_id) < ($2, $3), and save_board_id_saved_at_idx serves it for
-- one Board as a single index range scan:
--
--   SELECT image_id, saved_at
--     FROM save
--    WHERE board_id = $1
--      AND (saved_at, image_id) < ($2, $3)
--    ORDER BY saved_at DESC, image_id DESC
--    LIMIT $4;
--
-- The first page passes ('infinity', 9223372036854775807) as the cursor, which
-- every Save is below except one stamped 'infinity' of Image
-- 9223372036854775807: it equals the cursor and no page returns it. The site
-- writes saved_at from now() and runway's Image ids are far below the maximum,
-- so no such Save exists; the paging test pages finite times only.
--
-- The Boards list is paged the same way, on its derived key. The first page
-- passes ('infinity', 9223372036854775807), below every key and id:
--
--   SELECT b.id, b.name, b.created_at,
--          coalesce(s.newest_saved_at, b.created_at) AS board_key,
--          s.saves AS save_count,
--          s.cover_image_id
--     FROM board AS b
--     LEFT JOIN LATERAL (
--       SELECT count(*) AS saves,
--              max(saved_at) AS newest_saved_at,
--              (array_agg(image_id ORDER BY saved_at DESC, image_id DESC))[1]
--                AS cover_image_id
--         FROM save
--        WHERE save.board_id = b.id
--     ) AS s ON true
--    WHERE b.user_id = $1
--      AND (coalesce(s.newest_saved_at, b.created_at), b.id) < ($2, $3)
--    ORDER BY board_key DESC, b.id DESC
--    LIMIT $4;
--
-- Marks: given a User and up to 100 Image ids, one statement returns, per
-- Image, whether image_like holds it and the User's Boards holding it, so a
-- page of the Feed shows the User's marks without a query per Image. The
-- backend caps the ids at 100. The Like's primary key serves its probe, and
-- board_user_name_key (leading user_id) finds the User's Boards; each of those
-- probes save's primary key with image_id = ANY($2) (research §5 on #2). The
-- lateral's OFFSET 0 keeps its body from being flattened into a join of board
-- and save, which Postgres would prefer to run as a scan of save: it makes the
-- query probe save once per Board instead, where the primary key serves
-- (board_id, image_id) exactly. OFFSET 0 skips no row; it only pins the plan.
--
--   SELECT ids.image_id,
--          coalesce(ids.image_id = ANY(liked.liked_ids), false) AS liked,
--          coalesce(held.board_ids, ARRAY[]::bigint[]) AS board_ids
--     FROM unnest($2::bigint[]) AS ids(image_id)
--     LEFT JOIN (
--       SELECT array_agg(image_id) AS liked_ids
--         FROM image_like
--        WHERE user_id = $1 AND image_id = ANY($2::bigint[])
--     ) AS liked ON true
--     LEFT JOIN (
--       SELECT s.image_id,
--              array_agg(s.board_id ORDER BY s.board_id) AS board_ids
--         FROM board AS b
--         JOIN LATERAL (
--           SELECT board_id, image_id
--             FROM save
--            WHERE save.board_id = b.id
--              AND save.image_id = ANY($2::bigint[])
--            OFFSET 0
--         ) AS s ON true
--        WHERE b.user_id = $1
--        GROUP BY s.image_id
--     ) AS held ON held.image_id = ids.image_id
--    ORDER BY ids.image_id;
--
-- The statements that make and remove Saves and Boards are one each: an INSERT
-- into board, an UPDATE of name by id, a DELETE by id, an INSERT into save and
-- a DELETE by its key. No copy of user_id lives on save: {board_id} -> user_id
-- would be a partial dependency on part of the key {board_id, image_id}, which
-- 2NF refuses (research §5 on #2).
--
-- Table board
--   Domains
--     id          bigint, GENERATED ALWAYS AS IDENTITY: 1 or more, never
--                 supplied by the caller.
--     user_id     bigint, site_user.id: the User the Board belongs to.
--     name        board_name, the name the User gave it, 1 to 100 characters
--                 in NFC with no edge whitespace and no control characters
--                 (migration 0001). Stored as typed, so "LINEN" stays "LINEN"
--                 and only the unique index folds it.
--     created_at  timestamptz, when the Board was made.
--   Candidate keys
--     {id}                PRIMARY KEY (board_pkey).
--     {user_id, name}     UNIQUE INDEX board_user_name_key on
--                         (user_id, normalize(casefold(name COLLATE
--                         pg_unicode_fast), NFC)). Two names of one User that
--                         fold and normalise alike name one Board, so a second
--                         raises unique_violation on board_user_name_key; two
--                         Users may each have a Board of that name. Name
--                         determines its folded form, so the index's key is
--                         {user_id, folded name} and {user_id, name} is a superkey.
--   Functional dependencies
--     The attributes are A = {id, user_id, name, created_at}. Each candidate
--     key determines every attribute: id -> A and {user_id, name} -> A, whose
--     left side determines {user_id, folded name}. Every left side that
--     contains one of them is a superkey. No other left side determines another
--     attribute: user_id alone does not, since a User has any number of Boards;
--     name alone does not, since two Users may give two Boards one name (and
--     one User may rename one Board to another capitalisation of its name,
--     which is the same row); created_at alone does not, since two Boards made
--     in one transaction share the value now() returns, and two made apart may
--     be given one explicit time; {user_id, created_at} does not, since a User
--     may make two Boards in one transaction or give two Boards one time; and
--     {name, created_at} does not, since two Users may make Boards of one name
--     at one time. So the only FDs are those of the two keys, each left side a
--     superkey, and the table is in BCNF.
--   Join dependencies
--     The attributes are A. {id} is a candidate key of one attribute, so by
--     Date and Fagin (ACM TODS 17(3), 1992) the table is in 5NF. A JD
--     *[R1]...[Rk] over A is trivial when some Ri = A; take the components
--     pairwise incomparable and they still cover A, so id lies in some
--     component Ri, which therefore contains the candidate key {id} and is a
--     superkey. Every nontrivial JD that covers A has such a component and is
--     implied by {id}; the composite candidate key {user_id, folded name} adds
--     no JD that {id} does not already imply, and no nontrivial JD holds that
--     {id} does not. A component set that covers A without putting id in any
--     component is impossible; a JD whose components do not cover A is not a
--     JD over A.
--   Rules
--     board_user_id_fkey: user_id references site_user (id) ON DELETE CASCADE,
--     so deleting a User deletes their Boards, and their Saves with them.
--     board_never_changes_user: a BEFORE UPDATE trigger refuses an UPDATE whose
--     user_id differs from the row's, with SQLSTATE 23514 (check_violation) and
--     CONSTRAINT = 'board_never_changes_user'. Renaming is an UPDATE of name
--     alone and is allowed; a Board's Saves follow its id, which never changes.
--     Deleting a Board is one DELETE; save cascades.
--     board_user_name_key serves the Boards list's lookup of one User's Boards
--     (its leading column is user_id) and the marks query's lookup of the
--     User's Boards.
--
-- Table save
--   Domains
--     board_id  bigint, board.id: the Board the Image was Saved to.
--     image_id  image_id, NOT NULL: the Image that was Saved, a bigint greater
--               than 0 (image_id_positive) that never changes. Not a foreign
--               key: a Save stays when runway Hides the Image.
--     saved_at  timestamptz, when the Image was Saved. Two Saves written in one
--               transaction share the value now() returns, and two written
--               apart may be given one explicit time, so the time alone does
--               not tell Saves apart; the Image id breaks the tie.
--   Candidate keys
--     {board_id, image_id}  PRIMARY KEY (save_pkey): one Save per Board and
--                           Image. A second Save of the pair raises
--                           unique_violation on the primary key, and the same
--                           Image may be Saved to any number of Boards. The
--                           index leads with board_id, so it also serves the
--                           cascade from board and the marks query's probe
--                           board_id = b.id AND image_id = ANY($2).
--   Functional dependencies
--     The attributes are A = {board_id, image_id, saved_at}. {board_id,
--     image_id} determines A, the only FD, and it is the only candidate key,
--     so the table is in BCNF. No other left side determines an attribute:
--     saved_at alone determines nothing, since one Board may hold two Saves at
--     one time and two Boards may be Saved to at one time; board_id alone
--     determines nothing, since a Board holds any number of Saves; image_id
--     alone determines nothing, since any number of Boards may hold one Image.
--     A Save's time is part of no key: a Board holds an Image once, and its
--     time describes that Save. {board_id, saved_at} is no key either, since
--     two Images Saved to one Board in one transaction share board_id and
--     saved_at. A copy of user_id would depend on board_id alone, part of the
--     key, and break 2NF, so there is none.
--   Join dependencies
--     The attributes are A, and the only candidate key is {board_id,
--     image_id}. Take the components of a JD pairwise incomparable, and the
--     possibilities are exactly the eight below. Each fails in some instance
--     that satisfies every FD -- a witness is given -- so not one of them holds
--     as a rule. The JDs that hold in every instance are therefore the trivial
--     ones and those implied by the key: with only the FD {board_id, image_id}
--     -> saved_at, a binary JD *[R1][R2] is implied only when R1 ∩ R2 -> R1 - R2
--     or R1 ∩ R2 -> R2 - R1, and no intersection of two components here is a
--     superkey (for the disjoint ones it is empty), while the three-way JD is
--     refuted below. So the table is in 5NF.
--       b, i, t are board_id, image_id and saved_at. Each witness is a set of
--       Save rows; the JD's join then holds more rows than the witness.
--       *[{b,t}][{i}]: one row (b1,i1,t1) and one (b2,i2,t2) with all six
--         values distinct give π_{b,t} × π_i, 4 rows for the 2.
--       *[{b,i}][{t}]: the same two rows give π_{b,i} × π_t, 4 rows for the 2.
--       *[{b}][{i,t}]: the same two rows give π_b × π_{i,t}, 4 rows for the 2.
--       *[{b}][{i}][{t}]: the same two rows give π_b × π_i × π_t, 8 for the 2.
--       *[{b,i}][{b,t}]  (b |->> i): one Board holds i1 at t1 and i2 at t2,
--         rows (b1,i1,t1) and (b1,i2,t2): π_{b,i} ⋈ π_{b,t} holds the spurious
--         (b1,i1,t2) as well, 4 rows for the 2.
--       *[{b,i}][{i,t}]  (i |->> b): one Image is held by b1 at t1 and by b2
--         at t2, rows (b1,i1,t1) and (b2,i1,t2): the join holds the spurious
--         (b1,i1,t2), 4 rows for the 2.
--       *[{b,t}][{i,t}]  (t |->> b | i): rows (b1,i1,t1) and (b2,i2,t1) with
--         b1 <> b2 and i1 <> i2: the join holds the spurious (b1,i2,t1), 4
--         rows for the 2. The two rows share saved_at, so π_{b,t} and π_{i,t}
--         join on t alone and give every combination; {b,i} -> t still holds.
--       *[{b,i}][{b,t}][{i,t}]  (the three-way JD of the cycle): rows
--         (b1,i1,t1), (b1,i2,t2) and (b2,i1,t2): π_{b,i} ⋈ π_{b,t} ⋈ π_{i,t}
--         holds the spurious (b1,i1,t2) as well, 4 rows for the 3.
--     Every JD that is left has a component equal to A, and is trivial.
--   Rules
--     save_board_id_fkey: board_id references board (id) ON DELETE CASCADE, so
--     deleting a Board deletes its Saves, and deleting a User deletes their
--     Boards and their Saves in the one statement.
--     save_board_id_saved_at_idx on (board_id, saved_at DESC, image_id DESC)
--     serves the keyset query above as one index range scan, in order, with no
--     sort, and it also serves a Board's count and cover in the Boards list:
--     it holds board_id, saved_at and image_id, the only columns they read.
--     Removing a Save is one DELETE, served by the primary key:
--       DELETE FROM save WHERE board_id = $1 AND image_id = $2;
--
-- DKNF: every rule beyond the domains and the keys is an inclusion dependency
-- across tables -- the two foreign keys -- or the trigger that states a Board
-- never changes User, so both tables are in DKNF too.

CREATE TABLE board (
  id bigint GENERATED ALWAYS AS IDENTITY,
  user_id bigint NOT NULL,
  name board_name NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT board_pkey PRIMARY KEY (id),
  CONSTRAINT board_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX board_user_name_key
  ON board (user_id, normalize(casefold(name COLLATE pg_unicode_fast), NFC));

CREATE FUNCTION refuse_board_user_change() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'board % never changes its user', OLD.id
    USING ERRCODE = '23514', CONSTRAINT = 'board_never_changes_user';
  RETURN NULL;
END
$$;

CREATE TRIGGER board_never_changes_user
  BEFORE UPDATE ON board
  FOR EACH ROW
  WHEN (NEW.user_id IS DISTINCT FROM OLD.user_id)
  EXECUTE FUNCTION refuse_board_user_change();

CREATE TABLE save (
  board_id bigint NOT NULL,
  image_id image_id NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT save_pkey PRIMARY KEY (board_id, image_id),
  CONSTRAINT save_board_id_fkey FOREIGN KEY (board_id)
    REFERENCES board (id) ON DELETE CASCADE
);

CREATE INDEX save_board_id_saved_at_idx
  ON save (board_id, saved_at DESC, image_id DESC);
