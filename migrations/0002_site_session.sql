-- Migration 0002: browsers signed in as Users, and the count of their failed
-- sign-ins.
--
-- A Verified User signs in on a browser and gets a session: an opaque token
-- whose sha256 alone is stored, the User, and a lifetime of at most 30 days.
-- Each browser has a session of its own, so signing out one leaves the others
-- alone. Disabling a User, or replacing their password hash, ends their
-- sessions in the same transaction, so whoever held the old password loses
-- access; for a password change from the settings the backend then issues a
-- fresh session for the browser that made it, in that same transaction. A
-- reset goes through the same trigger, so it ends them all. Failed sign-ins are
-- counted per User by one upsert, and inserting a session deletes the count, so
-- a successful sign-in resets it in the database.
--
-- Domains
--   sha256_digest  from 0001: the sha256 of the session token. The token itself
--                  is never stored, so a stolen row cannot be replayed as a
--                  sign-in.
--   The other attributes are the tables' own: bigint for a User id, and
--   timestamptz and integer for the times and the count. No domain is added.
--
-- Table site_session
--   Domains
--     token_hash  sha256_digest, the sha256 of the opaque session token.
--     user_id     bigint, site_user.id: the User whose sign-in this is.
--     started_at  timestamptz, when the session began.
--     expires_at  timestamptz, when it stops being live: after started_at and
--                 at most 30 days after it.
--   Candidate keys
--     {token_hash}  PRIMARY KEY (site_session_pkey): one session per token
--                   hash. The hashed token is all the backend presents, so it
--                   names the row.
--   Functional dependencies
--     The attributes are A = {token_hash, user_id, started_at, expires_at}.
--     {token_hash} determines every attribute, so token_hash -> A, and every
--     left side that contains it is a superkey. No other left side determines
--     another attribute: a User has many sessions, so user_id determines
--     neither the token nor the times, and two Users may have sessions that
--     began and end at the same instants; a time determines neither the session
--     nor its User, because sessions begin and end at any instant and two may
--     share one. So token_hash -> A is the only FD.
--   Join dependencies
--     The attributes are A and {token_hash} is the only candidate key. A
--     component of a JD that lies inside another adds nothing to the join and
--     drops out, so take the components pairwise incomparable. Every component
--     set covers A, so token_hash lies in some component, and that component
--     contains the single-attribute candidate key {token_hash} and is a
--     superkey. So every nontrivial JD that holds has such a component, and
--     every JD is implied by {token_hash}; by Date and Fagin, "Simple
--     conditions for guaranteeing higher normal forms in relational
--     databases", ACM TODS 17(3), 1992, a table in 3NF whose candidate keys are
--     all single attributes is in 5NF. The binary JDs, whose components are
--     disjoint, do not hold in any case: two sessions that differ in all four
--     attributes refute all seven at once, because each join of two projections
--     is their cross product, 4 rows for the 2, and they refute the four-way
--     *[{token_hash}][{user_id}][{started_at}][{expires_at}] too, 16 rows for
--     the 2. So the table is in BCNF and 5NF: no nontrivial JD holds that a
--     candidate key does not imply.
--   Rules
--     CHECK site_session_expires_after_start refuses a session that ends at or
--     before it starts, with SQLSTATE 23514 (check_violation).
--     CHECK site_session_expires_within_30_days refuses
--     expires_at > started_at + interval '30 days', with SQLSTATE 23514
--     (check_violation). The lifetime itself is the backend's setting; the
--     database only caps it at NIST SP 800-63B-4's 30 days.
--     user_id references site_user (id) ON DELETE CASCADE: a session belongs to
--     a User who exists, and deleting that User deletes the session.
--     site_session_user_verified: the BEFORE INSERT OR UPDATE OF user_id
--     trigger of that name calls refuse_unverified_session, which locks the
--     User's row FOR UPDATE and then refuses a session whose User has no
--     site_user_verified row, with SQLSTATE 23514 and CONSTRAINT =
--     'site_session_user_verified'. Both guard triggers also fire on an UPDATE
--     of user_id, so a session cannot be moved to a User who may not sign in.
--     The lock serializes this statement and a concurrent Disable, which
--     inserts a site_user_disabled row and so holds a key-share lock on the
--     same User row: whichever is first, the other waits, and the later
--     statement sees the committed state, so the session insert refuses or the
--     Disable's trigger deletes the session.
--     site_session_user_enabled: the BEFORE INSERT OR UPDATE OF user_id
--     trigger of that name calls refuse_disabled_session, which locks the
--     User's row FOR UPDATE and then refuses a session whose User has a
--     site_user_disabled row, with SQLSTATE 23514 and CONSTRAINT =
--     'site_session_user_enabled'. A User who does not exist is left to the
--     foreign key, so an unknown id is a foreign-key violation rather than a
--     guard's refusal.
--     site_user_disabled_ends_sessions: the AFTER INSERT trigger of that name
--     on site_user_disabled calls end_disabled_site_user_sessions, which
--     deletes every site_session row of that User in the same transaction, so
--     Disabling a User and ending their access commit together. A later
--     statement in the same transaction therefore sees no session of that User
--     either.
--     site_user_password_replaced_ends_sessions: the AFTER UPDATE OF
--     password_hash trigger of that name on site_user runs only when
--     OLD.password_hash IS DISTINCT FROM NEW.password_hash, and calls
--     end_password_replaced_site_sessions, which deletes every site_session row
--     of that User. Writing the same hash again fires no trigger, so no session
--     ends. A reset replaces the hash too, so it ends every session.
--     site_session_resets_failures: the AFTER INSERT trigger of that name calls
--     reset_site_user_sign_in_failures, which deletes the User's
--     sign_in_failure row in the same transaction, so a successful sign-in
--     resets the count in the database.
--     site_session_user_id_idx serves ending one User's sessions, which
--     sign-out and the two triggers above do, and site_session_expires_at_idx
--     serves deleting rows whose expires_at has passed.
--     Sign-out is deleting the row. One browser is one DELETE by token_hash;
--     all but one is one DELETE by user_id with token_hash <> the one to keep;
--     all of them is one DELETE by user_id.
--
-- Table sign_in_failure
--   Domains
--     user_id        bigint, site_user.id: the User whose sign-ins failed.
--     failures       integer greater than 0
--                    (sign_in_failure_failures_positive): consecutive failed
--                    sign-ins on the account.
--     last_failed_at timestamptz, when the latest one failed.
--   Candidate keys
--     {user_id}  PRIMARY KEY (sign_in_failure_pkey): at most one row per User.
--                A row means at least one failure and the absence of one means
--                none, so no column needs a null.
--   Functional dependencies
--     The attributes are {user_id, failures, last_failed_at}. {user_id}
--     determines the other two, the only FD. failures does not determine
--     user_id, because two Users may have failed the same number of times, and
--     last_failed_at does not, because two Users may have failed at the same
--     instant.
--   Join dependencies
--     {user_id} is the only candidate key, so the argument is site_session's:
--     every component set covers the attributes, so user_id lies in a component
--     that contains the key and is a superkey, and every nontrivial JD is
--     implied by {user_id}. The table is in 3NF with a single-attribute key, so
--     in 5NF (Date and Fagin 1992), and the binary JDs do not hold: two Users
--     with different counts at different times refute them, and the three-way
--     *[{user_id}][{failures}][{last_failed_at}] too, 8 rows for the 2.
--   Rules
--     CHECK sign_in_failure_failures_positive refuses failures <= 0, with
--     SQLSTATE 23514 (check_violation).
--     user_id references site_user (id) ON DELETE CASCADE: a failure row
--     belongs to a User who exists, and deleting that User deletes it.
--     Recording a failure is one upsert:
--       INSERT INTO sign_in_failure (user_id) VALUES ($1)
--       ON CONFLICT (user_id) DO UPDATE
--         SET failures = sign_in_failure.failures + 1,
--             last_failed_at = now();
--     A successful sign-in resets it through site_session_resets_failures
--     above.
--
-- Function site_session_user(sha256_digest) RETURNS bigint
--   LANGUAGE sql STABLE. It returns the User id of the session whose token hash
--   it is given, when that session has not expired at the statement's start and
--   its User is not Disabled, and NULL otherwise: for an expired session, a
--   hash no session holds, and a session of a Disabled User. It compares with
--   statement_timestamp(), the start of the calling statement rather than the
--   transaction, so a session that expires while the transaction is open is
--   dead, and one query reads one clock; the function is STABLE because
--   statement_timestamp() is. The backend authenticates with this function
--   only, never by reading site_session itself.
--
-- DKNF: beyond the domains and the keys, the rules are the three row CHECKs,
-- which bound a session's time pair and a failure count, and the inclusion
-- dependencies across tables that the foreign keys, the guard triggers and the
-- session-ending triggers state; so every table is in DKNF too.

