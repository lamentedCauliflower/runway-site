-- Migration 0004: the outbox of mail waiting to be sent.
--
-- The mail the site sends waits in the database until a sender takes it, so a
-- request never waits on SMTP and a relay outage loses nothing. A mail is
-- spread over tables, one per state, so that no state needs a null: a row of
-- mail is what was sent to whom and is never updated; a row of mail_pending
-- means the mail waits, with the body that may hold a link's secret token; a
-- row of mail_failure is the last failure of a waiting mail; and a row of
-- mail_sent means it was sent, and inserting it deletes the pending row, and
-- with it the body and the failure, in the same statement. Giving up on a
-- mail is deleting its pending row: the body goes and the mail row stays. A
-- sent mail cannot become pending again.
--
-- mail is not tied to a User: a notice may go out after its User is deleted,
-- and an email change goes to an address no User holds yet. The recipient is
-- therefore an email_address, not a reference to site_user.
--
-- Enum
--   mail_purpose  verification, password_reset, email_change, notice: why the
--                 mail is sent -- the three purposes migration 0003's links
--                 have, and a notice, which carries no link.
--
-- Domains
--   email_address  from 0001, the recipient as the site holds it.
--   mail_subject   text of 1 to 998 characters (mail_subject_length) with no
--                  control character (mail_subject_control). 998 is the most
--                  RFC 5322 section 2.1.1 allows on a line, so a subject is
--                  bounded; a CR, LF or other control character would let the
--                  subject break out of its header, so the domain refuses
--                  every one of them.
--   mail_body      text where VALUE <> '' (mail_body_not_empty): a mail with
--                  nothing to say is no mail. Newlines and every other
--                  character are allowed, because a body is not a header.
--   mail_error     text where VALUE <> '' (mail_error_not_empty): a failure is
--                  recorded only when there is an error to record.
--   mail_attempts  integer where VALUE >= 0 (mail_attempts_non_negative): how
--                  many times a sender has tried the mail.
--
-- Table mail
--   Domains
--     id          bigint, GENERATED ALWAYS AS IDENTITY: 1 or more, never
--                 supplied by the caller.
--     recipient   email_address, the address the mail goes to, as typed when
--                 the site made it. It is not site_user.email: the User may be
--                 gone, or may not exist yet.
--     purpose     mail_purpose, why the mail is sent.
--     subject     mail_subject, the mail's subject line.
--     created_at  timestamptz, when the site wrote the mail.
--   Candidate keys
--     {id}  PRIMARY KEY (mail_pkey). It is the table's only candidate key.
--   Functional dependencies
--     The attributes are A = {id, recipient, purpose, subject, created_at}.
--     {id} determines every attribute, so id -> A, and every left side that
--     contains id is a superkey. No other left side determines another
--     attribute: a recipient may receive many mails, a purpose and a subject
--     repeat, and a creation time is shared by rows written in one transaction
--     or given the same explicit time. So two mails may share recipient,
--     purpose, subject and creation time, and no other attribute determines
--     anything.
--   Join dependencies
--     The attributes are A, and {id} is the candidate key, a single
--     attribute. The table is in 3NF: every non-key attribute depends on the
--     whole key, which is one attribute. By Date and Fagin, "Simple conditions
--     for guaranteeing higher normal forms in relational databases", ACM TODS
--     17(3), 1992, a relation in 3NF whose candidate keys are each a single
--     attribute is in 5NF, so every nontrivial JD that holds is implied by
--     {id}. The disjoint JDs are the ones to refute: two mails that differ in
--     all five attributes refute every binary partition at once, because each
--     join of two projections is their cross product, 4 rows for the 2, and
--     they refute the five-way *[{id}][{recipient}][{purpose}][{subject}]
--     [{created_at}] too, 32 rows for the 2. No nontrivial JD holds that {id}
--     does not imply.
--   Rules
--     mail_never_updated refuses every UPDATE with SQLSTATE 23514
--     (check_violation) and CONSTRAINT = 'mail_never_updated': a mail records
--     what was sent to whom, so it is written once and never changes. The
--     foreign keys of mail_pending and mail_sent cascade a DELETE, which this
--     trigger leaves alone.
--
-- Table mail_pending
--   Domains
--     mail_id          bigint, mail.id: the waiting mail.
--     body             mail_body, what the mail says, which may hold a link's
--                      secret token; it exists only while the mail waits.
--     attempts         mail_attempts, how many times a sender has tried the
--                      mail, 0 until the first try.
--     next_attempt_at  timestamptz, when the mail becomes due; now() unless
--                      the sender is backing off after a failure.
--   Candidate keys
--     {mail_id}  PRIMARY KEY (mail_pending_pkey): at most one pending row per
--                mail. A row means the mail waits, and its absence means it
--                does not, so no column needs a state.
--   Functional dependencies
--     The attributes are A = {mail_id, body, attempts, next_attempt_at}.
--     {mail_id} determines every attribute, so mail_id -> A, and any left side
--     containing mail_id is a superkey. No other left side determines another
--     attribute: bodies repeat, attempts repeat, and next_attempt_at is shared
--     by rows made due or backed off to one time.
--   Join dependencies
--     The attributes are A, and {mail_id} is the only candidate key, a single
--     attribute, so the argument of mail is repeated: the table is in 3NF with
--     a simple key, hence in 5NF by Date and Fagin, and every nontrivial JD
--     that holds is implied by {mail_id}. Two pending rows that differ in all
--     four attributes refute the disjoint binary JDs at once, 4 rows for the
--     2, and the four-way JD too, 16 rows for the 2.
--   Rules
--     mail_id references mail (id) ON DELETE CASCADE: a pending row goes with
--     its mail.
--     mail_pending_next_attempt_at_idx indexes next_attempt_at, which serves
--     the sender's claim; the order and the LIMIT read only the due rows:
--
--       SELECT p.mail_id, m.recipient, m.subject, p.body, p.attempts
--         FROM mail_pending p
--         JOIN mail m ON m.id = p.mail_id
--        WHERE p.next_attempt_at <= now()
--        ORDER BY p.next_attempt_at
--        LIMIT $1
--        FOR UPDATE OF p SKIP LOCKED;
--
--     The claimed rows stay locked until the sender's transaction ends, and
--     FOR UPDATE SKIP LOCKED steps over the rows another sender holds, so two
--     senders take different mail without waiting. In that transaction the
--     sender records the outcome. A failure keeps the body and the mail
--     waiting, counts the attempt and pushes the next one:
--
--       UPDATE mail_pending
--          SET attempts = attempts + 1, next_attempt_at = $2
--        WHERE mail_id = $1;
--       INSERT INTO mail_failure (mail_id, last_error) VALUES ($1, $3)
--         ON CONFLICT (mail_id) DO UPDATE
--           SET last_error = excluded.last_error, failed_at = now();
--
--     Giving up is one DELETE, which takes the body and the failure with it:
--
--       DELETE FROM mail_pending WHERE mail_id = $1;
--
--     mail_pending_not_sent refuses an INSERT and an UPDATE OF mail_id with
--     SQLSTATE 23514 (check_violation) and CONSTRAINT =
--     'mail_pending_not_sent' when the mail has a mail_sent row: a sent mail
--     never waits again, whether a sender inserts the row or rekeys an
--     existing one onto it. It first takes FOR UPDATE on the mail row: a
--     foreign key's FOR KEY SHARE lock does not conflict with another
--     insert's, so without this a concurrent mail_sent insert, whose foreign
--     key takes FOR KEY SHARE, could commit after the check and leave a sent
--     mail pending. With the lock, that insert waits and this check sees it.
--
-- Table mail_failure
--   Domains
--     mail_id     bigint, mail_pending.mail_id: the waiting mail that failed.
--     last_error  mail_error, why the last attempt failed.
--     failed_at   timestamptz, when that attempt failed.
--   Candidate keys
--     {mail_id}  PRIMARY KEY (mail_failure_pkey): at most one failure per
--                waiting mail. A later failure replaces it, so the row is the
--                last failure and no column needs to say which one it is.
--   Functional dependencies
--     The attributes are A = {mail_id, last_error, failed_at}. {mail_id}
--     determines every attribute, so mail_id -> A, and every left side that
--     contains mail_id is a superkey. No other left side determines another
--     attribute: two mails may fail with the same error, and two failures in
--     one transaction share the time now() returns.
--   Join dependencies
--     The attributes are A, and {mail_id} is the only candidate key, a single
--     attribute, so as for mail_pending the table is in 3NF with a simple key,
--     hence in 5NF by Date and Fagin, and every nontrivial JD that holds is
--     implied by {mail_id}. Two failure rows that differ in all three
--     attributes refute the disjoint binary JDs at once, 4 rows for the 2, and
--     the three-way JD too, 8 rows for the 2.
--   Rules
--     mail_id references mail_pending (mail_id) ON DELETE CASCADE: a failure
--     exists only while its mail waits, so sending the mail or giving up on it
--     takes the failure in the same statement that deletes the pending row.
--
-- Table mail_sent
--   Domains
--     mail_id   bigint, mail.id: the mail that was sent.
--     sent_at   timestamptz, when it was sent.
--   Candidate keys
--     {mail_id}  PRIMARY KEY (mail_sent_pkey): at most one sent row per mail.
--                A row means the mail was sent and is final.
--   Functional dependencies
--     The attributes are A = {mail_id, sent_at}. {mail_id} determines
--     sent_at, so mail_id -> A. sent_at does not determine mail_id: two mails
--     sent in one transaction share the value now() returns, and two may be
--     given the same explicit time.
--   Join dependencies
--     The attributes are A = {mail_id, sent_at}, so the only nontrivial JD is
--     *[{mail_id}][{sent_at}], and it does not hold: two mails sent at
--     different times give its join four rows for the 2, and no key implies
--     it. So no nontrivial JD holds that {mail_id} does not imply, and the
--     table, in 3NF with a simple key, is in 5NF by Date and Fagin.
--   Rules
--     mail_id references mail (id) ON DELETE CASCADE: a sent row goes with its
--     mail.
--     mail_sent_clears_pending, an AFTER INSERT trigger, deletes the mail's
--     pending row in the same statement, so the body and the failure go with
--     it.
--
-- DKNF: every rule beyond the domains and the keys is either an inclusion
-- dependency across tables -- the three foreign keys, mail_pending's and
-- mail_sent's to mail, and mail_failure's to mail_pending -- or a guard on a
-- state: mail_never_updated keeps a mail final, and mail_pending_not_sent with
-- mail_sent_clears_pending keeps a sent mail from also being pending. Nothing
-- else constrains a table, so every table is in DKNF too.

