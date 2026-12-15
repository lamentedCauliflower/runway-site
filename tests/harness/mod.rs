//! The `runway-site` end-to-end harness: a fresh database on devenv's Postgres
//! for each test. The HTTP tests serve the API in the test process; the tests
//! that prove a bad setting and SIGTERM run the real binary. A test asserts
//! only through HTTP.
//!
//! Every test file shares this module, so a later ticket adds a file instead of
//! editing another ticket's tests.

#![allow(
    dead_code,
    reason = "the harness module is compiled into several test binaries that each use a different subset"
)]

use std::process::{ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use reqwest::StatusCode;
use reqwest::header::{COOKIE, HeaderMap, HeaderValue, SET_COOKIE};
use runway_site::{AppState, Settings, SmtpTls};
use serde_json::json;
use sqlx::PgPool;
use sqlx::postgres::PgPoolOptions;
use tokio::net::TcpListener;
use tokio::process::{Child, Command};
use tokio::sync::oneshot;
use url::Url;

pub mod catalogue;
pub mod mail;

pub use catalogue::FakeCatalogue;

pub use mail::MailSink;

/// How long a start may take to answer before the test fails.
const READY_TIMEOUT: Duration = Duration::from_secs(120);

/// How long one request may take before the test fails.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// A fresh database on devenv's Postgres, and the URL the backend reaches it
/// by.
pub struct TestEnv {
    pub database_url: String,
}

pub async fn fresh_env() -> TestEnv {
    let base = base_database_url();
    let database = format!(
        "runway_site_test_{}_{}_{}",
        run_token(),
        std::process::id(),
        unique()
    );

    let mut admin = <sqlx::PgConnection as sqlx::Connection>::connect(&base)
        .await
        .expect("connect to devenv's Postgres (run the tests under devenv)");
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE {database}")))
        .execute(&mut admin)
        .await
        .expect("create a fresh database");
    drop(admin);

    let mut url = Url::parse(&base).expect("DATABASE_URL is a URL");
    url.set_path(&format!("/{database}"));
    TestEnv {
        database_url: url.to_string(),
    }
}

/// The migrated database's `_sqlx_migrations` rows, so a test can prove a
/// second start changed none of them.
pub async fn migration_state(env: &TestEnv) -> String {
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database");
    let state: String = sqlx::query_scalar(
        "SELECT coalesce(string_agg(
             version::text || '|' || description || '|' || installed_on::text
             || '|' || success::text || '|' || encode(checksum, 'hex'),
             ';' ORDER BY version
         ), '') FROM _sqlx_migrations",
    )
    .fetch_one(&pool)
    .await
    .expect("read _sqlx_migrations");
    pool.close().await;
    state
}

/// One HTTP client for the test binary: it pools connections and gives up on a
/// request that hangs, so a stuck server fails the test instead of wedging it.
pub fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .build()
            .expect("build the test HTTP client")
    })
}

fn base_database_url() -> String {
    // DATABASE_URL is devenv's, and the same URL the schema harness uses;
    // RUNWAY_SITE_DATABASE_URL is the fallback when only the backend's setting
    // is exported.
    std::env::var("DATABASE_URL")
        .or_else(|_| std::env::var("RUNWAY_SITE_DATABASE_URL"))
        .unwrap_or_else(|_| {
            panic!("DATABASE_URL is not set: run the end-to-end tests under devenv (`devenv test`)")
        })
}

fn unique() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    NEXT.fetch_add(1, Ordering::Relaxed) + 1
}

/// A token no other run picks: nanoseconds since the Unix epoch. devenv's
/// Postgres keeps every database a run gives it and process ids restart, so the
/// name needs this to stay new across runs.
fn run_token() -> u128 {
    static TOKEN: OnceLock<u128> = OnceLock::new();
    *TOKEN.get_or_init(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("the clock reads past the Unix epoch")
            .as_nanos()
    })
}

/// A free loopback port for one backend.
fn free_port() -> u16 {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).expect("a loopback port");
    listener.local_addr().expect("the port").port()
}

