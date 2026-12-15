-- Tests for migration 0004: the outbox of mail waiting to be sent.
--
-- Each assertion raises an exception when the schema accepts something it must
-- refuse, or refuses something it must accept. psql runs with ON_ERROR_STOP=on,
-- so a raise fails the harness. The file runs in one transaction and rolls it
-- back, so it leaves nothing behind for later files.
--
-- The concurrency case is the exception: two claims must run in two sessions
-- that see each other's committed rows, so it uses dblink and session a
-- commits its fixture. It removes that fixture before it disconnects, and the
-- file's own transaction still rolls back; only what the two dblink sessions
-- commit is ever visible outside this file.

BEGIN;

CREATE EXTENSION IF NOT EXISTS dblink;

-- The claim query the migration's header documents. Both sessions run it in
-- their own transaction, and session a's FOR UPDATE holds its rows, so session
-- b skips them with SKIP LOCKED. A dblink session connects through the
-- server's own socket and port, not libpq's defaults: devenv's Postgres runs
-- its socket outside /run/postgresql and on an allocated port.
CREATE FUNCTION pg_temp.session(cname text) RETURNS void
  LANGUAGE sql
AS $$
  SELECT dblink_connect(cname,
    format('host=%s port=%s dbname=%s user=%s',
           quote_literal(current_setting('unix_socket_directories')),
           quote_literal(current_setting('port')),
           quote_literal(current_database()),
           quote_literal(current_user)))
$$;
SELECT pg_temp.session('a');
SELECT pg_temp.session('b');

-- Session a installs ten due mails, earliest first, and commits them so that
-- session b can see them. The recipients mark the fixture, which a previous,
-- interrupted run may have left behind; mail cascades to its pending and sent
-- rows.
SELECT dblink_exec('a', $fixture$
  DELETE FROM mail WHERE recipient LIKE 'claim-%@example.com';

  INSERT INTO mail (recipient, purpose, subject)
  SELECT 'claim-' || g || '@example.com', 'notice', 'claim ' || g
    FROM generate_series(1, 10) g;

  INSERT INTO mail_pending (mail_id, body, next_attempt_at)
  SELECT id, 'claim body ' || recipient, now() - interval '1 second' * (11 - n)
    FROM (SELECT id, recipient, row_number() OVER (ORDER BY id) AS n
            FROM mail
           WHERE recipient LIKE 'claim-%@example.com') m;
$fixture$);

SELECT dblink_exec('a', 'BEGIN');
SELECT dblink_exec('b', 'BEGIN');

CREATE TEMP TABLE claims (session text, mail_id bigint, next_attempt_at timestamptz);

INSERT INTO claims
SELECT 'a', *
  FROM dblink('a', $claim$
    SELECT p.mail_id, p.next_attempt_at
      FROM mail_pending p
      JOIN mail m ON m.id = p.mail_id
     WHERE p.next_attempt_at <= now()
     ORDER BY p.next_attempt_at
     LIMIT 5
     FOR UPDATE OF p SKIP LOCKED
  $claim$) AS t(mail_id bigint, next_attempt_at timestamptz);

INSERT INTO claims
SELECT 'b', *
  FROM dblink('b', $claim$
    SELECT p.mail_id, p.next_attempt_at
      FROM mail_pending p
      JOIN mail m ON m.id = p.mail_id
     WHERE p.next_attempt_at <= now()
     ORDER BY p.next_attempt_at
     LIMIT 5
     FOR UPDATE OF p SKIP LOCKED
  $claim$) AS t(mail_id bigint, next_attempt_at timestamptz);

-- The two claims never share a mail, and together they take the first ten in
-- next-attempt order: session a the first five, session b the next five.
DO $$
DECLARE
  times_a timestamptz[];
  times_b timestamptz[];
  shared int;
  claimed int;
