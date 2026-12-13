# runway-site

Pinterest-like site for fashion designers on the runway catalogue: Users, Likes and Boards

## Developing with devenv

[devenv](https://devenv.sh) is the development environment. It needs `nix` with flakes and an internet connection the first time, because [runway](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway) comes from its own flake as a devenv input.

`devenv up` runs the whole site, with a sample catalogue to browse, and no crawl by default:

- **Postgres 18** on a Unix socket, with a `runway_site` role that owns the `runway_site` database and may create databases, and a `runway` role that owns runway's own `runway` database. The shell exports `PGHOST`, `PGPORT`, `DATABASE_URL` (the site's database) and `RUNWAY_DATABASE_URL` (runway's), and has `psql` and sqlx-cli on `PATH`.
- **RustFS** on `127.0.0.1:9000`, the S3 service that holds the Renditions. The shell exports `RUNWAY_S3_ENDPOINT`, `RUNWAY_S3_ACCESS_KEY_ID` and `RUNWAY_S3_SECRET_ACCESS_KEY`.
- **Mailpit** on `127.0.0.1:8025`, with SMTP on `127.0.0.1:1025`. Every mail the site sends is caught there and nothing leaves the machine.
- **`runway-api`** from runway's flake on `127.0.0.1:8080` (the Catalogue API) and `127.0.0.1:8081` (the Admin Console). It applies runway's migrations and creates the bucket at start. It is declared one Client, `runway-site`, whose fixed, documented dev key is `cnVud2F5LXNpdGUtZGV2LWtleS0wMTIzNDU2Nzg5YWI` (runway's ADR 0013); the site reads it from `RUNWAY_SITE_CATALOGUE_KEY_FILE`.
- **The sample catalogue**, once, before the site starts, unless the crawl below is opted in: see below.
- **`runway-site`** on `127.0.0.1:8082`, with its public URL set to match.

By default no runway Worker runs, and nothing reaches firstVIEW.

```sh
devenv up       # or `devenv up -d` in the background, then `devenv down`
```

The data lives in `.devenv/state/`, so it survives a restart; remove that directory, with the stack stopped, for a fresh start. There is no Docker.

### The sample catalogue

`scripts/sample-catalogue.sh`, also `nix run .#sample-catalogue`, loads a few Designers and Collections across Seasons, Categories, Genders and Cities, one Image Collection of every kind, and Images of varied aspect ratios whose full and thumbnail Renditions are generated as SVG and stored in RustFS at their sha256. It writes only through runway's own schema and storage, and its first statement inserts the `sample` Source in one transaction, so a second run does nothing and a failed one leaves no row behind.

Run it against any runway database and bucket of its own:

```sh
DATABASE_URL="$RUNWAY_DATABASE_URL" nix run .#sample-catalogue
devenv up -d && devenv shell -- bash -c 'DATABASE_URL="$RUNWAY_DATABASE_URL" ./scripts/sample-catalogue.sh'   # the tree, not git's
```

It reads `DATABASE_URL`, `RUNWAY_S3_ENDPOINT`, `RUNWAY_S3_ACCESS_KEY_ID`, `RUNWAY_S3_SECRET_ACCESS_KEY`, and optionally `RUNWAY_S3_REGION` and `RUNWAY_S3_BUCKET` (default `runway`). `nix run .#sample-catalogue-test` loads it twice into a fresh database on runway's migrations and fails unless the second run changes nothing; `devenv test` runs it. The VM test of ticket #40 reuses the flake app.

### Crawling firstVIEW instead of the sample catalogue

To design against real photographs, opt in to runway's Worker crawling firstVIEW with a 2 GB Storage Budget in `devenv.local.nix`, which git ignores:

```nix
{ ... }: {
  runway.crawlFirstView = true;
}
```

`devenv up` then runs `runway-worker` with `RUNWAY_STORAGE_BUDGET=2GB` and skips the `runway:sample-catalogue` task, so the catalogue fills from firstVIEW instead. The Worker keeps its queues in Postgres, so a restart carries on where it stopped; `devenv down` stops it cleanly. Remove `.devenv/state/` while the stack is stopped for a fresh catalogue.

`devenv test` starts no Worker and runs no crawl task, with or without the opt-in, so it never reaches firstVIEW.

### The manual check

With the stack up, sign up, read the verification mail in Mailpit, verify, sign in, and the Feed lists the sample Images with Rendition URLs that load in a browser:

```sh
curl -sS -X POST http://127.0.0.1:8082/api/sign-up -H 'content-type: application/json' \
  -d '{"email":"designer@example.com","display_name":"Designer","password":"a long enough password"}'
# open http://127.0.0.1:8025, follow the verification link's token to POST /api/verify-email,
# then POST /api/sign-in, and GET /api/images with the session cookie.
```

The API's paths and bodies are in the site's OpenAPI description at `http://127.0.0.1:8082/api/openapi.json`.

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
