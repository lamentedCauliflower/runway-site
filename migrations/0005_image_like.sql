-- Migration 0005: Likes, a User's private mark on one Image.
--
-- A User Likes an Image once and can remove the Like. A Like is private
-- (ADR 0004): nothing counts it, and no other User sees it. It stays when
-- runway Hides the Image, so image_id is the shared image_id domain of
-- migration 0001 and not a foreign key: nothing in this database checks that
-- the Image exists or is visible, and hiding it changes no row here.
--
-- The User's Likes are listed newest first, page by page. The keyset is
-- (liked_at, image_id) < ($t, $i), and image_like_user_id_liked_at_idx serves
-- it for one User as a single index range scan:
--
--   SELECT image_id, liked_at
--     FROM image_like
--    WHERE user_id = $1
--      AND (liked_at, image_id) < ($2, $3)
--    ORDER BY liked_at DESC, image_id DESC
--    LIMIT $4;
--
-- The first page passes ('infinity', 9223372036854775807) as the cursor, which
-- every Like is below except the one Like stamped 'infinity' of Image
-- 9223372036854775807: it equals the cursor and no page returns it. The site
-- writes liked_at from now() and runway's Image ids are far below the maximum,
-- so no such Like exists; the paging test pages finite times only.
-- Removing a Like is one DELETE, which the primary key serves:
--
--   DELETE FROM image_like WHERE user_id = $1 AND image_id = $2;
--
-- Domains
--   user_id   bigint, site_user.id: the User who Liked.
--   image_id  the domain of migration 0001: a bigint greater than 0
--             (image_id_positive), runway's Image id, which never changes.
--             Zero and negative ids are not Images and are refused.
--   liked_at  timestamptz, when the User Liked the Image. Two Likes written in
--             one transaction share the value now() returns, and two written
--             apart may be given the same explicit time, so the time alone
--             does not tell Likes apart; the Image id breaks the tie.
--
-- Table image_like
--   Domains
--     user_id   bigint, site_user.id, NOT NULL: the User who Liked.
--     image_id  image_id, NOT NULL: the Image that was Liked.
--     liked_at  timestamptz, NOT NULL DEFAULT now(): when the Like was made.
--   Candidate keys
--     {user_id, image_id}  PRIMARY KEY (image_like_pkey): one Like per User and
--                          Image. A second Like of the same pair raises
--                          unique_violation on the primary key, so a User Likes
--                          an Image once and removes the Like to be rid of it.
--   Functional dependencies
--     The attributes are A = {user_id, image_id, liked_at}. {user_id, image_id}
--     determines A, the only FD, and it is the only candidate key, so the
--     table is in BCNF. No other left side determines an attribute: liked_at
--     alone determines nothing, since one User may Like two Images at one time
--     and two Users may Like at one time; user_id alone determines nothing,
--     since a User Likes any number of Images; image_id alone determines
--     nothing, since any number of Users Like one Image. A Like's time is part
--     of no key: a User Likes the same Image once, and its time is a
--     description of that Like, not another way to name it. {user_id,
--     liked_at} is no key either, since a User who Likes two Images in one
--     transaction gives two rows with the same user_id and liked_at.
--   Join dependencies
--     The attributes are A, and the only candidate key is {user_id, image_id}.
--     Take the components of a JD pairwise incomparable, and the possibilities
--     are exactly the eight below. Each fails in some instance that satisfies
--     every FD -- a witness is given -- so not one of them holds as a rule.
--     The JDs that hold in every instance are therefore the trivial ones and
--     those implied by the key: with only the FD {user_id, image_id} ->
--     liked_at, a binary JD *[R1][R2] is implied only when R1 ∩ R2 -> R1 - R2
--     or R1 ∩ R2 -> R2 - R1, and no intersection of two components here is a
--     superkey (for the disjoint ones it is empty), while the three-way JD
--     is refuted below. So the table is in 5NF.
--       u, i, t are user_id, image_id and liked_at. Each witness is a set of
--       Like rows; the JD's join then holds more rows than the witness.
--       *[{u,t}][{i}]: one row (u1,i1,t1) and one (u2,i2,t2) with all six
--         values distinct give π_{u,t} × π_i, 4 rows for the 2.
--       *[{u,i}][{t}]: the same two rows give π_{u,i} × π_t, 4 rows for the 2.
--       *[{u}][{i,t}]: the same two rows give π_u × π_{i,t}, 4 rows for the 2.
--       *[{u}][{i}][{t}]: the same two rows give π_u × π_i × π_t, 8 for the 2.
--       *[{u,i}][{u,t}]  (u |->> i, i.e. u |->> i | t): one User Likes i1 at t1
--         and i2 at t2, rows (u1,i1,t1) and (u1,i2,t2): π_{u,i} ⋈ π_{u,t} holds
--         the spurious (u1,i1,t2) as well, 4 rows for the 2.
--       *[{u,i}][{i,t}]  (i |->> u): one Image is Liked by u1 at t1 and by u2
--         at t2, rows (u1,i1,t1) and (u2,i1,t2): the join holds the spurious
--         (u1,i1,t2), 4 rows for the 2.
--       *[{u,t}][{i,t}]  (t |->> u | i): rows (u1,i1,t1) and (u2,i2,t1) with
--         u1 <> u2 and i1 <> i2: the join holds the spurious (u1,i2,t1), 4
--         rows for the 2. The two rows share liked_at, so π_{u,t} and π_{i,t}
--         join on t alone and give every combination; {u,i} -> t still holds.
--       *[{u,i}][{u,t}][{i,t}]  (the three-way JD of the cycle): rows
--         (u1,i1,t1), (u1,i2,t2) and (u2,i1,t2): π_{u,i} ⋈ π_{u,t} ⋈ π_{i,t}
--         holds the spurious (u1,i1,t2) as well, 4 rows for the 3.
--     Every JD that is left has a component equal to A, and is trivial.
--   Rules
--     user_id references site_user (id) ON DELETE CASCADE: deleting a User
--     deletes their Likes, in the one statement that deletes the User. The
--     primary key's index leads with user_id, so it serves that cascade too.
--     Removing a Like is one DELETE, served by the primary key:
--       DELETE FROM image_like WHERE user_id = $1 AND image_id = $2;
--     image_like_user_id_liked_at_idx on (user_id, liked_at DESC, image_id
--     DESC) serves the keyset query above.
--
-- DKNF: every rule beyond the domains and the key is the one inclusion
-- dependency across tables -- the foreign key -- so the table is in DKNF too.

CREATE TABLE image_like (
  user_id bigint NOT NULL,
  image_id image_id NOT NULL,
  liked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT image_like_pkey PRIMARY KEY (user_id, image_id),
  CONSTRAINT image_like_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE
);

CREATE INDEX image_like_user_id_liked_at_idx
  ON image_like (user_id, liked_at DESC, image_id DESC);
