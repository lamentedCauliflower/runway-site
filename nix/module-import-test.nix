# Importing the module alone must change nothing: no Postgres, no service, no
# assertion. An enabled host takes the loopback defaults, brings the local
# Postgres 18 with its own database and role, and hands the two secrets over as
# credentials. An impossible one fails evaluation, naming the option.
{
  lib,
  pkgs,
  self,
}:
let
  # Enough of a host to evaluate its toplevel, and so its assertions.
  host =
    extra:
    (pkgs.nixos (
      lib.recursiveUpdate {
        imports = [ self.nixosModules.default ];
        system.stateVersion = "25.11";
        fileSystems."/".device = "/dev/null";
        fileSystems."/".fsType = "ext4";
        boot.loader.grub.devices = [ "/dev/sda" ];
      } extra
    )).config;

  bare = host { };

  # The defaults, with the one secret production cannot do without and an SMTP
  # password.
  defaults = host {
    services.runway-site = {
      enable = true;
      catalogue.keyFile = "/run/keys/runway-site-key";
      smtp.passwordFile = "/run/keys/runway-site-smtp-password";
    };
  };

  # Every setting at a value other than its default, and an external database.
  everyOption = host {
    services.runway-site = {
      enable = true;
      listen = "0.0.0.0:9000";
      publicUrl = "https://runway.example.com";
      log = "runway_site=debug";
      database = {
        createLocally = false;
        urlFile = "/run/keys/runway-site-database-url";
      };
      smtp = {
        host = "smtp.example.com";
        port = 587;
        tls = "starttls";
        user = "runway-site";
        passwordFile = "/run/keys/runway-site-smtp-password";
        from = "runway-site <no-reply@example.com>";
      };
      argon2 = {
        memoryKib = 131072;
        iterations = 4;
        parallelism = 2;
        concurrency = 2;
      };
      sessionLifetimeSeconds = 3600;
      housekeepingIntervalSeconds = 900;
      unverifiedUserLifetimeSeconds = 3600;
      sentMailRetentionSeconds = 3600;
      catalogue = {
        url = "https://catalogue.example.com";
        renditionOrigin = "https://images.example.com";
        keyFile = "/run/keys/runway-site-key";
        timeoutMs = 10000;
      };
      trustedProxies = [ "10.0.0.1" ];
      rateLimit = {
        ipRequests = 10;
        ipSeconds = 30;
        addressRequests = 3;
        addressSeconds = 60;
      };
      signIn = {
        freeFailures = 3;
        delayMs = 500;
        maxDelaySeconds = 60;
      };
    };
  };

  # A key or password that is a store path, which would copy the secret where
  # every Run can read it; a relative path; and an external database with no
  # URL file. Each must fail evaluation.
  storePathKey = host {
    services.runway-site = {
      enable = true;
      catalogue.keyFile = "${pkgs.writeText "runway-site-key" "not a real key"}";
    };
  };

  relativeKeyFile = host {
    services.runway-site = {
      enable = true;
      catalogue.keyFile = "runway-site-key";
    };
  };

  missingDatabaseUrlFile = host {
    services.runway-site = {
      enable = true;
      database.createLocally = false;
    };
  };

  defaultsPasswordStorePath = host {
    services.runway-site = {
      enable = true;
      smtp.passwordFile = "${pkgs.writeText "runway-site-smtp-password" "not a real password"}";
    };
  };

  hasCredential =
    unit: name:
    lib.any (credential: lib.hasPrefix "${name}:" credential) unit.serviceConfig.LoadCredential;

  failsWith =
    config: option:
    !(builtins.tryEval config.system.build.toplevel.drvPath).success
    && lib.any (
      assertion: !assertion.assertion && lib.hasInfix option assertion.message
    ) config.assertions;

  unit = defaults.systemd.services.runway-site;
  everyUnit = everyOption.systemd.services.runway-site;
in
assert lib.assertMsg (!bare.services.postgresql.enable) "importing the module enabled Postgres";
assert lib.assertMsg (
  !(bare.systemd.services ? runway-site)
) "importing the module enabled the service";
assert lib.assertMsg (lib.isDerivation bare.system.build.toplevel)
  "importing the module alone must evaluate";

