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
in
{
  packages = [
    pkgs.postgresql_18
    pkgs.sqlx-cli
  ];

  services.postgres = {
    enable = true;
    package = pkgs.postgresql_18;
    # A plain `runway_site` role owns the database, so the URL names it instead
    # of whatever user the shell runs as; it creates each test's own database.
    initialDatabases = [
      {
        name = database;
        user = database;
      }
    ];
    initialScript = "ALTER ROLE ${database} CREATEDB;";
  };

  env = {
    DATABASE_URL = databaseUrl;
    PGDATABASE = database;
    PGUSER = database;
  };

  enterTest = ''
    nix run .#schema-test
  '';
}