/// The binary with its settings and JSON logs, and nothing else: a test adds
/// the settings it cares about. It starts with a clean environment, so a
/// `RUNWAY_SITE_*` setting the runner exports cannot reach it.
fn command(env: &TestEnv) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_runway-site"));
    command
        .env_clear()
        .env("RUNWAY_SITE_DATABASE_URL", &env.database_url)
        .env("RUNWAY_SITE_LOG", "info");
    command
}

/// The API served in the test process, migrated at start on a fresh database,
/// with an SMTP sink for the mail it sends.
pub struct Api {
    pub base_url: String,
    mail: MailSink,
    state: Arc<AppState>,
    shutdown: Option<oneshot::Sender<()>>,
}

impl Api {
    /// Migrate the test's database, then serve the real router on a loopback
    /// port, sending mail to a sink the test reads.
    pub async fn start(env: &TestEnv) -> Self {
        Self::start_with(env, |_| {}).await
    }

    /// Like [`Api::start`], with a test adjusting the settings before it serves.
    pub async fn start_with(env: &TestEnv, configure: impl FnOnce(&mut Settings)) -> Self {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .connect(&env.database_url)
            .await
            .expect("open the test database");
        sqlx::migrate!()
            .run(&pool)
            .await
            .expect("apply the embedded migrations");

        let mail = MailSink::start().await;
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .expect("a loopback listener");
        let address = listener.local_addr().expect("the listener's address");
        let base_url = format!("http://{address}");
        let mut settings = Settings {
            listen: address,
            public_url: base_url.clone(),
            database_url: env.database_url.clone(),
            log: "info".to_string(),
            smtp_host: "127.0.0.1".to_string(),
            smtp_port: mail.port(),
            smtp_tls: SmtpTls::None,
            smtp_user: None,
            smtp_password_file: None,
            smtp_from: "runway-site <no-reply@runway.test>".to_string(),
            // Cheap on purpose: `cargo test` builds unoptimised, and the
            // production cost (`Settings::from_env`'s default) takes seconds
            // per hash, which parallel tests multiply past `REQUEST_TIMEOUT`.
            // What these tests prove is the account behaviour, not the cost.
            argon2_memory_kib: 8 * 1024,
            argon2_iterations: 1,
            argon2_parallelism: 1,
            argon2_concurrency: 4,
            session_lifetime_seconds: 30 * 24 * 60 * 60,
            housekeeping_interval_seconds: 60 * 60,
            unverified_user_lifetime_seconds: 7 * 24 * 60 * 60,
            sent_mail_retention_seconds: 7 * 24 * 60 * 60,
            catalogue_url: "http://127.0.0.1:1".to_string(),
            rendition_origin: None,
            catalogue_key_file: None,
            catalogue_timeout_ms: 500,
            // Loopback is trusted so a test can pick the client IP with
            // `X-Forwarded-For`; the limits are high so only a test that sets
            // them low meets one.
            trusted_proxies: vec![std::net::IpAddr::from([127, 0, 0, 1])],
            rate_limit_ip_requests: 1_000,
            rate_limit_ip_seconds: 60,
            rate_limit_address_requests: 1_000,
            rate_limit_address_seconds: 60,
            sign_in_free_failures: 5,
            sign_in_delay_ms: 1_000,
            sign_in_max_delay_seconds: 900,
        };
        configure(&mut settings);
        let state = Arc::new(AppState::start(pool, settings).expect("the backend starts"));
        let (shutdown, stopped) = oneshot::channel();
        let serving = Arc::clone(&state);
        tokio::spawn(async move {
            axum::serve(
                listener,
                runway_site::router(serving)
                    .into_make_service_with_connect_info::<std::net::SocketAddr>(),
            )
            .with_graceful_shutdown(async move {
                let _ = stopped.await;
            })
            .await
            .expect("serve the API");
        });
        Self {
            base_url,
            mail,
            state,
            shutdown: Some(shutdown),
        }
    }