# The defaults listen on loopback, on 8082, and bring Postgres 18 with the
# site's own database and role.
assert lib.assertMsg (
  defaults.services.runway-site.listen == "127.0.0.1:8082"
) "the service does not default to loopback 8082";
assert lib.assertMsg defaults.services.postgresql.enable
  "an enabled host did not get the local Postgres";
assert lib.assertMsg (
  lib.versions.major defaults.services.postgresql.package.version == "18"
) "the local Postgres is not Postgres 18";
assert lib.assertMsg (lib.elem "runway_site" defaults.services.postgresql.ensureDatabases)
  "the local Postgres does not ensure the runway_site database";
assert lib.assertMsg (lib.any (user: user.name == "runway_site" && user.ensureDBOwnership)
  defaults.services.postgresql.ensureUsers
) "the local Postgres does not ensure the runway_site role owns the database";
assert lib.assertMsg (
  lib.elem "postgresql.service" unit.wants && lib.elem "postgresql.service" unit.after
) "the service does not wait for the local Postgres";
assert lib.assertMsg (
  unit.environment.RUNWAY_SITE_DATABASE_URL
  == "postgres:///runway_site?host=/run/postgresql&user=runway_site"
) "the service does not connect to the local database over the Unix socket";
assert lib.assertMsg (
  !(unit.environment ? RUNWAY_SITE_RENDITION_ORIGIN)
) "the default set a Rendition origin instead of following the catalogue URL";

# Both secrets reach the unit as credentials, never as a path in the
# environment or in the store.
assert lib.assertMsg (hasCredential unit "catalogue-key")
  "the service did not take the Catalogue API key as a credential";
assert lib.assertMsg (hasCredential unit "smtp-password")
  "the service did not take the SMTP password as a credential";
assert lib.assertMsg
  (lib.elem "catalogue-key:/run/keys/runway-site-key" unit.serviceConfig.LoadCredential)
  "the Catalogue API key credential does not name catalogue.keyFile";
assert lib.assertMsg
  (lib.elem "smtp-password:/run/keys/runway-site-smtp-password" unit.serviceConfig.LoadCredential)
  "the SMTP password credential does not name smtp.passwordFile";
assert lib.assertMsg (
  !(unit.environment ? RUNWAY_SITE_CATALOGUE_KEY_FILE)
  && !(unit.environment ? RUNWAY_SITE_SMTP_PASSWORD_FILE)
) "the unit set a secret's file in its environment instead of at run time";
assert lib.assertMsg (lib.isDerivation defaults.system.build.toplevel)
  "an enabled host must evaluate";

# Every option reaches the binary's environment under its own name. PATH is
# NixOS's own addition to every unit, so only the site's settings are compared.
assert lib.assertMsg (
  lib.filterAttrs (name: _: lib.hasPrefix "RUNWAY_SITE_" name) everyUnit.environment == {
    RUNWAY_SITE_LISTEN = "0.0.0.0:9000";
    RUNWAY_SITE_PUBLIC_URL = "https://runway.example.com";
    RUNWAY_SITE_LOG = "runway_site=debug";
    RUNWAY_SITE_SMTP_HOST = "smtp.example.com";
    RUNWAY_SITE_SMTP_PORT = "587";
    RUNWAY_SITE_SMTP_TLS = "starttls";
    RUNWAY_SITE_SMTP_USER = "runway-site";
    RUNWAY_SITE_SMTP_FROM = "runway-site <no-reply@example.com>";
    RUNWAY_SITE_ARGON2_MEMORY_KIB = "131072";
    RUNWAY_SITE_ARGON2_ITERATIONS = "4";
    RUNWAY_SITE_ARGON2_PARALLELISM = "2";
    RUNWAY_SITE_ARGON2_CONCURRENCY = "2";
    RUNWAY_SITE_SESSION_LIFETIME_SECONDS = "3600";
    RUNWAY_SITE_HOUSEKEEPING_INTERVAL_SECONDS = "900";
    RUNWAY_SITE_UNVERIFIED_USER_LIFETIME_SECONDS = "3600";
    RUNWAY_SITE_SENT_MAIL_RETENTION_SECONDS = "3600";
    RUNWAY_SITE_CATALOGUE_URL = "https://catalogue.example.com";
    RUNWAY_SITE_RENDITION_ORIGIN = "https://images.example.com";
    RUNWAY_SITE_CATALOGUE_TIMEOUT_MS = "10000";
    RUNWAY_SITE_TRUSTED_PROXIES = "10.0.0.1";
    RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS = "10";
    RUNWAY_SITE_RATE_LIMIT_IP_SECONDS = "30";
    RUNWAY_SITE_RATE_LIMIT_ADDRESS_REQUESTS = "3";
    RUNWAY_SITE_RATE_LIMIT_ADDRESS_SECONDS = "60";
    RUNWAY_SITE_SIGN_IN_FREE_FAILURES = "3";
    RUNWAY_SITE_SIGN_IN_DELAY_MS = "500";
    RUNWAY_SITE_SIGN_IN_MAX_DELAY_SECONDS = "60";
  }
) "an option did not reach the binary's environment";