BEGIN
  SELECT array_agg(next_attempt_at ORDER BY next_attempt_at) INTO times_a
    FROM claims WHERE session = 'a';
  SELECT array_agg(next_attempt_at ORDER BY next_attempt_at) INTO times_b
    FROM claims WHERE session = 'b';

  IF coalesce(array_length(times_a, 1), 0) <> 5 THEN
    RAISE EXCEPTION 'session a claimed % mails, expected 5', array_length(times_a, 1);
  END IF;
  IF coalesce(array_length(times_b, 1), 0) <> 5 THEN
    RAISE EXCEPTION 'session b claimed % mails, expected 5', array_length(times_b, 1);
  END IF;
  IF times_a[5] >= times_b[1] THEN
    RAISE EXCEPTION 'session a claimed %, session b %, expected the first five then the next five',
      times_a, times_b;
  END IF;

  SELECT count(*) INTO shared
    FROM (SELECT mail_id FROM claims WHERE session = 'a'
          INTERSECT
          SELECT mail_id FROM claims WHERE session = 'b') shared_ids;
  IF shared <> 0 THEN
    RAISE EXCEPTION 'the two sessions claimed % mails in common, expected none', shared;
  END IF;

  SELECT count(DISTINCT mail_id) INTO claimed FROM claims;
  IF claimed <> 10 THEN
    RAISE EXCEPTION 'the two sessions claimed % distinct mails over ten rows, expected 10', claimed;
  END IF;
END
$$;

-- Release the locks and remove the fixture again, in the sessions that made
-- it. The fixture was committed, so the harness's rollback does not remove it.
SELECT dblink_exec('a', 'ROLLBACK');
SELECT dblink_exec('b', 'ROLLBACK');
SELECT dblink_exec('a', $cleanup$
  DELETE FROM mail WHERE recipient LIKE 'claim-%@example.com';
$cleanup$);
SELECT dblink_disconnect('a');
SELECT dblink_disconnect('b');

-- Run a statement that must be refused, and pin the SQLSTATE and the constraint
-- that refused it. An empty constraint name is how a refusal that is not a
-- constraint (an enum's type check, say) reports itself.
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

-- The mail_subject domain accepts 1 to 998 characters and any non-control
-- character, including spaces and accented letters.
DO $$
DECLARE
  good text;
BEGIN
  FOREACH good IN ARRAY ARRAY[
    'A',
    'Verify your email address',
    repeat('a', 998),
    E'Chlo\u00e9, your password was reset'
  ] LOOP
    PERFORM good::mail_subject;
  END LOOP;
END
$$;

-- A subject that is empty or too long is refused by its length.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY['', repeat('a', 999)] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::mail_subject', bad),
      '23514', 'mail_subject_length');
  END LOOP;
END
$$;

-- A subject with a CR, LF or other control character is refused, wherever it
-- sits: a newline would end the header early.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY[E'a\nb', E'a\rb', E'a\tb', E'a\u0007b', E'line\n'] LOOP
    PERFORM pg_temp.refused(
      format('SELECT %L::mail_subject', bad),
      '23514', 'mail_subject_control');
  END LOOP;
END
$$;

-- The mail_body domain refuses only the empty body; newlines are its business.
SELECT pg_temp.refused('SELECT ''''::mail_body', '23514', 'mail_body_not_empty');

DO $$
BEGIN
  PERFORM E'line one\nline two'::mail_body;
  PERFORM 'body'::mail_body;
END
$$;

-- The mail_error domain refuses only the empty error.
SELECT pg_temp.refused('SELECT ''''::mail_error', '23514', 'mail_error_not_empty');
SELECT 'relay refused the connection'::mail_error;

-- The mail_attempts domain counts from 0 and refuses a negative.
DO $$
BEGIN
  PERFORM 0::mail_attempts;
  PERFORM 2147483647::mail_attempts;
END
$$;

SELECT pg_temp.refused('SELECT (-1)::mail_attempts', '23514', 'mail_attempts_non_negative');