    pub fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base_url)
    }

    /// The sink this API's mail goes to.
    pub fn mail(&self) -> &MailSink {
        &self.mail
    }
}

impl Drop for Api {
    fn drop(&mut self) {
        // The server stops gracefully; the test end does not wait for it.
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
    }
}

/// The real binary, for the tests that prove start-up and stop behaviour.
pub struct Process {
    child: Child,
}

impl Process {
    /// Start the binary and wait until it answers its `OpenAPI` document.
    pub async fn start(env: &TestEnv) -> Self {
        let port = free_port();
        let base_url = format!("http://127.0.0.1:{port}");
        let mut command = command(env);
        command
            .env("RUNWAY_SITE_LISTEN", format!("127.0.0.1:{port}"))
            .env("RUNWAY_SITE_PUBLIC_URL", &base_url)
            .stdout(Stdio::null())
            .stderr(Stdio::inherit());
        let mut child = command.spawn().expect("the runway-site binary starts");

        let deadline = Instant::now() + READY_TIMEOUT;
        loop {
            if let Some(status) = child.try_wait().expect("the runway-site status") {
                panic!("runway-site exited before it answered: {status}");
            }
            let ready = client()
                .get(format!("{base_url}/api/openapi.json"))
                .send()
                .await
                .is_ok_and(|response| response.status() == StatusCode::OK);
            if ready {
                return Self { child };
            }
            assert!(
                Instant::now() < deadline,
                "runway-site never answered on {base_url}"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    /// Stop with SIGTERM, which must exit 0.
    pub async fn sigterm(mut self) -> ExitStatus {
        let pid = self.child.id().expect("runway-site has a pid");
        Command::new("kill")
            .arg("-TERM")
            .arg(pid.to_string())
            .status()
            .await
            .expect("send SIGTERM to runway-site");
        tokio::time::timeout(READY_TIMEOUT, self.child.wait())
            .await
            .expect("runway-site stops on SIGTERM")
            .expect("runway-site exits")
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.child.start_kill();
    }
}

/// Run the binary once with `args` and return what it wrote, for a command that
/// prints and exits rather than serving.
pub async fn run_command(env: &TestEnv, args: &[&str]) -> std::process::Output {
    let mut command = command(env);
    command
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    tokio::time::timeout(READY_TIMEOUT, command.output())
        .await
        .expect("the command exits")
        .expect("the runway-site command runs")
}

/// Run the binary once and return what it wrote, for a start that is expected
/// to fail before it serves.
pub async fn start_output(env: &TestEnv, envs: &[(&str, &str)]) -> std::process::Output {
    let port = free_port();
    let base_url = format!("http://127.0.0.1:{port}");
    let mut command = command(env);
    command
        .env("RUNWAY_SITE_LISTEN", format!("127.0.0.1:{port}"))
        .env("RUNWAY_SITE_PUBLIC_URL", &base_url)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (name, value) in envs {
        command.env(name, value);
    }
    let child = command.spawn().expect("the runway-site binary starts");
    tokio::time::timeout(READY_TIMEOUT, child.wait_with_output())
        .await
        .expect("runway-site exits before it serves")
        .expect("runway-site's output")
}

/// A User who has signed up, followed the verification link and signed in, with
/// the client that carries their session cookie.
pub struct SignedInUser {
    pub client: reqwest::Client,
    pub email: String,
    pub display_name: String,
    pub password: String,
    /// The raw `Set-Cookie` header of the sign-in.
    pub set_cookie: String,
}

/// Signs up, verifies and signs in a User, for the tests of signed-in paths.
pub async fn sign_up_verify_sign_in(
    api: &Api,
    email: &str,
    display_name: &str,
    password: &str,
) -> SignedInUser {
    let response = client()
        .post(api.url("/api/sign-up"))
        .json(&json!({
            "email": email,
            "display_name": display_name,
            "password": password,
        }))
        .send()
        .await
        .expect("POST /api/sign-up");
    assert_eq!(response.status(), StatusCode::ACCEPTED, "sign-up {email}");

    let mail = api
        .mail()
        .wait_for(email, std::time::Duration::from_secs(10))
        .await;
    let token = mail::link_token(&mail.body);
    let response = client()
        .post(api.url("/api/verify-email"))
        .json(&json!({ "token": token }))
        .send()
        .await
        .expect("POST /api/verify-email");
    assert_eq!(response.status(), StatusCode::OK, "verify {email}");

    let response = client()
        .post(api.url("/api/sign-in"))
        .json(&json!({ "email": email, "password": password }))
        .send()
        .await
        .expect("POST /api/sign-in");
    assert_eq!(response.status(), StatusCode::OK, "sign in {email}");
    let set_cookie = response
        .headers()
        .get(SET_COOKIE)
        .expect("the sign-in sets the session cookie")
        .to_str()
        .expect("the cookie is text")
        .to_string();
    let cookie = set_cookie
        .split(';')
        .next()
        .expect("the cookie's name and value")
        .to_string();

    let mut headers = HeaderMap::new();
    headers.insert(
        COOKIE,
        HeaderValue::from_str(&cookie).expect("a cookie header"),
    );
    let client = reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .default_headers(headers)
        .build()
        .expect("build the signed-in HTTP client");

    SignedInUser {
        client,
        email: email.to_string(),
        display_name: display_name.to_string(),
        password: password.to_string(),
        set_cookie,
    }
}

/// A fresh User, signed up, verified and signed in.
pub async fn signed_in_user(api: &Api) -> SignedInUser {
    static NEXT_USER: AtomicU64 = AtomicU64::new(0);
    let number = NEXT_USER.fetch_add(1, Ordering::Relaxed) + 1;
    sign_up_verify_sign_in(
        api,
        &format!("user-{number}@example.com"),
        "Ada",
        "correct horse battery staple",
    )
    .await
}

/// The API served in the test process, pointed at the fake Catalogue API with
/// its key file and a short timeout, so a hung stub is a 504 quickly.
pub async fn api_with_catalogue(env: &TestEnv, catalogue: &FakeCatalogue) -> Api {
    let key_file = catalogue.key_file();
    Api::start_with(env, |settings| {
        settings.catalogue_url.clone_from(&catalogue.base_url);
        settings.catalogue_key_file = Some(key_file);
        settings.catalogue_timeout_ms = 200;
    })
    .await
}

/// A pool on the test's own database, for seeding the rows a test's marks need.
pub async fn pool(env: &TestEnv) -> PgPool {
    PgPoolOptions::new()
        .max_connections(1)
        .connect(&env.database_url)
        .await
        .expect("open the test database")
}

/// The User's id, to seed their Likes and Saves.
pub async fn user_id(pool: &PgPool, email: &str) -> i64 {
    sqlx::query_scalar("SELECT id FROM site_user WHERE email = $1")
        .bind(email)
        .fetch_one(pool)
        .await
        .expect("the User's id")
}

/// Seeds a Like of the Image, so a test can prove the mark.
pub async fn like(pool: &PgPool, user: i64, image: i64) {
    sqlx::query("INSERT INTO image_like (user_id, image_id) VALUES ($1, $2)")
        .bind(user)
        .bind(image)
        .execute(pool)
        .await
        .expect("seed a Like");
}

/// Seeds a Save of the Image on the Board, so a test can prove the marks.
pub async fn save(pool: &PgPool, board: i64, image: i64) {
    sqlx::query("INSERT INTO save (board_id, image_id) VALUES ($1, $2)")
        .bind(board)
        .bind(image)
        .execute(pool)
        .await
        .expect("seed a Save");
}

/// Seeds a Board and answers its id, so a test can prove the marks.
pub async fn board(pool: &PgPool, user: i64, name: &str) -> i64 {
    sqlx::query_scalar("INSERT INTO board (user_id, name) VALUES ($1, $2) RETURNING id")
        .bind(user)
        .bind(name)
        .fetch_one(pool)
        .await
        .expect("seed a Board")
}