# An external database: neither local Postgres nor a local socket URL, the URL
# read from its credential at run time.
assert lib.assertMsg (
  !everyOption.services.postgresql.enable
) "an external database still enabled the local Postgres";
assert lib.assertMsg (
  !(everyUnit.environment ? RUNWAY_SITE_DATABASE_URL)
) "an external database set the URL in the environment instead of reading the credential";
assert lib.assertMsg (hasCredential everyUnit "database-url")
  "an external database did not take its URL as a credential";
assert lib.assertMsg (
  !(lib.elem "postgresql.service" everyUnit.wants) && !(lib.elem "postgresql.service" everyUnit.after)
) "the service orders after a local Postgres the host does not run";
assert lib.assertMsg (lib.isDerivation everyOption.system.build.toplevel)
  "a host with every option set must evaluate";

# The secrets are refused where they would enter the store, naming the option.
assert lib.assertMsg (failsWith storePathKey "services.runway-site.catalogue.keyFile")
  "a Catalogue API key in the store must fail its assertion, naming the option";
assert lib.assertMsg (failsWith defaultsPasswordStorePath "services.runway-site.smtp.passwordFile")
  "an SMTP password in the store must fail its assertion, naming the option";
assert lib.assertMsg (failsWith relativeKeyFile "services.runway-site.catalogue.keyFile")
  "a relative Catalogue API key path must fail its assertion, naming the option";
assert lib.assertMsg (failsWith missingDatabaseUrlFile "services.runway-site.database.urlFile")
  "an external database with no urlFile must fail its assertion, naming the option";

# The wrapper scripts are new code; referencing them builds them, and their
# build runs shellcheck over the credential reads. systemd hands a service its
# credentials in `$CREDENTIALS_DIRECTORY` at run time, so the wrapper is what
# points each `*_FILE` setting there.
pkgs.runCommand "runway-site-module-import" { } ''
  ${lib.concatMapStringsSep "\n" (
    script:
    lib.concatMapStringsSep "\n" (read: "grep -F -- ${lib.escapeShellArg read} ${script}") [
      "RUNWAY_SITE_CATALOGUE_KEY_FILE=\"$CREDENTIALS_DIRECTORY/catalogue-key\""
      "RUNWAY_SITE_SMTP_PASSWORD_FILE=\"$CREDENTIALS_DIRECTORY/smtp-password\""
    ]
  ) [ unit.serviceConfig.ExecStart ]}
  ${lib.concatMapStringsSep "\n" (
    script:
    lib.concatMapStringsSep "\n" (read: "grep -F -- ${lib.escapeShellArg read} ${script}") [
      "RUNWAY_SITE_CATALOGUE_KEY_FILE=\"$CREDENTIALS_DIRECTORY/catalogue-key\""
      "RUNWAY_SITE_SMTP_PASSWORD_FILE=\"$CREDENTIALS_DIRECTORY/smtp-password\""
      "RUNWAY_SITE_DATABASE_URL=\"$(cat \"$CREDENTIALS_DIRECTORY/database-url\")\""
    ]
  ) [ everyUnit.serviceConfig.ExecStart ]}
  touch $out
''