-- Fixture mails, by a label, so each test names the mail it means.
CREATE TEMP TABLE fixtures (label text PRIMARY KEY, mail_id bigint NOT NULL);
CREATE FUNCTION pg_temp.mid(label text) RETURNS bigint
  LANGUAGE sql STABLE
AS $$ SELECT mail_id FROM fixtures WHERE label = $1 $$;

WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('due@example.com', 'verification', 'Verify your address')
  RETURNING id
)
INSERT INTO fixtures SELECT 'due', id FROM m;

-- A queued mail is pending with its body, and attempts starts at 0.
INSERT INTO mail_pending (mail_id, body, next_attempt_at)
VALUES (pg_temp.mid('due'),
        E'Follow https://example.test/verify?token=s3cret\n',
        now() - interval '1 second');

DO $$
DECLARE
  shown text;
  attempts integer;
  recipient text;
  purpose text;
BEGIN
  SELECT p.body, p.attempts, m.recipient, m.purpose::text
    INTO shown, attempts, recipient, purpose
    FROM mail_pending p
    JOIN mail m ON m.id = p.mail_id
   WHERE p.mail_id = pg_temp.mid('due');

  IF shown IS DISTINCT FROM E'Follow https://example.test/verify?token=s3cret\n' THEN
    RAISE EXCEPTION 'the body was not stored as written: %', quote_literal(shown);
  END IF;
  IF attempts <> 0 THEN
    RAISE EXCEPTION 'a new pending mail has % attempts, expected 0', attempts;
  END IF;
  IF recipient IS DISTINCT FROM 'due@example.com' THEN
    RAISE EXCEPTION 'the pending mail points at recipient %, expected due@example.com', recipient;
  END IF;
  IF purpose IS DISTINCT FROM 'verification' THEN
    RAISE EXCEPTION 'the mail purpose is %, expected verification', purpose;
  END IF;
END
$$;

-- A caller cannot supply the mail id, and the creation time defaults.
SELECT pg_temp.refused(
  format('INSERT INTO mail (id, recipient, purpose, subject) VALUES (42, %L, %L, %L)',
         'given@example.com', 'notice', 'A notice'),
  '428C9', '');

DO $$
DECLARE
  missing integer;
BEGIN
  SELECT count(*) INTO missing FROM mail WHERE created_at IS NULL;
  IF missing <> 0 THEN
    RAISE EXCEPTION '% mails have no creation time', missing;
  END IF;
END
$$;

-- A recipient outside the email_address domain is refused by that domain.
DO $$
DECLARE
  bad text;
BEGIN
  FOREACH bad IN ARRAY ARRAY['not-an-address', '', 'a@example..com', 'a b@example.com'] LOOP
    PERFORM pg_temp.refused(
      format('INSERT INTO mail (recipient, purpose, subject) VALUES (%L, %L, %L)',
             bad, 'notice', 'A notice'),
      '23514', 'email_address_format');
  END LOOP;
END
$$;

-- A purpose outside the enum is refused by the enum's own type check.
SELECT pg_temp.refused(
  format('INSERT INTO mail (recipient, purpose, subject) VALUES (%L, %L, %L)',
         'purpose@example.com', 'other', 'A notice'),
  '22P02', '');

-- A mail is written once and never updated, but it can be deleted, which
-- cascades to its pending, failure and sent rows.
SELECT pg_temp.refused(
  format('UPDATE mail SET subject = %L WHERE id = %s', 'A different subject', pg_temp.mid('due')),
  '23514', 'mail_never_updated');

SELECT pg_temp.refused(
  format('UPDATE mail SET created_at = now() WHERE id = %s', pg_temp.mid('due')),
  '23514', 'mail_never_updated');

-- A pending row needs a mail, and one mail has at most one pending row.
SELECT pg_temp.refused(
  format('INSERT INTO mail_pending (mail_id, body) VALUES (%s, %L)',
         pg_temp.mid('due') + 100000, 'body'),
  '23503', 'mail_pending_mail_id_fkey');

