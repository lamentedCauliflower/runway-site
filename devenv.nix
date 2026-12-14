{
  config,
  inputs,
  lib,
  pkgs,
  ...
}:
let
  database = "runway_site";
  runwayDatabase = "runway";

  # Postgres listens on a Unix socket and exports where it is, so nothing
  # below repeats its socket path or port.
  databaseUrl = "postgres:///${database}?host=${config.env.PGHOST}&port=${toString config.env.PGPORT}&user=${database}";
  runwayDatabaseUrl = "postgres:///${runwayDatabase}?host=${config.env.PGHOST}&port=${toString config.env.PGPORT}&user=${runwayDatabase}";

  # runway-api comes from runway's own flake, the same version its schema is.
  runway = inputs.runway.packages.${pkgs.stdenv.hostPlatform.system}.runway;
  runwayMigrations = "${inputs.runway}/migrations";

  # Each base port is named once: `ports.*.allocate` takes the first free port
  # from it, and `env` below defaults to it.
  apiPortBase = 8080;
  adminPortBase = 8081;
  sitePortBase = 8082;

  apiPort = config.processes."runway-api".ports.api.value;
  adminPort = config.processes."runway-api".ports.admin.value;
  sitePort = config.processes.site.ports.http.value;

  # Whether the sample catalogue loads: unless the crawl is opted in, and
  # always under `devenv test`, which starts no Worker.
  loadSampleCatalogue = !config.runway.crawlFirstView || config.devenv.isTesting;

  # Mailpit's ports, as devenv allocated them: the first free one from its
  # defaults, which is not the default when something else holds it.
  mailpitSmtpPort = config.processes.mailpit.ports.smtp.value;
  # The host it listens on, as the service declares it.
  mailpitSmtpHost = lib.head (lib.splitString ":" config.services.mailpit.smtpListenAddress);
  mailpitUiPort = config.processes.mailpit.ports.ui.value;

  # The site's Declared Client and its key: fixed, documented dev values
  # (runway's ADR 0013), not secrets, so the store may hold them.
  devClientKey = "cnVud2F5LXNpdGUtZGV2LWtleS0wMTIzNDU2Nzg5YWI";
  # The dev Admin, which the browser tests use to Hide an Image: a fixed value,
  # not a secret, as runway's own devenv declares it.
  devAdminPassword = "runway-dev-password";
  devDeclared = (pkgs.formats.json { }).generate "runway-declared-dev.json" {
    admins.dev.passwordCredential = "admin-password.dev";
    clients.runway-site.keyCredentials = [ "client-key.runway-site.0" ];
  };
  devCredentials = pkgs.runCommand "runway-dev-credentials" { } ''
    mkdir -p $out
    printf '%s' ${lib.escapeShellArg devClientKey} > $out/client-key.runway-site.0
    printf '%s' ${lib.escapeShellArg devAdminPassword} > $out/admin-password.dev
  '';

  inherit (pkgs)
    deadnix
    nixfmt
    statix
    ;