CREATE TYPE mail_purpose AS ENUM (
  'verification',
  'password_reset',
  'email_change',
  'notice'
);

CREATE DOMAIN mail_subject AS text
  CONSTRAINT mail_subject_length
  CHECK (char_length(VALUE) BETWEEN 1 AND 998)
  CONSTRAINT mail_subject_control
  CHECK (VALUE COLLATE pg_c_utf8 !~ '[[:cntrl:]]');

CREATE DOMAIN mail_body AS text
  CONSTRAINT mail_body_not_empty CHECK (VALUE <> '');

CREATE DOMAIN mail_error AS text
  CONSTRAINT mail_error_not_empty CHECK (VALUE <> '');

CREATE DOMAIN mail_attempts AS integer
  CONSTRAINT mail_attempts_non_negative CHECK (VALUE >= 0);

CREATE TABLE mail (
  id bigint GENERATED ALWAYS AS IDENTITY,
  recipient email_address NOT NULL,
  purpose mail_purpose NOT NULL,
  subject mail_subject NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_pkey PRIMARY KEY (id)
);

CREATE TABLE mail_pending (
  mail_id bigint NOT NULL,
  body mail_body NOT NULL,
  attempts mail_attempts NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_pending_pkey PRIMARY KEY (mail_id),
  CONSTRAINT mail_pending_mail_id_fkey FOREIGN KEY (mail_id)
    REFERENCES mail (id) ON DELETE CASCADE
);