SELECT pg_temp.refused(
  format('INSERT INTO mail_pending (mail_id, body) VALUES (%s, %L)',
         pg_temp.mid('due'), 'another body'),
  '23505', 'mail_pending_pkey');

-- A queued mail is due once its next attempt has come, and not before. now()
-- is the transaction's time, so the test moves the mail's next attempt across
-- it instead of waiting.
WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('future@example.com', 'password_reset', 'Reset your password')
  RETURNING id
)
INSERT INTO fixtures SELECT 'future', id FROM m;

INSERT INTO mail_pending (mail_id, body, next_attempt_at)
VALUES (pg_temp.mid('future'), 'Reset link', now() + interval '1 hour');

-- The due-mail query of the migration's header, with the locking clause. It
-- runs here in the file's own transaction, which locks the rows; the concurrency
-- case above is where two sessions claim.
CREATE FUNCTION pg_temp.due() RETURNS TABLE (
  mail_id bigint,
  recipient text,
  subject text,
  body text,
  attempts integer
)
  LANGUAGE sql
AS $$
  SELECT p.mail_id, m.recipient, m.subject, p.body, p.attempts
    FROM mail_pending p
    JOIN mail m ON m.id = p.mail_id
   WHERE p.next_attempt_at <= now()
   ORDER BY p.next_attempt_at
   FOR UPDATE OF p SKIP LOCKED
$$;

DO $$
DECLARE
  due bigint[];
BEGIN
  SELECT array_agg(mail_id) INTO due FROM pg_temp.due();
  IF NOT (pg_temp.mid('due') = ANY (coalesce(due, '{}'::bigint[]))) THEN
    RAISE EXCEPTION 'the due query did not return the due mail: %', due;
  END IF;
  IF pg_temp.mid('future') = ANY (coalesce(due, '{}'::bigint[])) THEN
    RAISE EXCEPTION 'the due query returned a mail whose next attempt is in the future: %', due;
  END IF;
END
$$;

UPDATE mail_pending
   SET next_attempt_at = now() - interval '1 second'
 WHERE mail_id = pg_temp.mid('future');

DO $$
DECLARE
  due bigint[];
  shown text;
BEGIN
  SELECT array_agg(mail_id) INTO due FROM pg_temp.due();
  IF NOT (pg_temp.mid('future') = ANY (coalesce(due, '{}'::bigint[]))) THEN
    RAISE EXCEPTION 'a mail whose next attempt has come is not due: %', due;
  END IF;

  SELECT body INTO shown FROM pg_temp.due() WHERE mail_id = pg_temp.mid('future');
  IF shown IS DISTINCT FROM 'Reset link' THEN
    RAISE EXCEPTION 'the due query returned body %, expected Reset link', quote_literal(shown);
  END IF;
END
$$;

-- Recording a failure keeps the body, stores the error, counts the attempt
-- and pushes the next one. A second failure replaces the first, because one
-- waiting mail holds only its last failure.
WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('failing@example.com', 'notice', 'A notice')
  RETURNING id
)
INSERT INTO fixtures SELECT 'failing', id FROM m;

INSERT INTO mail_pending (mail_id, body)
VALUES (pg_temp.mid('failing'), 'The body that must survive a failure');

UPDATE mail_pending
   SET attempts = attempts + 1, next_attempt_at = now() + interval '5 minutes'
 WHERE mail_id = pg_temp.mid('failing');

INSERT INTO mail_failure (mail_id, last_error)
VALUES (pg_temp.mid('failing'), 'relay refused the connection')
ON CONFLICT (mail_id) DO UPDATE
  SET last_error = excluded.last_error, failed_at = now();

DO $$
DECLARE
  v_body text;
  v_attempts integer;
  v_next_at timestamptz;
  errors text[];
