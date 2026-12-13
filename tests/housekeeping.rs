//! The housekeeping pass: stale Users, sessions, links and sent mail.

mod harness;

use std::time::Duration;

use harness::{TestEnv, fresh_env};
use runway_site::housekeeping::{Retention, sweep};
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;

const DAY: i64 = 24 * 60 * 60;

/// The retentions the tests share: a week for both, as the defaults are.
const WEEK: Retention = Retention {
    unverified_user: Duration::from_hours(7 * 24),
    sent_mail: Duration::from_hours(7 * 24),
};

// A hash the argon2id_phc domain accepts; no password is verified here.
const HASH: &str =
    "$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA$VHVtYmxlU3RvbmVWZXJ5U2VjcmV0";

async fn pool(env: &TestEnv) -> PgPool {
    let pool = PgPoolOptions::new()
        .max_connections(5)
        .connect(&env.database_url)
        .await
        .expect("open the test database");
    sqlx::migrate!()
        .run(&pool)
        .await
        .expect("apply the migrations");
    pool
}

async fn insert_user(pool: &PgPool, email: &str, age: i64) -> i64 {
    sqlx::query_scalar(
        "INSERT INTO site_user (email, display_name, password_hash, signed_up_at)
         VALUES ($1, 'Ada', $2, now() - $3 * interval '1 second')
         RETURNING id",
    )
    .bind(email)
    .bind(HASH)
    .bind(age)
    .fetch_one(pool)
    .await
    .expect("insert a User")
}

async fn verify(pool: &PgPool, user: i64) {
    sqlx::query("INSERT INTO site_user_verified (user_id) VALUES ($1)")
        .bind(user)
        .execute(pool)
        .await
        .expect("verify the User");
}

async fn emails(pool: &PgPool) -> Vec<String> {
    sqlx::query_scalar("SELECT email::text FROM site_user ORDER BY email")
        .fetch_all(pool)
        .await
        .expect("list the Users")
}

#[tokio::test]
async fn unverified_users_past_seven_days_are_deleted_but_younger_and_verified_are_kept() {
    let env = fresh_env().await;
    let pool = pool(&env).await;

    insert_user(&pool, "old@example.com", 8 * DAY).await;
    insert_user(&pool, "young@example.com", 6 * DAY).await;
    let verified = insert_user(&pool, "verified@example.com", 30 * DAY).await;
    verify(&pool, verified).await;

    let deleted = sweep(&pool, WEEK).await.expect("a pass");

    assert_eq!(deleted.users, 1);
    assert_eq!(
        emails(&pool).await,
        vec!["verified@example.com", "young@example.com"]
    );
}

