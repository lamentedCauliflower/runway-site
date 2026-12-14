# The NixOS module: the site's backend as a hardened systemd service, with, on
# the same host by default, a `runway_site` database on Postgres 18 taken from
# the Postgres runway's module may already run. The reverse proxy that
# terminates TLS is the host's, not this module's.
#
# runway declares the site's Client and gives it a key; that key file is the
# one `catalogue.keyFile` names:
#
#   services.runway.clients.runway-site.keyFiles = [ "/run/keys/runway-site-key" ];
#   services.runway-site.catalogue.keyFile = "/run/keys/runway-site-key";
{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.services.runway-site;

  databaseName = "runway_site";

  localDatabase = cfg.database.createLocally;

  # A secret's file: an absolute path given as a string, never a path literal,
  # which the store would copy where every Run can read it.
  secretPath = path: lib.hasPrefix "/" path && !lib.hasPrefix "/nix/store/" path;

  # Locally both connect over Postgres's Unix socket with peer authentication,
  # as the OS user `runway_site`: no password, no secret.
  databaseEnvironment = lib.optionalAttrs localDatabase {
    RUNWAY_SITE_DATABASE_URL = "postgres:///${databaseName}?host=/run/postgresql&user=${databaseName}";
  };

  # The credentials the unit takes from the Operator's files. Their values
  # never enter the Nix store.
  credentials =
    lib.optional (cfg.catalogue.keyFile != null) "catalogue-key:${cfg.catalogue.keyFile}"
    ++ lib.optional (cfg.smtp.passwordFile != null) "smtp-password:${cfg.smtp.passwordFile}"
    ++ lib.optional (
      !localDatabase && cfg.database.urlFile != null
    ) "database-url:${cfg.database.urlFile}";

  # The backend reads its secrets from the files its `*_FILE` settings name.
  # systemd hands those over in `$CREDENTIALS_DIRECTORY`, which exists only at
  # run time, so this wrapper fills the settings in and execs the binary. It
  # holds no secret.
  start = pkgs.writeShellApplication {
    name = "runway-site-start";
    runtimeInputs = [ pkgs.coreutils ];
    text = ''
      ${lib.optionalString (cfg.catalogue.keyFile != null) ''
        export RUNWAY_SITE_CATALOGUE_KEY_FILE="$CREDENTIALS_DIRECTORY/catalogue-key"
      ''}
      ${lib.optionalString (cfg.smtp.passwordFile != null) ''
        export RUNWAY_SITE_SMTP_PASSWORD_FILE="$CREDENTIALS_DIRECTORY/smtp-password"
      ''}
      ${lib.optionalString (!localDatabase) ''
        export RUNWAY_SITE_DATABASE_URL
        RUNWAY_SITE_DATABASE_URL="$(cat "$CREDENTIALS_DIRECTORY/database-url")"
      ''}
      exec ${lib.getExe cfg.package} "$@"
    '';
  };

  # The settings that are not a secret, as the binary reads them from its
  # environment. The `*_FILE` settings are the wrapper's.
  environment = {
    RUNWAY_SITE_LISTEN = cfg.listen;
    RUNWAY_SITE_PUBLIC_URL = cfg.publicUrl;
    RUNWAY_SITE_LOG = cfg.log;
    RUNWAY_SITE_SMTP_HOST = cfg.smtp.host;
    RUNWAY_SITE_SMTP_PORT = toString cfg.smtp.port;
    RUNWAY_SITE_SMTP_TLS = cfg.smtp.tls;
    RUNWAY_SITE_SMTP_FROM = cfg.smtp.from;
    RUNWAY_SITE_ARGON2_MEMORY_KIB = toString cfg.argon2.memoryKib;
    RUNWAY_SITE_ARGON2_ITERATIONS = toString cfg.argon2.iterations;
    RUNWAY_SITE_ARGON2_PARALLELISM = toString cfg.argon2.parallelism;
    RUNWAY_SITE_ARGON2_CONCURRENCY = toString cfg.argon2.concurrency;
    RUNWAY_SITE_SESSION_LIFETIME_SECONDS = toString cfg.sessionLifetimeSeconds;
    RUNWAY_SITE_HOUSEKEEPING_INTERVAL_SECONDS = toString cfg.housekeepingIntervalSeconds;
    RUNWAY_SITE_UNVERIFIED_USER_LIFETIME_SECONDS = toString cfg.unverifiedUserLifetimeSeconds;
    RUNWAY_SITE_SENT_MAIL_RETENTION_SECONDS = toString cfg.sentMailRetentionSeconds;
    RUNWAY_SITE_CATALOGUE_URL = cfg.catalogue.url;
    RUNWAY_SITE_CATALOGUE_TIMEOUT_MS = toString cfg.catalogue.timeoutMs;
    RUNWAY_SITE_TRUSTED_PROXIES = lib.concatStringsSep "," cfg.trustedProxies;
    RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS = toString cfg.rateLimit.ipRequests;
    RUNWAY_SITE_RATE_LIMIT_IP_SECONDS = toString cfg.rateLimit.ipSeconds;
    RUNWAY_SITE_RATE_LIMIT_ADDRESS_REQUESTS = toString cfg.rateLimit.addressRequests;
    RUNWAY_SITE_RATE_LIMIT_ADDRESS_SECONDS = toString cfg.rateLimit.addressSeconds;
    RUNWAY_SITE_SIGN_IN_FREE_FAILURES = toString cfg.signIn.freeFailures;
    RUNWAY_SITE_SIGN_IN_DELAY_MS = toString cfg.signIn.delayMs;
    RUNWAY_SITE_SIGN_IN_MAX_DELAY_SECONDS = toString cfg.signIn.maxDelaySeconds;
  }
  // lib.optionalAttrs (cfg.smtp.user != null) {
    RUNWAY_SITE_SMTP_USER = cfg.smtp.user;
  }
  // lib.optionalAttrs (cfg.catalogue.renditionOrigin != null) {
    RUNWAY_SITE_RENDITION_ORIGIN = cfg.catalogue.renditionOrigin;
  };

  # The hardening shared with runway's services: no capability, no writing
  # outside its state, no access to the Operator's home or the store's secrets.
  hardening = {
    NoNewPrivileges = true;
    ProtectSystem = "strict";
    ProtectHome = true;
    PrivateTmp = true;
    PrivateDevices = true;
    ProtectClock = true;
    ProtectKernelTunables = true;
    ProtectKernelModules = true;
    ProtectControlGroups = true;
    RestrictSUIDSGID = true;
    RestrictRealtime = true;
    LockPersonality = true;
    RestrictNamespaces = true;
  };