BEGIN
  SELECT p.body, p.attempts, p.next_attempt_at
    INTO v_body, v_attempts, v_next_at
    FROM mail_pending p WHERE p.mail_id = pg_temp.mid('failing');

  IF v_body IS DISTINCT FROM 'The body that must survive a failure' THEN
    RAISE EXCEPTION 'a failure lost the body: %', quote_literal(v_body);
  END IF;
  IF v_attempts <> 1 THEN
    RAISE EXCEPTION 'the failure left % attempts, expected 1', v_attempts;
  END IF;
  IF v_next_at <= now() THEN
    RAISE EXCEPTION 'the failure left next_attempt_at % in the past', v_next_at;
  END IF;

  SELECT array_agg(last_error) INTO errors
    FROM mail_failure WHERE mail_id = pg_temp.mid('failing');
  IF errors IS DISTINCT FROM ARRAY['relay refused the connection'] THEN
    RAISE EXCEPTION 'the failure stored errors %, expected one relay error', errors;
  END IF;
END
$$;

UPDATE mail_pending
   SET attempts = attempts + 1, next_attempt_at = now() + interval '15 minutes'
 WHERE mail_id = pg_temp.mid('failing');

INSERT INTO mail_failure (mail_id, last_error)
VALUES (pg_temp.mid('failing'), 'relay timed out')
ON CONFLICT (mail_id) DO UPDATE
  SET last_error = excluded.last_error, failed_at = now();

DO $$
DECLARE
  v_rows integer;
  v_error text;
  v_attempts integer;
BEGIN
  SELECT count(*), min(f.last_error) INTO v_rows, v_error
    FROM mail_failure f WHERE f.mail_id = pg_temp.mid('failing');
  IF v_rows <> 1 OR v_error IS DISTINCT FROM 'relay timed out' THEN
    RAISE EXCEPTION 'the second failure left % rows, last error %, expected one row with relay timed out',
      v_rows, quote_literal(v_error);
  END IF;

  SELECT p.attempts INTO v_attempts
    FROM mail_pending p WHERE p.mail_id = pg_temp.mid('failing');
  IF v_attempts <> 2 THEN
    RAISE EXCEPTION 'the second failure left % attempts, expected 2', v_attempts;
  END IF;
END
$$;

-- A failure needs a waiting mail; a sent row has none.
WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('no-pending@example.com', 'notice', 'A notice')
  RETURNING id
)
INSERT INTO fixtures SELECT 'no-pending', id FROM m;

SELECT pg_temp.refused(
  format('INSERT INTO mail_failure (mail_id, last_error) VALUES (%s, %L)',
         pg_temp.mid('no-pending'), 'relay refused the connection'),
  '23503', 'mail_failure_mail_id_fkey');

-- Giving up is deleting the pending row: the body and the failure go, the
-- mail row stays.
DELETE FROM mail_pending WHERE mail_id = pg_temp.mid('failing');

DO $$
DECLARE
  pending integer;
  failures integer;
  mails integer;
BEGIN
  SELECT count(*) INTO pending FROM mail_pending WHERE mail_id = pg_temp.mid('failing');
  SELECT count(*) INTO failures FROM mail_failure WHERE mail_id = pg_temp.mid('failing');
  SELECT count(*) INTO mails FROM mail WHERE id = pg_temp.mid('failing');
  IF pending <> 0 OR failures <> 0 OR mails <> 1 THEN
    RAISE EXCEPTION 'giving up left % pending, % failures and % mail rows, expected 0, 0 and 1',
      pending, failures, mails;
  END IF;
END
$$;

-- Marking a waiting mail sent deletes its pending row in the same statement,
-- so the body and the failure are gone while the mail row stays.
WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('sent@example.com', 'email_change', 'Confirm your new address')
  RETURNING id
)
INSERT INTO fixtures SELECT 'sent', id FROM m;

INSERT INTO mail_pending (mail_id, body)
VALUES (pg_temp.mid('sent'), 'The body that must not survive sending');

INSERT INTO mail_failure (mail_id, last_error)
VALUES (pg_temp.mid('sent'), 'relay refused the connection');

INSERT INTO mail_sent (mail_id) VALUES (pg_temp.mid('sent'));