in
{
  options.runway.crawlFirstView = lib.mkEnableOption "crawling firstVIEW with runway's Worker and a 2 GB Storage Budget instead of the sample catalogue";

  config = {
    languages.rust.enable = true;

    packages = [
      deadnix
      nixfmt
      pkgs.awscli2
      pkgs.biome
      pkgs.curl
      pkgs.playwright-test
      pkgs.postgresql_18
      pkgs.sqlx-cli
      pkgs.typescript
      statix
    ];

    # The UI's toolchain comes from nixpkgs: no package.json, no node_modules.
    # `playwright-test` and its browsers are the same version, and the browser
    # suite runs Firefox only (the session cookie is `__Host-` and `Secure`).
    # `tsconfig.json` reads Playwright's types through the link made below.
    enterShell = ''
      ln -sfn ${pkgs.playwright-test}/lib/node_modules .playwright-modules
    '';

    services = {
      postgres = {
        enable = true;
        package = pkgs.postgresql_18;
        # A plain role owns each database and may create databases, so the URLs
        # name them instead of whatever user the shell runs as.
        initialDatabases = [
          {
            name = database;
            user = database;
          }
          {
            name = runwayDatabase;
            user = runwayDatabase;
          }
        ];
        initialScript = ''
          ALTER ROLE ${database} CREATEDB;
          ALTER ROLE ${runwayDatabase} CREATEDB;
        '';
      };

      # The catalogue's storage, shared by runway-api, the Worker and the
      # sample catalogue.
      rustfs.enable = true;

      # The site's mail.
      mailpit.enable = true;
    };

    # `PGUSER` stays out of `env`: the Postgres service starts with the shell's
    # environment and sets up its roles as the shell's user, so a `PGUSER` here
    # would make that setup connect as a role that does not exist yet.
    env = {
      DATABASE_URL = databaseUrl;
      RUNWAY_SITE_DATABASE_URL = databaseUrl;
      RUNWAY_DATABASE_URL = runwayDatabaseUrl;

      RUNWAY_S3_ENDPOINT = "http://${config.env.RUSTFS_ADDRESS}";
      RUNWAY_S3_ACCESS_KEY_ID = config.env.RUSTFS_ACCESS_KEY;
      RUNWAY_S3_SECRET_ACCESS_KEY = config.env.RUSTFS_SECRET_KEY;

      # The base ports; each process below overrides these with the port devenv
      # allocated to it.
      RUNWAY_SITE_LISTEN = "127.0.0.1:${toString sitePortBase}";
      RUNWAY_SITE_PUBLIC_URL = "http://localhost:${toString sitePortBase}";
      RUNWAY_SITE_CATALOGUE_URL = "http://127.0.0.1:${toString apiPortBase}";
      RUNWAY_SITE_CATALOGUE_KEY_FILE = "${devCredentials}/client-key.runway-site.0";
      RUNWAY_SITE_SMTP_HOST = mailpitSmtpHost;
      RUNWAY_SITE_SMTP_PORT = toString mailpitSmtpPort;
      RUNWAY_SITE_SMTP_TLS = "none";

      PLAYWRIGHT_BROWSERS_PATH = "${pkgs.playwright-driver.browsers}";
      PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";
    };

    # Nothing crawls firstVIEW unless opted in, and never under `devenv test`,
    # which starts `runway-api`, the sample catalogue and the site, which the
    # browser suite drives, but no Worker.
    processes = {
      "runway-api" = {
        exec = "exec ${lib.getExe' runway "runway-api"}";
        ports.api.allocate = apiPortBase;
        ports.admin.allocate = adminPortBase;
        env = {
          DATABASE_URL = runwayDatabaseUrl;
          RUNWAY_API_LISTEN = "127.0.0.1:${toString apiPort}";
          RUNWAY_ADMIN_LISTEN = "127.0.0.1:${toString adminPort}";
          RUNWAY_API_PUBLIC_URL = "http://127.0.0.1:${toString apiPort}";
          RUNWAY_API_DECLARED_FILE = "${devDeclared}";
          CREDENTIALS_DIRECTORY = "${devCredentials}";
        };
        after = [
          "devenv:processes:postgres"
          "devenv:processes:rustfs"
        ];
        ready.http.get = {
          host = "127.0.0.1";
          port = apiPort;
          path = "/v1/openapi.json";
        };
      };

      site = {
        exec = "exec cargo run --bin runway-site";
        ports.http.allocate = sitePortBase;
        env = {
          RUNWAY_SITE_LISTEN = "127.0.0.1:${toString sitePort}";
          RUNWAY_SITE_PUBLIC_URL = "http://localhost:${toString sitePort}";
          RUNWAY_SITE_CATALOGUE_URL = "http://127.0.0.1:${toString apiPort}";
          # A dev database on a slow disk can answer the Feed in seconds.
          RUNWAY_SITE_CATALOGUE_TIMEOUT_MS = "30000";
        }
        // lib.optionalAttrs config.devenv.isTesting {
          # The browser suite signs in far more than 20 times a minute from
          # one address. The per-address limits stay, so each test has an
          # address of its own and the 429 test repeats one.
          RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS = "100000";
          # A debug build hashes slowly, and every test signs up and in: cheap
          # Argon2 costs keep the suite fast. Nothing here is a real password.
          RUNWAY_SITE_ARGON2_MEMORY_KIB = "8192";
          RUNWAY_SITE_ARGON2_ITERATIONS = "1";
          RUNWAY_SITE_ARGON2_PARALLELISM = "1";
        };
        after = [
          "devenv:processes:postgres"
          "devenv:processes:mailpit"
        ]
        ++ lib.optional loadSampleCatalogue "runway:sample-catalogue";
      };
    }
    // lib.optionalAttrs (config.runway.crawlFirstView && !config.devenv.isTesting) {
      "runway-worker" = {
        exec = "exec ${lib.getExe' runway "runway-worker"}";
        env = {
          DATABASE_URL = runwayDatabaseUrl;
          RUNWAY_STORAGE_BUDGET = "2GB";
        };
        after = [
          "devenv:processes:postgres"
          "devenv:processes:rustfs"
        ];
      };
    };

    # The loader runs once per start and does nothing when the sample Source is
    # already there. `#40`'s VM test runs the same flake app. `devenv up` skips
    # it when the crawl is opted in; `devenv test` always runs it, because the
    # browser suite needs the sample Images and no Worker runs under it.
    tasks = lib.optionalAttrs loadSampleCatalogue {
      "runway:sample-catalogue" = {
        exec = "DATABASE_URL=\"$RUNWAY_DATABASE_URL\" ./scripts/sample-catalogue.sh";
        after = [ "devenv:processes:runway-api" ];
      };
    };

    enterTest = ''
      export CARGO_BUILD_WARNINGS=deny
      cargo fmt --check
      cargo clippy --all-targets --all-features
      RUSTDOCFLAGS="-D warnings" cargo doc --no-deps
      cargo test --all-features

      tsc --noEmit
      biome ci --error-on-warnings

      # The site compiles in its process, which `cargo test` above already
      # built, so it is up soon; wait for it before the browser suite.
      curl --silent --show-error --fail --retry 120 --retry-delay 2 --retry-all-errors \
        --output /dev/null "http://127.0.0.1:${toString sitePort}/api/openapi.json"
      export RUNWAY_SITE_TEST_URL="http://localhost:${toString sitePort}"
      export RUNWAY_ADMIN_TEST_URL="http://127.0.0.1:${toString adminPort}"
      export MAILPIT_TEST_URL="http://127.0.0.1:${toString mailpitUiPort}"
      export RUNWAY_ADMIN_TEST_PASSWORD=${lib.escapeShellArg devAdminPassword}
      playwright test

      nix run .#schema-test
      RUNWAY_MIGRATIONS=${lib.escapeShellArg runwayMigrations} nix run .#sample-catalogue-test
      nix fmt -- --ci
      statix check .
      deadnix --fail .
      nix flake check
    '';
  };
}
