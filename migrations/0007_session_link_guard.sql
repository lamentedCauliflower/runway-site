-- Migration 0007: guards that keep sessions and email links from being
-- rewritten.
--
-- Migrations 0001 to 0003 refuse the states the schema may hold: a session only
-- for a Verified, enabled User and at most 30 days long, and a link that works
-- once and inside its purpose's lifetime. They refuse those states when a row
-- is written, but four rewrites still got past them:
--
--   * deleting a User's Verified row left their sessions live;
--   * rekeying a Disabled row onto another User Disabled that User without
--     ending their sessions;
--   * updating a session moved it past 30 days from sign-in, or onto another
--     User;
--   * updating a link moved it past its lifetime, onto another User, or to
--     another token or new address.
--
-- This migration closes them with guards on the state transitions themselves,
-- so that no statement can reach a state the earlier migrations refuse:
--
--   * Deleting a site_user_verified row deletes every session of that User in
--     the same statement, as Disabling does, so losing Verified signs the User
--     out. Deleting the User still cascades as before.
--   * site_user_disabled is never updated: a row is inserted to Disable a User
--     and deleted to enable them again. Any UPDATE is refused with SQLSTATE
--     23514 (check_violation) and CONSTRAINT = 'site_user_disabled_never_updated'.
--   * site_session is never updated: sign-out and the session-ending triggers
--     delete rows, and there is no sliding expiry. Any UPDATE is refused with
--     SQLSTATE 23514 (check_violation) and CONSTRAINT =
--     'site_session_never_updated', except one that 0002's own session guards
--     refuse first (see site_session_never_updated below).
--   * In email_verification_link, password_reset_link and email_change_link an
--     UPDATE may change only `used`. An UPDATE of any other column is refused
--     with SQLSTATE 23514 (check_violation) and CONSTRAINT =
--     '<table>_only_used_changes'. The existing <table>_used_final rule stays,
--     so `used` still only goes from false to true, and the newest link still
--     replaces the older by DELETE and INSERT, which no guard here touches.
--
-- Domains
--   No domain is added or changed. The guarded tables keep the domains stated
--   in 0001 to 0003:
--     site_user_verified       user_id bigint, site_user.id; verified_at
--                              timestamptz.
--     site_user_disabled       user_id bigint, site_user.id; disabled_at
--                              timestamptz.
--     site_session             token_hash sha256_digest; user_id bigint,
--                              site_user.id; started_at and expires_at
--                              timestamptz.
--     email_verification_link, password_reset_link
--                              token_hash sha256_digest; user_id bigint,
--                              site_user.id; created_at and expires_at
--                              timestamptz; used boolean.
--     email_change_link        the same, and new_email email_address.
--
-- Candidate keys, functional dependencies and join dependencies
--   None changes. The guards below only refuse an UPDATE, or turn a DELETE of
--   one row into the DELETE of related rows; they add no attribute and change
--   no key, so the candidate keys of 0001 to 0003 stand:
--     site_user_verified, site_user_disabled   {user_id}
--     site_session                             {token_hash}
--     each link table                          {token_hash} and {user_id}
--   The functional dependencies and join dependencies therefore stand exactly
--   as 0001 and 0003 prove them: each of these tables is in BCNF and 5NF, and
--   every candidate key is a single attribute. The new rules are guards on
--   state transitions and inclusion dependencies between tables, not functional
--   or join dependencies, so no FD or JD is added, removed or changed.
--
-- Rules
--   site_user_verified_delete_ends_sessions: the BEFORE DELETE trigger of that
--   name calls end_unverified_site_user_sessions, which locks the User's row
--   FOR UPDATE and then deletes every site_session row of that User in the same
--   statement, so a User who loses Verified is signed out of every browser and
--   site_session_user() returns NULL for their old tokens. A User whose row is
--   being deleted in the same statement already holds that lock, so the
--   cascade still works in one statement; the sessions the cascade deletes are
--   found (or already gone) without an error.
--     The lock is the guard's inclusion dependency against a concurrent
--     sign-in. Inserting a session also takes the User's row FOR UPDATE in
--     refuse_unverified_session (0002), and inserting a Disabled row takes a
--     key-share lock on the same row. Whichever statement is first, the other
--     waits and sees the committed state: if the session insert is first it
--     commits while the Verified row still exists, and this trigger's DELETE
--     then removes it; if the delete is first the insert finds no Verified row
--     and is refused. So no session of an Unverified User can commit.
--
--   site_user_disabled_never_updated: the BEFORE UPDATE trigger of that name
--   calls refuse_site_user_disabled_update, which refuses every UPDATE with
--   SQLSTATE 23514 and CONSTRAINT = 'site_user_disabled_never_updated'. A
--   Disabled row is written once and removed to enable the User again, so its
--   time and its User cannot be rewritten, and rekeying it cannot Disable
--   someone whose sessions the AFTER INSERT trigger of 0002 did not end.
--   Inserting the row still Disables the User and deletes their sessions;
--   deleting it still enables them, because neither is an UPDATE.
--
--   site_session_never_updated: the AFTER UPDATE trigger of that name calls
--   refuse_site_session_update, which refuses the UPDATE with SQLSTATE 23514
--   and CONSTRAINT = 'site_session_never_updated'. Its rows are written once by
--   a sign-in and removed by sign-out, a password change or a Disable, so
--   neither its token nor its User nor its start nor its end can move, and a
--   session can never be stretched past the 30 days 0002's CHECK bounds from
--   its start. It is an AFTER trigger so that 0002's two BEFORE UPDATE OF
--   user_id guards keep their first refusal when the same UPDATE also moves the
--   session to a User who is not Verified (site_session_user_verified) or is
--   Disabled (site_session_user_enabled); every other UPDATE reaches it. A
--   move to a User who does not exist is still left to the foreign key, as in
--   0002.
--
--   <table>_only_used_changes: for each of the three link tables, the BEFORE
--   UPDATE trigger of that name calls refuse_link_change_beyond_used, which
--   compares the row with `used` removed and refuses any other difference with
--   SQLSTATE 23514 and CONSTRAINT = TG_ARGV[0], the trigger's own name. A link
--   is written once, followed once, and replaced by DELETE and INSERT, so its
--   token, its User, its times and its new address are fixed when it is
--   issued: an old mail cannot be moved onto another User or kept alive past
--   its purpose's lifetime, and an email change cannot be retargeted. The
--   trigger runs before the older <table>_used_final trigger, because trigger
--   order is by name and `only_used_changes` sorts before `used_final`, but it
--   never raises when only `used` changes: that rule still refuses a true to
--   false change. On email_verification_link the guard also sorts before
--   email_verification_link_user_not_verified, so a move of that link to
--   another User is named <table>_only_used_changes.
--
-- Nothing in migrations 0001 to 0006 is edited: this migration adds only the
-- functions and triggers below.
--
-- DKNF: no table's domains, candidate keys, functional dependencies or join
-- dependencies change, so the normal-form arguments of 0001 to 0003 stand
-- exactly as written, and every table is still in BCNF, 5NF and DKNF. The new
-- rules are inclusion dependencies between tables (a session exists only while
-- its User is Verified, and a link's lifetime is fixed when it is issued) and
-- guards on the transitions between rows, which the earlier migrations already
-- allow; they are stated by the triggers above, as 0001 states a Verified row's
-- finality, so they add no dependency an earlier section left out.

CREATE FUNCTION end_unverified_site_user_sessions() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM site_user u WHERE u.id = OLD.user_id FOR UPDATE;
  DELETE FROM site_session s WHERE s.user_id = OLD.user_id;
  RETURN OLD;
END
$$;

CREATE TRIGGER site_user_verified_delete_ends_sessions
  BEFORE DELETE ON site_user_verified
  FOR EACH ROW EXECUTE FUNCTION end_unverified_site_user_sessions();

CREATE FUNCTION refuse_site_user_disabled_update() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'a Disabled row is never updated'
    USING ERRCODE = '23514', CONSTRAINT = 'site_user_disabled_never_updated';
END
$$;

CREATE TRIGGER site_user_disabled_never_updated
  BEFORE UPDATE ON site_user_disabled
  FOR EACH ROW EXECUTE FUNCTION refuse_site_user_disabled_update();

CREATE FUNCTION refuse_site_session_update() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'a session is never updated'
    USING ERRCODE = '23514', CONSTRAINT = 'site_session_never_updated';
END
$$;

CREATE TRIGGER site_session_never_updated
  AFTER UPDATE ON site_session
  FOR EACH ROW EXECUTE FUNCTION refuse_site_session_update();

CREATE FUNCTION refuse_link_change_beyond_used() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  IF (to_jsonb(NEW) - 'used') IS DISTINCT FROM (to_jsonb(OLD) - 'used') THEN
    RAISE EXCEPTION 'only the used mark of % may change', TG_TABLE_NAME
      USING ERRCODE = '23514', CONSTRAINT = TG_ARGV[0];
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER email_verification_link_only_used_changes
  BEFORE UPDATE ON email_verification_link
  FOR EACH ROW
  EXECUTE FUNCTION refuse_link_change_beyond_used('email_verification_link_only_used_changes');

CREATE TRIGGER password_reset_link_only_used_changes
  BEFORE UPDATE ON password_reset_link
  FOR EACH ROW
  EXECUTE FUNCTION refuse_link_change_beyond_used('password_reset_link_only_used_changes');

CREATE TRIGGER email_change_link_only_used_changes
  BEFORE UPDATE ON email_change_link
  FOR EACH ROW
  EXECUTE FUNCTION refuse_link_change_beyond_used('email_change_link_only_used_changes');
