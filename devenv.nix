{
  config,
  pkgs,
  ...
}:
let
  database = "runway_site";

  # Postgres listens on a Unix socket and exports where it is, so nothing
  # below repeats its socket path or port.
  databaseUrl = "postgres:///${database}?host=${config.env.PGHOST}&port=${toString config.env.PGPORT}&user=${database}";

  inherit (pkgs)
    deadnix
    nixfmt
    statix
    ;
in
{
  languages.rust.enable = true;

  packages = [
    deadnix
    nixfmt
    pkgs.postgresql_18
    pkgs.sqlx-cli
    statix
  ];

  services.postgres = {
    enable = true;
    package = pkgs.postgresql_18;
    # A plain `runway_site` role owns the database and may create databases, so
    # the URL names it instead of whatever user the shell runs as.
    initialDatabases = [
      {
        name = database;
        user = database;
      }
    ];
    initialScript = "ALTER ROLE ${database} CREATEDB;";
  };

  # `PGUSER` stays out of `env`: the Postgres service starts with the shell's
  # environment and sets up its roles as the shell's user, so a `PGUSER` here
  # would make that setup connect as a role that does not exist yet.
  env = {
    DATABASE_URL = databaseUrl;
    RUNWAY_SITE_DATABASE_URL = databaseUrl;
  };

  enterTest = ''
    export CARGO_BUILD_WARNINGS=deny
    cargo fmt --check
    cargo clippy --all-targets --all-features
    RUSTDOCFLAGS="-D warnings" cargo doc --no-deps
    cargo test --all-features
    nix run .#schema-test
    nix fmt -- --ci
    statix check .
    deadnix --fail .
    nix flake check
  '';
}
