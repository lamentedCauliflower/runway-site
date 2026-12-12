# runway-site

Pinterest-like site for fashion designers on the runway catalogue: Users, Likes and Boards

## Developing with devenv

[devenv](https://devenv.sh) is the development environment. It needs `nix` with flakes. It runs Postgres 18 on a Unix socket, with a `runway_site` role that owns the `runway_site` database and may create databases. The shell exports `PGHOST`, `PGPORT` and `DATABASE_URL`, and has `psql` and sqlx-cli on `PATH`.

```sh
devenv up -d                          # start Postgres in the background
devenv shell -- psql "$DATABASE_URL"  # open the runway_site database
devenv down                           # stop it
```

The data lives in `.devenv/state/`, so it survives a restart; remove that directory, with the stack stopped, for a fresh start. There is no Docker.

## Testing the schema

One command runs the whole harness, from the repository root, on the Postgres that devenv runs. Start the stack first, or let `devenv test` run it with the stack:

```sh
devenv up -d
devenv shell -- nix run .#schema-test
```

It:

1. creates a fresh database, `runway_site_schema_test_<pid>_<random>`, on the Postgres that `PGHOST` and `PGPORT` name, so two runs never share one;
2. applies every migration with `sqlx migrate run`, using sqlx-cli 0.9.x from nix, pinned by `flake.lock`;
3. runs `sqlx migrate run` a second time, and fails if `_sqlx_migrations` changed;
4. fails if a migration left an index with `pg_index.indisvalid = false`, which an interrupted `CREATE INDEX CONCURRENTLY` does;
5. runs every `tests/*.sql` file through `psql` with `ON_ERROR_STOP=on`;
6. exits non-zero on the first failure, and drops its database in every case.

`devenv test` runs the same harness, starting Postgres itself. There is no upgrade run: nothing is deployed, so a migration may change the schema freely.

It needs `nix` with flakes and the devenv stack up: `devenv test` starts the stack itself; to run the script by hand, start the stack with `devenv up -d` and use `devenv shell` for the environment. `RUNWAY_MIGRATIONS` overrides the migration directory and `RUNWAY_TESTS` the test directory. `nix run .#schema-test` tests the tree that git tracks, so `git add` a new file before running it. To test the working tree instead, run `devenv shell -- ./scripts/schema-test.sh`.

## Adding a test

Each migration `<NNNN>_<name>.sql` gets its own `tests/<NNNN>_<name>.sql`; the harness runs every `tests/*.sql` in name order, in one `psql` session each. A test file runs in a transaction that it rolls back, so files do not see each other's rows.

Assertions are `DO` blocks that raise unless the schema does what the migration's header claims. Test query results, and constraint failures: name the SQLSTATE (`unique_violation`, `check_violation`, …) and the constraint that must raise it, never the text of the DDL. `tests/0001_site_user.sql` is the model.