DO $$
DECLARE
  v_pending integer;
  v_failures integer;
  v_sent integer;
  v_mails integer;
  v_sent_at timestamptz;
BEGIN
  SELECT count(*) INTO v_pending FROM mail_pending WHERE mail_id = pg_temp.mid('sent');
  SELECT count(*) INTO v_failures FROM mail_failure WHERE mail_id = pg_temp.mid('sent');
  SELECT count(*) INTO v_sent FROM mail_sent WHERE mail_id = pg_temp.mid('sent');
  SELECT count(*) INTO v_mails FROM mail WHERE id = pg_temp.mid('sent');
  SELECT max(s.sent_at) INTO v_sent_at FROM mail_sent s WHERE s.mail_id = pg_temp.mid('sent');

  IF v_pending <> 0 OR v_failures <> 0 THEN
    RAISE EXCEPTION 'marking sent left % pending rows and % failure rows, expected none',
      v_pending, v_failures;
  END IF;
  IF v_sent <> 1 OR v_mails <> 1 THEN
    RAISE EXCEPTION 'marking sent left % sent rows and % mail rows, expected 1 and 1',
      v_sent, v_mails;
  END IF;
  IF v_sent_at IS NULL THEN
    RAISE EXCEPTION 'the sent row has no sent_at';
  END IF;
END
$$;

-- A mail is sent once, and a sent mail cannot become pending again.
SELECT pg_temp.refused(
  format('INSERT INTO mail_sent (mail_id) VALUES (%s)', pg_temp.mid('sent')),
  '23505', 'mail_sent_pkey');

SELECT pg_temp.refused(
  format('INSERT INTO mail_pending (mail_id, body) VALUES (%s, %L)',
         pg_temp.mid('sent'), 'A body for a sent mail'),
  '23514', 'mail_pending_not_sent');

-- A pending row cannot be rekeyed onto a sent mail either: the guard is on
-- UPDATE OF mail_id too, so it is not enough to refuse the INSERT.
WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('rekey@example.com', 'notice', 'A notice')
  RETURNING id
)
INSERT INTO fixtures SELECT 'rekey', id FROM m;

INSERT INTO mail_pending (mail_id, body)
VALUES (pg_temp.mid('rekey'), 'A body that is not sent yet');

SELECT pg_temp.refused(
  format('UPDATE mail_pending SET mail_id = %s WHERE mail_id = %s',
         pg_temp.mid('sent'), pg_temp.mid('rekey')),
  '23514', 'mail_pending_not_sent');

SELECT pg_temp.refused(
  format('INSERT INTO mail_failure (mail_id, last_error) VALUES (%s, %L)',
         pg_temp.mid('sent'), 'relay refused the connection'),
  '23503', 'mail_failure_mail_id_fkey');

SELECT pg_temp.refused(
  format('INSERT INTO mail_sent (mail_id) VALUES (%s)', pg_temp.mid('sent') + 100000),
  '23503', 'mail_sent_mail_id_fkey');

-- Deleting a mail cascades to its pending, failure and sent rows.
WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('cascade@example.com', 'notice', 'A notice')
  RETURNING id
)
INSERT INTO fixtures SELECT 'cascade', id FROM m;

INSERT INTO mail_pending (mail_id, body) VALUES (pg_temp.mid('cascade'), 'body');
INSERT INTO mail_failure (mail_id, last_error) VALUES (pg_temp.mid('cascade'), 'error');

WITH m AS (
  INSERT INTO mail (recipient, purpose, subject)
  VALUES ('cascade-sent@example.com', 'notice', 'A notice')
  RETURNING id
)
INSERT INTO fixtures SELECT 'cascade-sent', id FROM m;

INSERT INTO mail_pending (mail_id, body) VALUES (pg_temp.mid('cascade-sent'), 'body');
INSERT INTO mail_sent (mail_id) VALUES (pg_temp.mid('cascade-sent'));