#[tokio::test]
async fn expired_sessions_and_links_are_deleted_and_live_ones_kept() {
    let env = fresh_env().await;
    let pool = pool(&env).await;

    let live_session_user = insert_user(&pool, "session@example.com", 0).await;
    verify(&pool, live_session_user).await;
    sqlx::query(
        "INSERT INTO site_session (token_hash, user_id, started_at, expires_at)
         VALUES (decode(repeat('01', 32), 'hex'), $1,
                 now() - interval '2 hours', now() + interval '1 hour'),
                (decode(repeat('02', 32), 'hex'), $1,
                 now() - interval '2 hours', now() - interval '1 hour')",
    )
    .bind(live_session_user)
    .execute(&pool)
    .await
    .expect("insert sessions");

    let live_verification = insert_user(&pool, "verify-live@example.com", 0).await;
    let expired_verification = insert_user(&pool, "verify-expired@example.com", 0).await;

    let reset_live = insert_user(&pool, "reset-live@example.com", 0).await;
    verify(&pool, reset_live).await;
    let reset_expired = insert_user(&pool, "reset-expired@example.com", 0).await;
    verify(&pool, reset_expired).await;

    let change_live = insert_user(&pool, "change-live@example.com", 0).await;
    verify(&pool, change_live).await;
    let change_expired = insert_user(&pool, "change-expired@example.com", 0).await;
    verify(&pool, change_expired).await;

    // Live links end inside their purpose's lifetime; expired ones began and
    // ended in the past.
    for (table, user, live) in [
        ("email_verification_link", live_verification, true),
        ("email_verification_link", expired_verification, false),
        ("password_reset_link", reset_live, true),
        ("password_reset_link", reset_expired, false),
        ("email_change_link", change_live, true),
        ("email_change_link", change_expired, false),
    ] {
        let (created, expires) = if live {
            (
                "now() - interval '1 minute'",
                "now() + interval '30 minutes'",
            )
        } else {
            ("now() - interval '2 hours'", "now() - interval '1 hour'")
        };
        // The User's id padded to 64 hex digits is the link's 32-byte token.
        let token = "decode(lpad(to_hex($1::bigint), 64, '0'), 'hex')";
        if table == "email_change_link" {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT INTO {table} (token_hash, user_id, new_email, created_at, expires_at)
                 VALUES ({token}, $1, $2, {created}, {expires})"
            )))
            .bind(user)
            .bind(format!("new-{user}@example.com"))
            .execute(&pool)
            .await
            .expect("insert an email change link");
        } else {
            sqlx::query(sqlx::AssertSqlSafe(format!(
                "INSERT INTO {table} (token_hash, user_id, created_at, expires_at)
                 VALUES ({token}, $1, {created}, {expires})"
            )))
            .bind(user)
            .execute(&pool)
            .await
            .expect("insert a link");
        }
    }

    let deleted = sweep(&pool, WEEK).await.expect("a pass");

    assert_eq!(deleted.sessions, 1);
    assert_eq!(deleted.links, 3);
    let sessions: i64 = sqlx::query_scalar("SELECT count(*) FROM site_session")
        .fetch_one(&pool)
        .await
        .expect("count sessions");
    assert_eq!(sessions, 1);
    for table in [
        "email_verification_link",
        "password_reset_link",
        "email_change_link",
    ] {
        let live: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
                .fetch_one(&pool)
                .await
                .expect("count links");
        assert_eq!(live, 1, "{table}");
    }
}

#[tokio::test]
async fn old_sent_mail_is_deleted_while_pending_and_recent_mail_are_kept() {
    let env = fresh_env().await;
    let pool = pool(&env).await;

    // A User 5 days old is kept by the 7-day User lifetime, and the sent mail
    // below is deleted by the 3-day retention: a swap of the two fails both.
    insert_user(&pool, "five-days@example.com", 5 * DAY).await;

    let old: i64 = sqlx::query_scalar(
        "INSERT INTO mail (recipient, purpose, subject, created_at)
         VALUES ('old@example.com', 'notice', 'old', now() - interval '10 days')
         RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .expect("insert old mail");
    sqlx::query("INSERT INTO mail_sent (mail_id, sent_at) VALUES ($1, now() - interval '4 days')")
        .bind(old)
        .execute(&pool)
        .await
        .expect("mark the old mail sent");

    let recent: i64 = sqlx::query_scalar(
        "INSERT INTO mail (recipient, purpose, subject)
         VALUES ('recent@example.com', 'notice', 'recent')
         RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .expect("insert recent mail");
    sqlx::query("INSERT INTO mail_sent (mail_id) VALUES ($1)")
        .bind(recent)
        .execute(&pool)
        .await
        .expect("mark the recent mail sent");

    let pending: i64 = sqlx::query_scalar(
        "INSERT INTO mail (recipient, purpose, subject, created_at)
         VALUES ('pending@example.com', 'verification', 'pending', now() - interval '30 days')
         RETURNING id",
    )
    .fetch_one(&pool)
    .await
    .expect("insert pending mail");
    sqlx::query("INSERT INTO mail_pending (mail_id, body) VALUES ($1, 'a link')")
        .bind(pending)
        .execute(&pool)
        .await
        .expect("leave the mail pending");

    let deleted = sweep(
        &pool,
        Retention {
            unverified_user: WEEK.unverified_user,
            sent_mail: Duration::from_hours(3 * 24),
        },
    )
    .await
    .expect("a pass");

    assert_eq!(deleted.users, 0);
    assert!(
        emails(&pool)
            .await
            .contains(&"five-days@example.com".to_string())
    );
    assert_eq!(deleted.mail, 1);
    let remaining: Vec<i64> = sqlx::query_scalar("SELECT id FROM mail ORDER BY id")
        .fetch_all(&pool)
        .await
        .expect("list the mail");
    assert_eq!(remaining, vec![recent, pending]);
}