in
{
  options.services.runway-site = {
    enable = lib.mkEnableOption "the runway-site backend as a hardened systemd service";

    package = lib.mkOption {
      type = lib.types.package;
      default = self.packages.${pkgs.stdenv.hostPlatform.system}.runway-site;
      defaultText = lib.literalExpression "runway-site.packages.\${system}.runway-site";
      description = "The runway-site package.";
    };

    listen = lib.mkOption {
      type = lib.types.str;
      default = "127.0.0.1:8082";
      description = ''
        `RUNWAY_SITE_LISTEN`: `host:port` the API listens on. The module,
        unlike the binary, listens on loopback only by default, and on 8082
        because runway-api takes 8080 and its Admin Console 8081; no option
        opens the firewall.
      '';
      example = "0.0.0.0:8082";
    };

    publicUrl = lib.mkOption {
      type = lib.types.str;
      default = "http://127.0.0.1:8082";
      description = "`RUNWAY_SITE_PUBLIC_URL`: the site's public base URL, which the links in its mail use. Set it in production.";
      example = "https://runway.example.com";
    };

    log = lib.mkOption {
      type = lib.types.str;
      default = "info";
      description = "`RUNWAY_SITE_LOG`: the log filter, in `EnvFilter` syntax, such as `warn` or `runway_site=debug`.";
    };

    database = {
      createLocally = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Set up Postgres 18 on this host, with a `${databaseName}` database
          and role, and let the service connect over its Unix socket with peer
          authentication. The database and role are added to the ones runway's
          module ensures, so both run on one host. Turn it off to use a
          Postgres elsewhere, whose `RUNWAY_SITE_DATABASE_URL` the service
          reads from `database.urlFile`.
        '';
      };

      urlFile = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          Absolute path, given as a string, of a file holding the
          `RUNWAY_SITE_DATABASE_URL` to use when `database.createLocally` is
          off. It may hold a password, so it is handed to the service with
          `LoadCredential` and read at run time: its value never enters the
          Nix store. Never a Nix path literal.
        '';
        example = "/run/keys/runway-site-database-url";
      };
    };

    smtp = {
      host = lib.mkOption {
        type = lib.types.str;
        default = "127.0.0.1";
        description = "`RUNWAY_SITE_SMTP_HOST`: the relay the site sends mail through.";
      };

      port = lib.mkOption {
        type = lib.types.port;
        default = 25;
        description = "`RUNWAY_SITE_SMTP_PORT`: the relay's port.";
      };

      tls = lib.mkOption {
        type = lib.types.enum [
          "none"
          "starttls"
          "implicit"
        ];
        default = "none";
        description = "`RUNWAY_SITE_SMTP_TLS`: plain SMTP (`none`), STARTTLS, or TLS from the first byte (`implicit`).";
      };

      user = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = "`RUNWAY_SITE_SMTP_USER`: the relay's user, when it needs one.";
        example = "runway-site";
      };

      passwordFile = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          Absolute path, given as a string, of a file holding the relay's
          password. It is handed to the service with `LoadCredential` and read
          at run time: its value never enters the Nix store. Never a Nix path
          literal.
        '';
        example = "/run/keys/runway-site-smtp-password";
      };

      from = lib.mkOption {
        type = lib.types.str;
        default = "runway-site <no-reply@localhost>";
        description = "`RUNWAY_SITE_SMTP_FROM`: the From address of every mail.";
        example = "runway-site <no-reply@example.com>";
      };
    };

    argon2 = {
      memoryKib = lib.mkOption {
        type = lib.types.ints.positive;
        default = 65536;
        description = "`RUNWAY_SITE_ARGON2_MEMORY_KIB`: Argon2id's memory cost, in KiB.";
      };

      iterations = lib.mkOption {
        type = lib.types.ints.positive;
        default = 3;
        description = "`RUNWAY_SITE_ARGON2_ITERATIONS`: Argon2id's time cost.";
      };

      parallelism = lib.mkOption {
        type = lib.types.ints.positive;
        default = 4;
        description = "`RUNWAY_SITE_ARGON2_PARALLELISM`: Argon2id's parallelism.";
      };

      concurrency = lib.mkOption {
        type = lib.types.ints.positive;
        default = 4;
        description = "`RUNWAY_SITE_ARGON2_CONCURRENCY`: how many hashes may run at once, so memory stays bounded.";
      };
    };

    sessionLifetimeSeconds = lib.mkOption {
      type = lib.types.ints.between 1 (30 * 24 * 60 * 60);
      default = 30 * 24 * 60 * 60;
      description = "`RUNWAY_SITE_SESSION_LIFETIME_SECONDS`: how long a sign-in lasts, at most the 30 days the schema allows.";
    };

    housekeepingIntervalSeconds = lib.mkOption {
      type = lib.types.ints.positive;
      default = 60 * 60;
      description = "`RUNWAY_SITE_HOUSEKEEPING_INTERVAL_SECONDS`: how often stale rows are deleted.";
    };

    unverifiedUserLifetimeSeconds = lib.mkOption {
      type = lib.types.ints.positive;
      default = 7 * 24 * 60 * 60;
      description = "`RUNWAY_SITE_UNVERIFIED_USER_LIFETIME_SECONDS`: how long a User may stay unverified after sign-up.";
    };

    sentMailRetentionSeconds = lib.mkOption {
      type = lib.types.ints.positive;
      default = 7 * 24 * 60 * 60;
      description = "`RUNWAY_SITE_SENT_MAIL_RETENTION_SECONDS`: how long sent mail is kept.";
    };

    catalogue = {
      url = lib.mkOption {
        type = lib.types.str;
        default = "http://127.0.0.1:8080";
        description = "`RUNWAY_SITE_CATALOGUE_URL`: the Catalogue API's base URL, which runway's module serves on loopback by default.";
        example = "https://catalogue.example.com";
      };

      renditionOrigin = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          `RUNWAY_SITE_RENDITION_ORIGIN`: the origin the UI's
          Content-Security-Policy allows for Rendition images. When unset it
          follows `catalogue.url`'s origin. Under this module `catalogue.url`
          is usually loopback, while runway's Rendition URLs use runway's
          public URL: set this to runway's public origin, or the browser
          blocks every image.
        '';
        example = "https://catalogue.example.com";
      };

      keyFile = lib.mkOption {
        type = lib.types.nullOr lib.types.str;
        default = null;
        description = ''
          Absolute path, given as a string, of the file holding the Declared
          Client's key that runway's `services.runway.clients.<name>.keyFiles`
          names. It is handed to the service with `LoadCredential` and read at
          run time: its value never enters the Nix store. Never a Nix path
          literal. Without one, calls to the Catalogue API carry no
          `Authorization` header, which only a test host wants.
        '';
        example = "/run/keys/runway-site-key";
      };

      timeoutMs = lib.mkOption {
        type = lib.types.ints.positive;
        default = 5000;
        description = "`RUNWAY_SITE_CATALOGUE_TIMEOUT_MS`: how long one Catalogue API call may take.";
      };
    };

    trustedProxies = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [
        "127.0.0.1"
        "::1"
      ];
      description = "`RUNWAY_SITE_TRUSTED_PROXIES`: the addresses whose `X-Forwarded-For` names the client. Loopback by default, because the host's reverse proxy runs there.";
      example = [ "127.0.0.1" ];
    };

    rateLimit = {
      ipRequests = lib.mkOption {
        type = lib.types.ints.positive;
        default = 20;
        description = "`RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS`: how many requests one client IP may make to each account endpoint in the window.";
      };

      ipSeconds = lib.mkOption {
        type = lib.types.ints.positive;
        default = 60;
        description = "`RUNWAY_SITE_RATE_LIMIT_IP_SECONDS`: the window those requests count in.";
      };

      addressRequests = lib.mkOption {
        type = lib.types.ints.positive;
        default = 5;
        description = "`RUNWAY_SITE_RATE_LIMIT_ADDRESS_REQUESTS`: how many requests one email address may make to each account endpoint in the window.";
      };

      addressSeconds = lib.mkOption {
        type = lib.types.ints.positive;
        default = 15 * 60;
        description = "`RUNWAY_SITE_RATE_LIMIT_ADDRESS_SECONDS`: the window those requests count in.";
      };
    };

    signIn = {
      freeFailures = lib.mkOption {
        type = lib.types.ints.positive;
        default = 5;
        description = "`RUNWAY_SITE_SIGN_IN_FREE_FAILURES`: how many failed sign-ins on one account wait for nothing.";
      };

      delayMs = lib.mkOption {
        type = lib.types.ints.positive;
        default = 1000;
        description = "`RUNWAY_SITE_SIGN_IN_DELAY_MS`: the first wait after the free failures; it doubles with every further failure.";
      };

      maxDelaySeconds = lib.mkOption {
        type = lib.types.ints.positive;
        default = 15 * 60;
        description = "`RUNWAY_SITE_SIGN_IN_MAX_DELAY_SECONDS`: the cap the doubling reaches.";
      };
    };
  };

  config = lib.mkIf cfg.enable {
    assertions = [
      {
        assertion = localDatabase || cfg.database.urlFile != null;
        message = ''
          services.runway-site.database.urlFile must name the file that holds
          RUNWAY_SITE_DATABASE_URL when
          services.runway-site.database.createLocally is off.
        '';
      }
      {
        assertion = cfg.database.urlFile == null || secretPath cfg.database.urlFile;
        message = "services.runway-site.database.urlFile must be an absolute path given as a string, outside the Nix store, so the URL is read at run time and never enters the Nix store.";
      }
      {
        assertion = cfg.catalogue.keyFile == null || secretPath cfg.catalogue.keyFile;
        message = "services.runway-site.catalogue.keyFile must be an absolute path given as a string, outside the Nix store, so the key is read at run time and never enters the Nix store.";
      }
      {
        assertion = cfg.smtp.passwordFile == null || secretPath cfg.smtp.passwordFile;
        message = "services.runway-site.smtp.passwordFile must be an absolute path given as a string, outside the Nix store, so the password is read at run time and never enters the Nix store.";
      }
    ];

    # The local database, added to the one runway's module may ensure on the
    # same host. The package is a strong default: a host's own choice, such as
    # runway's module, which sets Postgres 18 at normal priority, wins over it,
    # and it wins over nixpkgs' stateVersion default. `mkDefault` would tie
    # with that default, and two definitions of one package conflict.
    services.postgresql = lib.mkIf localDatabase {
      enable = true;
      package = lib.mkOverride 900 pkgs.postgresql_18;
      ensureDatabases = [ databaseName ];
      ensureUsers = [
        {
          name = databaseName;
          ensureDBOwnership = true;
        }
      ];
    };

    systemd.services.runway-site = {
      description = "runway-site";
      wantedBy = [ "multi-user.target" ];
      wants = [ "network-online.target" ] ++ lib.optional localDatabase "postgresql.service";
      after = [ "network-online.target" ] ++ lib.optional localDatabase "postgresql.service";

      environment = environment // databaseEnvironment;

      serviceConfig = {
        Type = "simple";
        # A dynamic user named `runway_site`, so peer authentication maps it
        # to the role, and nothing persists on disk.
        DynamicUser = true;
        User = databaseName;
        Group = databaseName;
        ExecStart = lib.getExe start;
        LoadCredential = credentials;
        Restart = "on-failure";
        RestartSec = "5s";
      }
      // hardening;
    };
  };
}