CREATE TABLE site_session (
  token_hash sha256_digest NOT NULL,
  user_id bigint NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT site_session_pkey PRIMARY KEY (token_hash),
  CONSTRAINT site_session_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE,
  CONSTRAINT site_session_expires_after_start CHECK (started_at < expires_at),
  CONSTRAINT site_session_expires_within_30_days
    CHECK (expires_at <= started_at + interval '30 days')
);

CREATE INDEX site_session_user_id_idx ON site_session (user_id);

CREATE INDEX site_session_expires_at_idx ON site_session (expires_at);

CREATE TABLE sign_in_failure (
  user_id bigint NOT NULL,
  failures integer NOT NULL DEFAULT 1,
  last_failed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sign_in_failure_pkey PRIMARY KEY (user_id),
  CONSTRAINT sign_in_failure_user_id_fkey FOREIGN KEY (user_id)
    REFERENCES site_user (id) ON DELETE CASCADE,
  CONSTRAINT sign_in_failure_failures_positive CHECK (failures > 0)
);

CREATE FUNCTION refuse_unverified_session() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM site_user u WHERE u.id = NEW.user_id FOR UPDATE;
  IF FOUND AND NOT EXISTS (
    SELECT 1 FROM site_user_verified v WHERE v.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'user % is not verified', NEW.user_id
      USING ERRCODE = '23514', CONSTRAINT = 'site_session_user_verified';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER site_session_user_verified
  BEFORE INSERT OR UPDATE OF user_id ON site_session
  FOR EACH ROW EXECUTE FUNCTION refuse_unverified_session();

CREATE FUNCTION refuse_disabled_session() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  PERFORM 1 FROM site_user u WHERE u.id = NEW.user_id FOR UPDATE;
  IF FOUND AND EXISTS (
    SELECT 1 FROM site_user_disabled d WHERE d.user_id = NEW.user_id
  ) THEN
    RAISE EXCEPTION 'user % is disabled', NEW.user_id
      USING ERRCODE = '23514', CONSTRAINT = 'site_session_user_enabled';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER site_session_user_enabled
  BEFORE INSERT OR UPDATE OF user_id ON site_session
  FOR EACH ROW EXECUTE FUNCTION refuse_disabled_session();

CREATE FUNCTION end_disabled_site_user_sessions() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM site_session s WHERE s.user_id = NEW.user_id;
  RETURN NULL;
END
$$;

CREATE TRIGGER site_user_disabled_ends_sessions
  AFTER INSERT ON site_user_disabled
  FOR EACH ROW EXECUTE FUNCTION end_disabled_site_user_sessions();

CREATE FUNCTION end_password_replaced_site_sessions() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM site_session s WHERE s.user_id = NEW.id;
  RETURN NULL;
END
$$;

CREATE TRIGGER site_user_password_replaced_ends_sessions
  AFTER UPDATE OF password_hash ON site_user
  FOR EACH ROW
  WHEN (OLD.password_hash IS DISTINCT FROM NEW.password_hash)
  EXECUTE FUNCTION end_password_replaced_site_sessions();

CREATE FUNCTION reset_site_user_sign_in_failures() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM sign_in_failure f WHERE f.user_id = NEW.user_id;
  RETURN NULL;
END
$$;

CREATE TRIGGER site_session_resets_failures
  AFTER INSERT ON site_session
  FOR EACH ROW EXECUTE FUNCTION reset_site_user_sign_in_failures();

CREATE FUNCTION site_session_user(token sha256_digest) RETURNS bigint
  LANGUAGE sql STABLE
AS $$
  SELECT s.user_id
    FROM site_session s
   WHERE s.token_hash = token
     AND s.expires_at > statement_timestamp()
     AND NOT EXISTS (
       SELECT 1 FROM site_user_disabled d WHERE d.user_id = s.user_id
     )
$$;