CREATE INDEX mail_pending_next_attempt_at_idx
  ON mail_pending (next_attempt_at);

CREATE TABLE mail_failure (
  mail_id bigint NOT NULL,
  last_error mail_error NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_failure_pkey PRIMARY KEY (mail_id),
  CONSTRAINT mail_failure_mail_id_fkey FOREIGN KEY (mail_id)
    REFERENCES mail_pending (mail_id) ON DELETE CASCADE
);

CREATE TABLE mail_sent (
  mail_id bigint NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mail_sent_pkey PRIMARY KEY (mail_id),
  CONSTRAINT mail_sent_mail_id_fkey FOREIGN KEY (mail_id)
    REFERENCES mail (id) ON DELETE CASCADE
);

CREATE FUNCTION refuse_mail_change() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'mail % is final', OLD.id
    USING ERRCODE = '23514', CONSTRAINT = 'mail_never_updated';
  RETURN NULL;
END
$$;

CREATE TRIGGER mail_never_updated
  BEFORE UPDATE ON mail
  FOR EACH ROW EXECUTE FUNCTION refuse_mail_change();

CREATE FUNCTION refuse_pending_for_sent_mail() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  -- A foreign key's FOR KEY SHARE lock does not conflict with another insert's,
  -- so serialize with mail_sent inserts, whose foreign key takes FOR KEY SHARE:
  -- a concurrent sent insert either waits here or makes the check below see it.
  -- An UPDATE OF mail_id reaches the same check, so a rekey is refused too.
  PERFORM 1 FROM mail WHERE id = NEW.mail_id FOR UPDATE;

  IF EXISTS (SELECT 1 FROM mail_sent WHERE mail_id = NEW.mail_id) THEN
    RAISE EXCEPTION 'mail % has been sent and cannot be pending again', NEW.mail_id
      USING ERRCODE = '23514', CONSTRAINT = 'mail_pending_not_sent';
  END IF;
  RETURN NEW;
END
$$;

CREATE TRIGGER mail_pending_not_sent
  BEFORE INSERT ON mail_pending
  FOR EACH ROW EXECUTE FUNCTION refuse_pending_for_sent_mail();

-- The INSERT guard above does not see a rekey, and UPDATE mail_pending SET
-- mail_id = <a sent mail> would leave a sent mail pending. This trigger runs
-- the same check when a statement changes mail_id, so the documented UPDATE of
-- attempts and next_attempt_at never invokes it.
CREATE TRIGGER mail_pending_not_sent_on_update
  BEFORE UPDATE OF mail_id ON mail_pending
  FOR EACH ROW EXECUTE FUNCTION refuse_pending_for_sent_mail();

CREATE FUNCTION clear_pending_of_sent_mail() RETURNS trigger
  LANGUAGE plpgsql
AS $$
BEGIN
  DELETE FROM mail_pending WHERE mail_id = NEW.mail_id;
  RETURN NULL;
END
$$;

CREATE TRIGGER mail_sent_clears_pending
  AFTER INSERT ON mail_sent
  FOR EACH ROW EXECUTE FUNCTION clear_pending_of_sent_mail();