DELETE FROM mail
 WHERE id IN (pg_temp.mid('cascade'), pg_temp.mid('cascade-sent'));

DO $$
DECLARE
  rows integer;
BEGIN
  SELECT count(*) INTO rows
    FROM mail_pending
   WHERE mail_id IN (pg_temp.mid('cascade'), pg_temp.mid('cascade-sent'));
  IF rows <> 0 THEN
    RAISE EXCEPTION 'deleting the mails left % pending rows', rows;
  END IF;

  SELECT count(*) INTO rows
    FROM mail_failure WHERE mail_id = pg_temp.mid('cascade');
  IF rows <> 0 THEN
    RAISE EXCEPTION 'deleting the mails left % failure rows', rows;
  END IF;

  SELECT count(*) INTO rows
    FROM mail_sent WHERE mail_id = pg_temp.mid('cascade-sent');
  IF rows <> 0 THEN
    RAISE EXCEPTION 'deleting the mails left % sent rows', rows;
  END IF;
END
$$;

-- The claim at scale: many waiting mails, and the claim still reads
-- mail_pending_next_attempt_at_idx in order, under LockRows, with no Sort and
-- no sequential scan anywhere: both mail_pending and mail hold 200 000 rows,
-- so a scan of either is a fallback the plan must not take.
--
-- The load runs with the outbox unlogged for this transaction only: the
-- Workspace's Postgres volume writes slowly, and this many logged rows would
-- spend minutes in WAL. ALTER TABLE is transactional, the rows, indexes and
-- plan are the ones the logged tables have, and ROLLBACK restores them.
ALTER TABLE mail_sent SET UNLOGGED;
ALTER TABLE mail_failure SET UNLOGGED;
ALTER TABLE mail_pending SET UNLOGGED;
ALTER TABLE mail SET UNLOGGED;

INSERT INTO mail (recipient, purpose, subject)
SELECT 'scale-' || g || '@example.com', 'notice', 'scale ' || g
  FROM generate_series(1, 200000) g;

INSERT INTO mail_pending (mail_id, body, next_attempt_at)
SELECT id, 'scale body',
       CASE WHEN id % 20000 = 0 THEN now() - interval '1 second'
            ELSE now() + interval '1 hour' + interval '1 second' * (id % 1000)
       END
  FROM mail
 WHERE recipient LIKE 'scale-%@example.com';

ANALYZE mail_pending;
ANALYZE mail;

DO $$
DECLARE
  plan json;
BEGIN
  EXECUTE 'EXPLAIN (FORMAT JSON)'
          ' SELECT p.mail_id, m.recipient, m.subject, p.body, p.attempts'
          '   FROM mail_pending p'
          '   JOIN mail m ON m.id = p.mail_id'
          '  WHERE p.next_attempt_at <= now()'
          '  ORDER BY p.next_attempt_at'
          '  LIMIT 10'
          '  FOR UPDATE OF p SKIP LOCKED' INTO plan;

  IF plan::text NOT LIKE '%"Node Type": "Index Scan"%' THEN
    RAISE EXCEPTION 'the claim at scale is not an Index Scan: %', plan::text;
  END IF;
  IF plan::text NOT LIKE '%mail_pending_next_attempt_at_idx%' THEN
    RAISE EXCEPTION 'the claim at scale did not use mail_pending_next_attempt_at_idx: %',
      plan::text;
  END IF;
  IF plan::text NOT LIKE '%"Node Type": "LockRows"%' THEN
    RAISE EXCEPTION 'the claim at scale is not under LockRows: %', plan::text;
  END IF;
  IF plan::text ~ '"Node Type": "Sort"' THEN
    RAISE EXCEPTION 'the claim at scale needed a Sort: %', plan::text;
  END IF;
  IF plan::text ~ '"Node Type": "Seq Scan"' THEN
    RAISE EXCEPTION 'the claim at scale scanned a table sequentially: %', plan::text;
  END IF;
END
$$;

ROLLBACK;
