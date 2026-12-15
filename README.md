# runway-site

Pinterest-like site for fashion designers on the runway catalogue: Users, Likes and Boards

This repository is the site's backend: a JSON API under `/api` and the UI at `/`, both served by the one binary, with its Postgres schema, a NixOS module and a devenv stack. Nobody builds a separate frontend server. Its words (User, Verified, Disabled, Like, Board, Save, Feed, and runway's Designer, Collection, Season, Image, Rendition, Client) are those of [GLOSSARY.md](GLOSSARY.md).

Contents: [developing](#developing-with-devenv), [working on the UI](#working-on-the-ui), [settings](#settings), [deploying beside runway](#deploying-beside-runway), [the API](#the-api), [the password blocklist](#the-password-blocklist), [testing the schema](#testing-the-schema) and [adding a test](#adding-a-test).

## Developing with devenv

[devenv](https://devenv.sh) is the development environment. It needs `nix` with flakes and an internet connection the first time, because [runway](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway) comes from its own flake as a devenv input.

`devenv up` runs the whole site, with a sample catalogue to browse, and no crawl by default:

- **Postgres 18** on a Unix socket, with a `runway_site` role that owns the `runway_site` database and may create databases, and a `runway` role that owns runway's own `runway` database. The shell exports `PGHOST`, `PGPORT`, `DATABASE_URL` (the site's database) and `RUNWAY_DATABASE_URL` (runway's), and has `psql` and sqlx-cli on `PATH`.
- **RustFS** on `127.0.0.1:9000`, the S3 service that holds the Renditions. The shell exports `RUNWAY_S3_ENDPOINT`, `RUNWAY_S3_ACCESS_KEY_ID` and `RUNWAY_S3_SECRET_ACCESS_KEY`.
- **Mailpit** on `127.0.0.1:8025`, with SMTP on `127.0.0.1:1025`. Every mail the site sends is caught there and nothing leaves the machine.
- **`runway-api`** from runway's flake on `127.0.0.1:8080` (the Catalogue API) and `127.0.0.1:8081` (the Admin Console). It applies runway's migrations and creates the bucket at start. It is declared one Client, `runway-site`, whose fixed, documented dev key is `cnVud2F5LXNpdGUtZGV2LWtleS0wMTIzNDU2Nzg5YWI` (runway's ADR 0013); the site reads it from `RUNWAY_SITE_CATALOGUE_KEY_FILE`.
- **The sample catalogue**, once, before the site starts, unless the crawl below is opted in: see below.
- **`runway-site`** on `127.0.0.1:8082`, serving the UI and the API, with its public URL set to `http://localhost:8082`: see [running the UI](#running-the-ui).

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

`devenv test` starts no Worker and runs no crawl task, with or without the opt-in, so it never reaches firstVIEW. It always runs the `runway:sample-catalogue` task, opted in or not, because the browser suite needs the sample Images; only `devenv up` skips it when the crawl is opted in.

### The manual check

With the stack up, open `http://localhost:8082` in Firefox (the port `devenv up` printed, if 8082 was taken), sign up on the sign-up page, read the verification mail in Mailpit at `http://127.0.0.1:8025`, open its link, and sign in: the Feed lists the sample Images in the Grid, and each can be Liked and Saved to a Board. See [Working on the UI](#working-on-the-ui). The same steps against the API alone, with no UI:

```sh
curl -sS -X POST http://localhost:8082/api/sign-up -H 'content-type: application/json' \
  -d '{"email":"designer@example.com","display_name":"Designer","password":"a long enough password"}'
# open http://127.0.0.1:8025 (Mailpit); the verification link points at http://localhost:8082/verify-email#token=…
# open that link in Firefox, or take its token and POST it to /api/verify-email,
# then POST /api/sign-in, and GET /api/images with the session cookie.
```

The API's paths and bodies are in the site's OpenAPI description at `http://localhost:8082/api/openapi.json`; [the API](#the-api) below says what a frontend must follow.

### Dev values and `devenv test`

The devenv shell exports the settings that point the site at the stack: `RUNWAY_SITE_DATABASE_URL`, `RUNWAY_SITE_LISTEN` (`127.0.0.1:8082`) and `RUNWAY_SITE_PUBLIC_URL` (`http://localhost:8082`), `RUNWAY_SITE_CATALOGUE_URL` (`http://127.0.0.1:8080`), `RUNWAY_SITE_CATALOGUE_KEY_FILE` (the dev key above, which is not a secret), and `RUNWAY_SITE_SMTP_HOST`, `RUNWAY_SITE_SMTP_PORT` and `RUNWAY_SITE_SMTP_TLS` (Mailpit, no TLS). The `site` process also sets `RUNWAY_SITE_CATALOGUE_TIMEOUT_MS=30000`, because a dev database on a slow disk can answer the Feed in seconds. Every other setting keeps its default from [Settings](#settings). Each process takes the first free port from 8080, 8081 or 8082, so its port differs when one is taken.

`devenv test` starts Postgres, RustFS and Mailpit, `runway-api`, the sample catalogue and the `site` (with its per-IP rate limit raised to 100000, so the browser suite does not meet a 429), but no Worker, and runs in order: `cargo fmt --check`, `cargo clippy --all-targets --all-features`, `cargo doc --no-deps` (warnings denied), `cargo test --all-features`, `tsc --noEmit`, `biome ci --error-on-warnings`, the Playwright suite (Firefox only) against that stack, `nix run .#schema-test`, `nix run .#sample-catalogue-test`, `nix fmt -- --ci`, `statix check .`, `deadnix --fail .` and `nix flake check`. See [the checks](#the-checks).

## Working on the UI

For a developer who has not seen the UI before: where it is, how to run it, the three checks and how the browser tests reach the states they need.

- [Where it lives](#where-the-ui-lives)
- [Running it](#running-the-ui)
- [The checks](#the-checks)
- [How the tests reach their states](#how-the-tests-reach-their-states)
- [The reference](#the-reference)

### Where the UI lives

The UI is in `ui/`: plain HTML, CSS and JavaScript modules that the browser runs as they are written, with no build step ([ADR 0005](docs/adr/0005-ui-is-plain-javascript-modules-served-from-the-binary.md)). Types are JSDoc, checked by `tsc`. The backend serves it at `/`, beside the API under `/api`, from one origin. A release build has `ui/` built into the binary; a debug build, which `devenv up` runs, reads it from disk on each request, so a reload shows an edit without recompiling.

- `ui/index.html` and `ui/style.css` are the page and its one stylesheet; `ui/fonts/` holds Anybody, under the SIL Open Font License.
- `ui/js/main.js` is the entry and its routes, `ui/js/router.js` the router (the History API), and `ui/js/api.js` the one way the UI calls `/api`.
- `ui/js/pages/` has one module per page: the Feed, the Designers and a Designer, a Collection, an Image, My Likes, My Boards and a Board, the account, and the account pages reached from mail and from sign-in.
- The rest of `ui/js/` is what pages share: the Grid (`grid.js`) and One at a time (`one-at-a-time.js`) with the switch between them (`views.js`), the Like and Save marks (`marks.js`), the Save panel (`save-panel.js`) and the dock (`frame.js`).

The backend answers every path outside `/api` with the file of that name, or with `index.html` when the last segment has no dot, so a deep link and a link in mail open their page.

### Running the UI

`devenv up` runs the site with its stack (see [Developing with devenv](#developing-with-devenv)), and serves the UI and the API at `http://localhost:<port>`, the first free port from 8082 (`8082` unless it is taken). Open that exact address in **Firefox**, and develop and test in Firefox. The session cookie is `Secure` and `__Host-` prefixed, and over `http` only Firefox keeps it on `localhost`:

- **Firefox** accepts `Secure` and `__Host-` cookies on `http://localhost`.
- **Chromium** rejects `__Host-` cookies there ([crbug 40202941](https://issues.chromium.org/issues/40202941)), so sign-in does not stick.
- **Safari** rejects `Secure` cookies on `http`.

Do not open `http://127.0.0.1:<port>` instead: the site's public URL is `localhost`, so the links in the mail and [the CSRF guard](#sign-in-the-cookie-and-the-csrf-rules)'s `Origin` check name `http://localhost:<port>`. The links in the mail in Mailpit (`http://127.0.0.1:8025`) point at `localhost` too.

Edit a file in `ui/` and reload. A browser revalidates the files by ETag, so a reload shows the change. Sign up as in [the manual check](#the-manual-check), or through the UI's own sign-up page and the verification link in Mailpit, to see the Feed, the Grid and One at a time, Likes, Saves and Boards on the sample catalogue.

### The checks

Three checks cover the UI, and `devenv test` runs all three, in this order, after `cargo test`:

- `tsc --noEmit` types `ui/`, `tests/ui/` and `playwright.config.js` (`tsconfig.json`: `allowJs` and `checkJs`, strict).
- `biome ci --error-on-warnings` lints and checks the format of the same files and of `ui/**/*.css` and `ui/**/*.html` (`biome.json`).
- `playwright test` runs the browser suite in `tests/ui/` in Firefox, against the real stack.

All three come from nixpkgs through devenv (`typescript`, `biome` and `playwright-test` with the matching `playwright-driver.browsers`), so there is no `package.json` and no `node_modules`. `enterShell` links `.playwright-modules` (git ignores it) to Playwright's modules, so that `tsc` can type the tests too.

`devenv test` starts the stack itself (Postgres, RustFS, Mailpit, `runway-api`, the sample catalogue and the site, but no Worker), waits for the site, and runs the suite with `RUNWAY_SITE_TEST_URL`, `RUNWAY_ADMIN_TEST_URL` and `MAILPIT_TEST_URL` set to URLs on the ports it was given, and `RUNWAY_ADMIN_TEST_PASSWORD` set to the dev Admin's password. In that run the site's per-IP rate limit is raised to 100000 and Argon2's costs are cheap, so the suite does not meet a 429 and every sign-up is quick. To run a check alone, in the devenv shell:

```sh
devenv shell -- tsc --noEmit
devenv shell -- biome ci --error-on-warnings
devenv up -d    # the browser suite needs the stack; add the limits below to devenv.local.nix first
devenv shell -- playwright test
```

Under `devenv up` the site keeps its default limit of 20 requests a minute to each account endpoint from one IP, which the suite exceeds, and the debug build hashes a password in about 5 s with the default costs, which outruns Playwright's timeouts. To run the suite there, put this in `devenv.local.nix`, which git ignores, and restart the stack:

```nix
{ ... }:
{
  processes.site.env = {
    RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS = "100000";
    RUNWAY_SITE_ARGON2_MEMORY_KIB = "8192";
    RUNWAY_SITE_ARGON2_ITERATIONS = "1";
    RUNWAY_SITE_ARGON2_PARALLELISM = "1";
  };
}
```

**One Playwright test alone**, with the stack up: name a file, and a test's title with `-g` (a part of the title is enough), and one project:

```sh
devenv shell -- playwright test tests/ui/likes.test.js
devenv shell -- playwright test tests/ui/likes.test.js -g 'on the Grid' --project=firefox
devenv shell -- playwright test --list    # every test, by file and title
```

There are two projects in `playwright.config.js`, both Firefox: `firefox` runs every file but the phone walk on a desktop, and `phone` runs `tests/ui/phone.test.js` at 360 × 800 by touch. The suite reads the site's address from `RUNWAY_SITE_TEST_URL` (default `http://localhost:8082`): set it when the site took another port, and set `RUNWAY_ADMIN_TEST_URL` (default `http://127.0.0.1:8081`) and `MAILPIT_TEST_URL` (default `http://127.0.0.1:8025`) likewise.

### How the tests reach their states

A test drives the browser against the real stack and gets to a state the way a person or the Operator would, and fakes the network only where the stack cannot fail on demand. `tests/ui/support.js` is what tests share:

- **A User of their own.** `newUser(request, { verified, disabled })` signs a User up with an address no other test uses, reads the verification mail from Mailpit's HTTP API (`/api/v1/search` and `/api/v1/message/<id>`) and verifies it, so a new User has no Likes and no Boards, which is the empty state. `verified: false` stops before the mail, and `disabled: true` runs `target/debug/runway-site disable-user` (`RUNWAY_SITE_TEST_BINARY` names another binary), as the Operator would. `tokenFromMail(request, email, count)` gives the token in the link of the `count`-th mail to an address (the first by default), and `linkFromMail(request, email, path)` gives the whole link to one page (`/verify-email`, `/reset-password` or `/confirm-email`) found in the mails to an address, for the pages a mail link opens.
- **Signed in.** `signedIn(page, account)` signs in through the sign-in page's own form and waits for the dock.
- **An Image Hidden.** `setImageHidden(request, imageId, hidden)` Hides or unhides an Image through runway's Admin Console API, signing in as the dev Admin (`dev`, password `runway-dev-password`) that `devenv.nix` declares to `runway-api`. The Image is Hidden for every test while it is, so a test that Hides one puts it back, in a `finally`.
- **A fault.** Where the stack cannot fail on demand, a test intercepts the route with `page.route`: `route.fulfill({ status: 502 })` for a catalogue error, `route.abort()` for a network error, a handler that never answers for a call that is slow, and an answer built from the real one (`route.fetch()`) where a page needs a shuffle it can follow or a short page. `tests/ui/api-client.test.js`, `tests/ui/back.test.js` and `tests/ui/designers.test.js` have examples.
- **Every page.** `pagesOfTheSite(page)` makes a Board with an Image Saved to it and Liked, and lists every page a signed-in User reaches, for the accessibility, phone and reduced-motion walks; `drawn(page, entry)` waits until a page's list is on the screen before a walk inspects it.

A new test file is `tests/ui/<name>.test.js`: it uses `support.js` for its Users and signs in through the form, and goes to the state it needs by the means above, never by editing the database.

### The reference

The prototype decides the look: it is [at commit d75e3ce](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway-site/src/commit/d75e3ce868ad5a1b18c51bd0eeff1eddc35150a8/prototype), and [its README](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway-site/src/commit/d75e3ce868ad5a1b18c51bd0eeff1eddc35150a8/prototype/README.md) says what each page and state is and why it looks as it does. [docs/design-brief.md](docs/design-brief.md) says what each page must do. The UI is the prototype wired to `/api`, so a page that differs from the prototype in colour, type, layout, motion or copy is a bug in the UI or a change to the look. **A change to the look is the Operator's decision**: open an issue for the Operator, and do not change `ui/style.css` to a new look on your own.

The prototype is no longer in the tree. Take it out of git beside the design-brief samples it reads, and run it with Python, which the devenv shell does not have, so take it from nixpkgs:

```sh
mkdir -p /tmp/prototype
git archive d75e3ce prototype docs/design-brief-samples | tar -x -C /tmp/prototype
nix shell nixpkgs#python3 --command python3 /tmp/prototype/prototype/serve.py
```

Open `http://127.0.0.1:8000` in Firefox and sign in as `ada@example.com` with the password `a long enough password`. It fakes the API in memory from the samples, with the Grid and One at a time, the Likes and the Boards, so it needs no stack. `--page 100` gives each list in one page, `--delay 3` gives time to watch the loading timer, and `/fake/fault/502` makes the catalogue reads fail (`/fake/fault/off` ends it): the prototype's README has the states that take finding.

For a screenshot to set beside the UI's, open the same page of the prototype (port 8000) and of the site (`http://localhost:<port>`) at the same window size in Firefox, with the same view (Grid or One at a time) and the same User state, and take both with Firefox's screenshot tool (Ctrl+Shift+S), or `playwright screenshot` for a page that needs no sign-in:

```sh
devenv shell -- playwright screenshot --browser=firefox --viewport-size=1280,800 http://localhost:8082/sign-in sign-in.png
```

## Settings

`runway-site` reads its settings from `RUNWAY_SITE_*` environment variables. One it cannot parse exits non-zero and names it. The logs are one JSON line per event on stdout.

The defaults below are the binary's, which suit development. Where the NixOS module's default differs it is named, and the module's option for each setting is in the second column ([the options](#the-module)). A `*_FILE` setting names a file that holds the secret and nothing else; the module sets it to the credential systemd hands the unit, so there you set the option, not the setting.

| Setting | Module option | Default | Meaning |
| --- | --- | --- | --- |
| `RUNWAY_SITE_DATABASE_URL` | `database.createLocally`, `database.urlFile` | none, required | The site's Postgres database. The service applies its migrations at start. |
| `RUNWAY_SITE_LISTEN` | `listen` | `127.0.0.1:8080`; the module: `127.0.0.1:8082` | `host:port` the API is served on. |
| `RUNWAY_SITE_PUBLIC_URL` | `publicUrl` | `http://127.0.0.1:8080`; the module: `http://127.0.0.1:8082` | The site's public base URL: the base of the links in every mail, and the origin [the CSRF guard](#sign-in-the-cookie-and-the-csrf-rules) accepts. Set it to the `https` URL Users see. |
| `RUNWAY_SITE_LOG` | `log` | `info` | The log filter, in `EnvFilter` syntax, such as `warn` or `runway_site=debug`. |
| `RUNWAY_SITE_SMTP_HOST` | `smtp.host` | `127.0.0.1` | The relay mail is sent through. |
| `RUNWAY_SITE_SMTP_PORT` | `smtp.port` | `25` | The relay's port. |
| `RUNWAY_SITE_SMTP_TLS` | `smtp.tls` | `none` | `none` (plain SMTP), `starttls`, or `implicit` (TLS from the first byte). |
| `RUNWAY_SITE_SMTP_USER` | `smtp.user` | unset | The relay's user, when it needs one. |
| `RUNWAY_SITE_SMTP_PASSWORD_FILE` | `smtp.passwordFile` | unset | File that holds the relay's password. |
| `RUNWAY_SITE_SMTP_FROM` | `smtp.from` | `runway-site <no-reply@localhost>` | The From address of every mail. |
| `RUNWAY_SITE_ARGON2_MEMORY_KIB` | `argon2.memoryKib` | `65536` | Argon2id's memory cost, in KiB. |
| `RUNWAY_SITE_ARGON2_ITERATIONS` | `argon2.iterations` | `3` | Argon2id's time cost. |
| `RUNWAY_SITE_ARGON2_PARALLELISM` | `argon2.parallelism` | `4` | Argon2id's parallelism. |
| `RUNWAY_SITE_ARGON2_CONCURRENCY` | `argon2.concurrency` | `4` | How many hashes may run at once, so memory stays bounded. |
| `RUNWAY_SITE_SESSION_LIFETIME_SECONDS` | `sessionLifetimeSeconds` | `2592000` (30 days) | How long a sign-in lasts. 1 to 2592000: the schema allows no more. |
| `RUNWAY_SITE_HOUSEKEEPING_INTERVAL_SECONDS` | `housekeepingIntervalSeconds` | `3600` | How often the service deletes unverified Users, expired sessions and links, and old sent mail. At least 1. |
| `RUNWAY_SITE_UNVERIFIED_USER_LIFETIME_SECONDS` | `unverifiedUserLifetimeSeconds` | `604800` (7 days) | How long a User may stay unverified after sign-up. At least 1. |
| `RUNWAY_SITE_SENT_MAIL_RETENTION_SECONDS` | `sentMailRetentionSeconds` | `604800` (7 days) | How long sent mail is kept. At least 1. |
| `RUNWAY_SITE_CATALOGUE_URL` | `catalogue.url` | `http://127.0.0.1:8081`; the module: `http://127.0.0.1:8080` | The Catalogue API's base URL. runway's module serves it on `127.0.0.1:8080`. |
| `RUNWAY_SITE_RENDITION_ORIGIN` | `catalogue.renditionOrigin` | the origin (scheme, host and optional port) of `RUNWAY_SITE_CATALOGUE_URL` | The origin the UI's Content-Security-Policy allows for Rendition images. Set it to runway's public origin when that differs from the Catalogue URL: under the module the Catalogue URL is usually loopback, while runway's Rendition URLs use its public URL, so without this the browser blocks every image. |
| `RUNWAY_SITE_CATALOGUE_KEY_FILE` | `catalogue.keyFile` | unset: calls carry no `Authorization` header | File that holds the Declared Client's API key, which the service sends as a bearer token. Without it a real Catalogue API refuses every call. |
| `RUNWAY_SITE_CATALOGUE_TIMEOUT_MS` | `catalogue.timeoutMs` | `5000` | How long one Catalogue API call may take. |
| `RUNWAY_SITE_TRUSTED_PROXIES` | `trustedProxies` (a list) | `127.0.0.1,::1` | Comma-separated addresses whose `X-Forwarded-For` names the client: see [the reverse proxy](#the-reverse-proxy). |
| `RUNWAY_SITE_RATE_LIMIT_IP_REQUESTS` | `rateLimit.ipRequests` | `20` | How many requests one client IP may make to each account endpoint in the window. At least 1. |
| `RUNWAY_SITE_RATE_LIMIT_IP_SECONDS` | `rateLimit.ipSeconds` | `60` | That window. At least 1. |
| `RUNWAY_SITE_RATE_LIMIT_ADDRESS_REQUESTS` | `rateLimit.addressRequests` | `5` | How many requests one email address may make to each account endpoint in the window, whether or not it has an account. At least 1. |
| `RUNWAY_SITE_RATE_LIMIT_ADDRESS_SECONDS` | `rateLimit.addressSeconds` | `900` (15 minutes) | That window. At least 1. |
| `RUNWAY_SITE_SIGN_IN_FREE_FAILURES` | `signIn.freeFailures` | `5` | How many failed sign-ins on one account wait for nothing. At least 1. |
| `RUNWAY_SITE_SIGN_IN_DELAY_MS` | `signIn.delayMs` | `1000` | The first wait after the free failures; it doubles with every further failure. At least 1. |
| `RUNWAY_SITE_SIGN_IN_MAX_DELAY_SECONDS` | `signIn.maxDelaySeconds` | `900` (15 minutes) | The cap the doubling reaches. At least 1. |

The rate limits are per account endpoint (sign-up, sign-in, the verification resend and the password reset) and are kept in memory, so a restart clears them. A request over a limit answers 429 with `Retry-After`.

## Deploying beside runway

The outputs a host takes are `packages.<system>.runway-site` (also the default package), `overlays.default` and `nixosModules.default`. The flake also has the `sample-catalogue`, `sample-catalogue-test` and `schema-test` packages and apps (see [The sample catalogue](#the-sample-catalogue) and [Testing the schema](#testing-the-schema)), `checks.<system>.*` (the `runway-site`, `sample-catalogue` and `sample-catalogue-test` packages, and `module-import`) and `formatter.<system>`. The module runs the backend as a hardened systemd service, `runway-site.service`, on a NixOS host that also runs [runway's module](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway) (its README has "Deploying with the NixOS module"). Importing the module changes nothing until `services.runway-site.enable` is set.

### The module

| Option (under `services.runway-site`) | Default | Meaning |
| --- | --- | --- |
| `enable` | off | Run the backend. |
| `package` | the flake's `runway-site` | The package. |
| `listen` | `127.0.0.1:8082` | `RUNWAY_SITE_LISTEN`. Loopback, and on 8082 because `runway-api` takes 8080 and its Admin Console 8081. No option opens the firewall. |
| `publicUrl` | `http://127.0.0.1:8082` | `RUNWAY_SITE_PUBLIC_URL`. Set it to the site's `https` URL. |
| `log` | `info` | `RUNWAY_SITE_LOG`. |
| `database.createLocally` | on | Set up Postgres 18 on this host with a `runway_site` database and role, beside the ones runway's module ensures, and connect over its Unix socket with peer authentication: no password. |
| `database.urlFile` | none | Absolute path of a file that holds `RUNWAY_SITE_DATABASE_URL`. Required when `database.createLocally` is off. |
| `smtp.host`, `smtp.port`, `smtp.tls`, `smtp.user`, `smtp.from` | `127.0.0.1`, `25`, `none`, none, `runway-site <no-reply@localhost>` | The relay's settings, as in [Settings](#settings). `smtp.tls` is `none`, `starttls` or `implicit`. |
| `smtp.passwordFile` | none | Absolute path of a file that holds the relay's password. |
| `argon2.memoryKib`, `argon2.iterations`, `argon2.parallelism`, `argon2.concurrency` | `65536`, `3`, `4`, `4` | Argon2id's costs and how many hashes run at once. |
| `sessionLifetimeSeconds` | `2592000` | `RUNWAY_SITE_SESSION_LIFETIME_SECONDS`, 1 to 2592000. |
| `housekeepingIntervalSeconds`, `unverifiedUserLifetimeSeconds`, `sentMailRetentionSeconds` | `3600`, `604800`, `604800` | The matching settings. |
| `catalogue.url` | `http://127.0.0.1:8080` | The Catalogue API's base URL. |
| `catalogue.renditionOrigin` | the origin of `catalogue.url` | `RUNWAY_SITE_RENDITION_ORIGIN`, the origin the CSP allows for images. Under this module the Catalogue URL is usually loopback, while runway's Rendition URLs use runway's public URL: set this to runway's public origin or the browser blocks every image. |
| `catalogue.keyFile` | none | Absolute path of the file that holds the Declared Client's key. |
| `catalogue.timeoutMs` | `5000` | One Catalogue API call's timeout. |
| `trustedProxies` | `[ "127.0.0.1" "::1" ]` | `RUNWAY_SITE_TRUSTED_PROXIES`, as a list. |
| `rateLimit.ipRequests`, `rateLimit.ipSeconds`, `rateLimit.addressRequests`, `rateLimit.addressSeconds` | `20`, `60`, `5`, `900` | The rate limits. |
| `signIn.freeFailures`, `signIn.delayMs`, `signIn.maxDelaySeconds` | `5`, `1000`, `900` | The sign-in delay. |

The module fails to evaluate when `database.createLocally` is off and `database.urlFile` is unset, or when a `*File` option is a relative path or in the Nix store.

### Pairing with runway

runway declares the site as a Client and gives it a key; the site sends the same key. Put one key file on the host and name it twice: in runway's `clients.<name>.keyFiles` and in the site's `catalogue.keyFile`. A key is 32 random bytes as 43 characters of base64url; `runway-api generate-key` prints one (runway's README, "Generating a key"). Set `umask 077` before you write the file, so it is never readable by others.

```nix
{ lib, pkgs, ... }:
{
  # both modules ask for Postgres 18, and a host takes one value
  services.postgresql.package = lib.mkForce pkgs.postgresql_18;

  services.runway = {
    worker.enable = true;
    api = {
      enable = true;
      publicUrl = "https://catalogue.example.com";
    };
    s3.secretAccessKeyFile = "/run/keys/runway-s3-secret";
    # the Client the site calls the Catalogue API as, and its key file
    clients.runway-site.keyFiles = [ "/run/keys/runway-site-key" ];
  };

  services.runway-site = {
    enable = true;
    publicUrl = "https://runway.example.com";
    # the same file; the Catalogue API is on runway's default 127.0.0.1:8080
    catalogue.keyFile = "/run/keys/runway-site-key";
    smtp = {
      host = "smtp.example.com";
      port = 587;
      tls = "starttls";
      user = "runway-site";
      passwordFile = "/run/keys/runway-site-smtp-password";
      from = "runway-site <no-reply@example.com>";
    };
  };
}
```

The host's flake takes `runway-site` as an input beside `runway` and imports `runway.nixosModules.default` and `runway-site.nixosModules.default`. Both modules add their database and role to the host's Postgres 18, but both set `services.postgresql.package`, so the host must settle it once, as the snippet does with `lib.mkForce`. The Client's name is free: only the two files must be the same.

### Credentials

The module never puts a secret in the Nix store. `catalogue.keyFile`, `smtp.passwordFile` and `database.urlFile` are absolute paths, given as strings, of files you put on the host by other means (a secrets manager, `agenix`, `sops-nix`, or by hand), readable by root; never a Nix path literal or a derivation. systemd hands each to the unit with `LoadCredential`, and a small wrapper sets `RUNWAY_SITE_CATALOGUE_KEY_FILE`, `RUNWAY_SITE_SMTP_PASSWORD_FILE` and `RUNWAY_SITE_DATABASE_URL` from `$CREDENTIALS_DIRECTORY` at run time. The unit runs as the dynamic user `runway_site`, which peer authentication maps to the local database's role.

### The reverse proxy

The service speaks plain HTTP on loopback. A reverse proxy on the host terminates TLS; the module does not set one up. The session cookie is `Secure`, so a browser signs in over `https` only. The backend serves the UI at `/` and the API under `/api` from one origin, the one `publicUrl` names, so send every request to `127.0.0.1:8082`, the port the module sets: one upstream, no separate frontend and no split by path.

When the catalogue is reached on loopback, as the module's default `catalogue.url` is, set `catalogue.renditionOrigin` to runway's public origin, such as `https://catalogue.example.com`: runway's Rendition URLs use its public URL, and otherwise the UI's Content-Security-Policy blocks every image. See the `RUNWAY_SITE_RENDITION_ORIGIN` row in [Settings](#settings).

The site limits requests by client IP, so the proxy must set `X-Forwarded-For`, and the site believes it only when the connection comes from an address in `trustedProxies`, loopback by default, which suits a proxy on the host. It takes the right-most entry, the one the trusted proxy appended, so a client cannot choose its own address by sending the header. A proxy on another machine must be added to `trustedProxies`; until then every request counts as the proxy's, and one client can exhaust the limits for all.

### Disabling a User

The Operator bars a User from signing in with a command on the host, against the site's database. Their sessions end at once and their Likes and Boards stay. A command takes the User's email address, in any case, reads only `RUNWAY_SITE_DATABASE_URL`, prints what it did, and exits non-zero when no User has the address or the database cannot be reached:

```sh
runway-site disable-user designer@example.com   # user designer@example.com is now disabled
runway-site enable-user designer@example.com    # user designer@example.com is now enabled
```

Both are idempotent and say when the User was already in that state. The module does not put the binary on `PATH`; add `environment.systemPackages = [ config.services.runway-site.package ];`. With the local database, run it as the `postgres` OS user, which peer authentication accepts, and name the database by its socket:

```sh
sudo -u postgres env RUNWAY_SITE_DATABASE_URL='postgres:///runway_site?host=/run/postgresql' \
  runway-site disable-user designer@example.com
```

With an external database, set `RUNWAY_SITE_DATABASE_URL` to what `database.urlFile` holds.

## The API

The API is JSON under `/api`. Its OpenAPI 3 description is generated from the handlers and is the reference for every path, body and status: `GET /api/openapi.json`, which needs no sign-in. The paths are:

- **Accounts, open:** `POST /api/sign-up`, `/api/verify-email`, `/api/verify-email/resend`, `/api/sign-in`, `/api/password-reset` and `/api/password-reset/confirm`.
- **The signed-in User:** `POST /api/sign-out`; `GET`, `PATCH` and `DELETE /api/me`; `PUT /api/me/password`; `POST /api/me/email` and `/api/me/email/confirm`.
- **The catalogue:** `GET /api/images` (the Feed), `/api/images/{id}`, `/api/cities`, `/api/seasons`, `/api/designers`, `/api/designers/{id}`, `/api/collections/{id}` and `/api/image-collections/{id}/images`.
- **Likes:** `PUT` and `DELETE /api/images/{id}/like`, and `GET /api/likes`.
- **Boards and Saves:** `GET` and `POST /api/boards`; `PATCH` and `DELETE /api/boards/{id}`; `GET /api/boards/{id}/saves`; `PUT` and `DELETE /api/boards/{id}/saves/{image_id}`.

Every path but the open accounts and the description needs a live session; without one, and for an unknown path under `/api`, the answer is 401. A failed request has the body `{"error": {"code": "…", "message": "…"}}`, with a `guidance` sentence when a password is refused, and a 429 has `Retry-After`. The Feed, the Designer index, an Image Collection's Images, Likes and a Board's Saves are paged: send the previous page's `next_cursor` as `cursor`. The Boards list, the Cities and the Seasons are not paged.

### Sign-in, the cookie and the CSRF rules

- **Sign-up** takes `email`, `display_name` and `password` and answers 202 whether or not the address has an account. A new address is mailed a verification link; an address that already has an account is mailed a notice instead and no User is made, so a frontend must not wait for a link that never comes. A password is 15 to 1024 characters after Unicode normalisation (NFC), is not on [the blocklist](#the-password-blocklist), and is not the site's name or the User's email address; a refusal is a 422 with `guidance`.
- **Sign-in** is `POST /api/sign-in` with `email` and `password`. Success is 200 with `{"email", "display_name"}` and sets the session cookie. An unknown address and a wrong password give the same 401, `invalid_credentials`. A right password for a User who is not Verified or is Disabled is a 403, `email_not_verified` or `user_disabled`. Too many tries is a 429.
- **The cookie** is `__Host-runway-site-session`, with `Path=/; Secure; HttpOnly; SameSite=Lax` and a `Max-Age` of the session lifetime. A script cannot read it, and the browser sends it on every same-origin call. `POST /api/sign-out` and deleting the account end the session and clear the cookie. Changing the password ends the User's other sessions and sets a fresh cookie; a password reset ends every session.
- **CSRF.** An unsafe request (any but `GET`, `HEAD`, `OPTIONS` and `TRACE`) must pass, or it answers 403 `cross_site_request`: a `Sec-Fetch-Site` header, which a browser adds itself, must say `same-origin`; when there is none, an `Origin` header must equal the origin of `publicUrl`; with neither, as from `curl`, it passes, because there is no ambient cookie to abuse. A body must be `Content-Type: application/json`, or the answer is 415. So the frontend must be served from the same origin as the API: the backend sends no CORS headers.
- **Links in mail.** The site mails links to pages of the frontend under `publicUrl`, with the token in the fragment, which a browser never sends to a server. The frontend must serve these paths, read the token from `location.hash` and POST it as JSON. A `GET` never uses a token, so a mail scanner that opens a link does no harm.

| Path in the mail | The link works for | The page POSTs |
| --- | --- | --- |
| `/verify-email#token=…` | 24 hours | `{"token"}` to `/api/verify-email` |
| `/reset-password#token=…` | 1 hour | `{"token", "new_password"}` to `/api/password-reset/confirm` |
| `/confirm-email#token=…` | 24 hours | `{"token"}` to `/api/me/email/confirm`, which needs sign-in |

The frontend must also serve `/reset-password` without a token, where a User asks for a reset: the mail that tells a User their password changed points there.

## The password blocklist

`data/blocklist.txt` holds the 122,473 passwords the site refuses at sign-up, password reset and password change. It is bundled into the binary, so neither the build nor the tests need the network. Its source is SecLists' `Passwords/Common-Credentials/Pwdb_top-10000000.txt`, from [Pwdb-Public](https://github.com/ignis-sec/Pwdb-Public). Both projects are MIT-licensed: the licences are `data/LICENSE-SecLists` and `data/LICENSE-Pwdb-Public`. `data/README.md` has the pinned commit, the filtering, and how `scripts/generate-blocklist.sh` regenerates the file.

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
