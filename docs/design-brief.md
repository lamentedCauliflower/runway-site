# Design brief: the site's UI

For the Operator, who designs the UI and submits a prototype. It says what the UI must do and what the backend gives each page, not how anything looks: layout, type, colour, motion and the wording of the copy are the design's. Its words are those of [GLOSSARY.md](../GLOSSARY.md) and of [runway's glossary](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway/src/branch/main/GLOSSARY.md); the API is in [README.md](../README.md#the-api) and, path by path, in `GET /api/openapi.json`. Every sample below was taken from the running backend (`devenv up`, the sample catalogue) and is in [design-brief-samples/](design-brief-samples/).

## Who and what

The site is for fashion designers looking for inspiration. It is a Pinterest-like site on runway's catalogue of runway photography: an endless Feed of Images from every Designer and Collection, pages for each Designer, Collection and show, and a User's own Likes and Boards.

- **Nothing is visible without sign-in** ([ADR 0002](adr/0002-sign-in-required.md)): a signed-out visitor sees only the account pages. Every other page sends them to sign-in.
- **Likes and Boards are private** ([ADR 0004](adr/0004-likes-and-boards-are-private.md)): a User sees only their own, and never anything another User made. The Display name is shown to its User alone.
- **The UI is served from the same origin as the API**, which is JSON under `/api` ([ADR 0001](adr/0001-site-backend-is-the-only-catalogue-client.md)). The browser loads Rendition bytes straight from runway's URLs in each Image, which need no sign-in and are cached for a year.

## The Image item

Every list of Images, and every Cover, is made of the same item ([image.json](design-brief-samples/image.json)):

- `id`, and `position`: its 0-based place in its Image Collection, the order of the show.
- `image_collection`: its `id` and `kind`, one of `runway`, `details`, `atmosphere`, `backstage` or `lookbook`.
- `collection`: its `id`, `designer` (`id`, `name`), `season` (`year`, `term`), `category`, `gender` and `city` (`id`, `name`, `country`, or `null` when the catalogue does not know).
- `renditions`: `thumbnail` and `full`, each with an absolute `url`, `width` and `height` in pixels, `byte_size` and `content_type`. The thumbnail is at most 512 px on its longest side, aspect kept; the full Rendition is the photograph as the Source gave it. With both sizes known, a layout can reserve each Image's space before its bytes arrive.
- `liked`: whether the signed-in User Likes it.
- `board_ids`: the ids of the User's Boards that hold it, empty when none.

```json
{
  "id": 1,
  "position": 0,
  "image_collection": { "id": 1, "kind": "runway" },
  "collection": {
    "id": 1,
    "designer": { "id": 1, "name": "Aurora Vale" },
    "season": { "year": 2026, "term": "spring_summer" },
    "category": "ready_to_wear",
    "gender": "women",
    "city": { "id": 1, "name": "Paris", "country": "France" }
  },
  "renditions": {
    "thumbnail": {
      "url": "http://127.0.0.1:8080/v1/renditions/55864c55144cafcaa9885fed70b8e2ad952b0bb9489e2f41bfc9beef085a6af7",
      "width": 341, "height": 512, "byte_size": 296, "content_type": "image/svg+xml"
    },
    "full": {
      "url": "http://127.0.0.1:8080/v1/renditions/0ea163d2aefefe83071f65ecc1540edf9a1a5a5ef8d644fcc078235fc96b90a1",
      "width": 800, "height": 1200, "byte_size": 294, "content_type": "image/svg+xml"
    }
  },
  "liked": true,
  "board_ids": [1, 2]
}
```

The catalogue's values are codes; the UI names them:

| Field | Codes | Names |
| --- | --- | --- |
| `season.term` | `spring_summer`, `fall_winter`, `prefall`, `cruise`, `year_only` | Spring / Summer, Fall / Winter, Prefall, Cruise; `year_only` is the year alone, a Season of its own |
| `category` | `ready_to_wear`, `haute_couture`, `swim`, `bridal` | Ready-to-Wear, Haute Couture, Swim, Bridal |
| `gender` | `women`, `men` | Women, Men |
| `image_collection.kind` | `runway`, `details`, `atmosphere`, `backstage`, `lookbook` | Runway, Details, Atmosphere, Backstage, Lookbook |

The sample catalogue's Renditions are flat SVG placeholders of varied aspect ratios, and their URLs load only while the stack runs. Real thumbnails are JPEG. To design against real photographs, opt in to the firstVIEW crawl ([README](../README.md#crawling-firstview-instead-of-the-sample-catalogue)).

## Two views of a list of Images

Every list of Images (the Feed, an Image Collection's Images, My Likes, a Board's Saves) can be seen two ways, and the User switches between them without losing their place:

- **The grid**: an endless masonry grid of thumbnails, as Pinterest has. Each item keeps its aspect ratio from the thumbnail's `width` and `height`.
- **One at a time**: one full-size Image after another, as Instagram has, loading the full Rendition and showing the thumbnail until it arrives.

Both views page the same way: the first page has no cursor, and the next page sends the previous page's `next_cursor` as `cursor`, with the same order and filters as the first. `next_cursor: null` is the end of the list. From either view, every Image can be Liked, Saved, and opened on its Image page; its Designer and its Collection link to their pages.

## Pages

The paths of the frontend are the design's, except three that the site's mail links to (see [account pages](#account-pages)).

### The Feed

The page the site opens on. `GET /api/images` ([feed.json](design-brief-samples/feed.json), [feed-newest-all-kinds.json](design-brief-samples/feed-newest-all-kinds.json)), 25 Images a page.

- **Order** (`order`): `shuffle`, the default, a fresh random place to start each time the Feed is opened; or `newest`, newest Season first. The cursor carries the shuffle, so the next pages continue the same order; the UI sends the order and the filters again with each page.
- **Filters**, any of them together: `designer` (a Designer's id, so the filter needs a way to pick a Designer, such as the Designer search), `category`, `gender`, `city` (an id from `GET /api/cities`, [cities.json](design-brief-samples/cities.json)) and `kind`. Leave a filter the User has not set out of the query instead of sending it empty, as a browser's GET form would, and the same for `order` and `cursor`: the backend reads an empty `designer` or `city` as absent, but an empty `order` or `cursor` is a 400, and an empty `category`, `gender` or `kind` goes to the catalogue, which refuses it.
- **The Season filter** offers the Seasons that exist, newest first, from `GET /api/seasons` ([seasons.json](design-brief-samples/seasons.json)). `/api/images` does not take it yet: [#64](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway-site/issues/64) adds `season_year` and `season_term`, the `year` and `term` of a Season as `/api/seasons` lists it, each usable alone (a whole year, or one term across years), and a year or term the catalogue does not know is a 400 `invalid_filter` (see [Errors](#states)). Design it as if it were there.
- **Kind**: runway Images only by default, so details, atmosphere and backstage shots do not crowd the Feed. The User may pick another kind, or `kind=all` for every kind.
- Changing the order or a filter starts the list again from its first page. A filter that matches nothing gives an empty first page.

### The Designer index and search

`GET /api/designers` ([designers.json](design-brief-samples/designers.json)): every Designer, A to Z, 25 a page, each with its `id`, `name` and `cover`, an Image item that stands for it, or `null` when it has none.

`GET /api/designers?q=…` ([designers-search.json](design-brief-samples/designers-search.json)) ranks every Designer by how close its name is to the text, closest first: a search never comes back empty, and the best match leads. The cursor pages it like the index.

### A Designer

`GET /api/designers/{id}` ([designer.json](design-brief-samples/designer.json)): the Designer's `name` and `cover`, and all its `collections`, newest Season first, not paged. Each Collection has its `season`, `category`, `gender`, `city` and `cover`. A Designer has no description or other text. The Feed filtered by the Designer (`designer={id}`) is the way to see all its Images at once.

An id merged into another Designer answers with the survivor, whose `id` differs from the one asked for; a Hidden or unknown one is 404.

### A Collection

`GET /api/collections/{id}` ([collection.json](design-brief-samples/collection.json)): its `designer`, `season`, `category`, `gender`, `city`, `cover`, and its `image_collections`, each an `id` and a `kind`. A Collection may have one of each kind or several; the runway one is the show.

`GET /api/image-collections/{id}/images` ([image-collection-images.json](design-brief-samples/image-collection-images.json)): an Image Collection's Images in show order (`position` 0, 1, 2, …), paged, in either view. A real show has tens of looks; the sample's Image Collections have two.

### An Image

`GET /api/images/{id}` ([image.json](design-brief-samples/image.json)): the Image item, full size, with its Designer, its Collection (Season, Category, Gender, City), its kind and its place in the show, the User's Like and Boards, and the rest of its show in order from `GET /api/image-collections/{image_collection.id}/images`. The show is paged from its start: the API has no way to open it at a position.

### My Likes

`GET /api/likes` ([likes.json](design-brief-samples/likes.json), [likes-next.json](design-brief-samples/likes-next.json)): the User's Liked Images, newest Like first, 50 a page (`limit` takes 1 to 100). An Image un-Liked here leaves the list.

### My Boards

`GET /api/boards` ([boards.json](design-brief-samples/boards.json)): every Board of the User, not paged, most recently Saved to first, a Board with no Save last. Each has its `id`, `name`, `save_count` and `cover`: its newest Save, or `null` when it has none to show.

### A Board

`GET /api/boards/{id}/saves` ([board-saves.json](design-brief-samples/board-saves.json)): the Board's Images, newest Save first, paged like My Likes. Its name and count come from `GET /api/boards`, which has every Board; there is no read of one Board alone. Another User's Board, or one deleted, is 404 as if it never existed.

### Account pages

Signed out, the User sees only these. The backend's rules, and what the UI must say:

- **Sign up**: `POST /api/sign-up` with `email`, `display_name` (1 to 50 characters) and `password`; 202 `{"status": "accepted"}`. It answers the same whether or not the address has an account, so the page says only that a mail is on its way: a new address gets a verification link, an address with an account gets a notice instead.
- **Verify**: the mail links to `/verify-email#token=…`, valid for 24 hours. The page POSTs the token to `/api/verify-email`; 200 `{"status": "verified"}` and the User can sign in, or 422 `invalid_token` for a link unknown, used or expired. Asking for the mail again is `POST /api/verify-email/resend` with `email`, 202 whatever the address.
- **Sign in**: `POST /api/sign-in` with `email` and `password`; 200 with the User's `email` and `display_name` ([sign-in.json](design-brief-samples/sign-in.json)) and a session for 30 days. A wrong address or password is one 401 `invalid_credentials`, never saying which. A User not yet Verified gets 403 `email_not_verified` (offer the resend); a Disabled one 403 `user_disabled`. Failed sign-ins on one account wait longer after five.
- **Sign out**: `POST /api/sign-out`, from anywhere while signed in.
- **Reset a forgotten password**: `/reset-password` without a token asks for the address (`POST /api/password-reset`, 202 whatever the address). The mail links to `/reset-password#token=…`, valid for 1 hour, where the page asks for the new password and POSTs `token` and `new_password` to `/api/password-reset/confirm`. A reset ends every session, so the User signs in again. The mail telling a User their password changed also points to `/reset-password`.
- **The account** (signed in; `GET /api/me` gives `email` and `display_name`, [me.json](design-brief-samples/me.json)):
  - change the Display name: `PATCH /api/me` with `display_name`;
  - change the password: `PUT /api/me/password` with `current_password` and `new_password`; the User's other sessions end, this one stays;
  - change the email address: `POST /api/me/email` with the new `email`; nothing changes until the User follows the link mailed to the new address, `/confirm-email#token=…`, valid for 24 hours, which POSTs the token to `/api/me/email/confirm` and needs sign-in, so a signed-out User signs in first and comes back to it. The old address is told;
  - delete the account: `DELETE /api/me` with the `password`. Everything of the User's goes at once and for good, and they are signed out.

Passwords ([ADR 0003](adr/0003-email-and-password-sign-in.md), [research](research/accounts.md)): at least 15 characters, up to 1024, any characters, with no rules about digits or symbols. The sign-up, reset and change forms show a short guidance text, which the API also sends with every refusal (`guidance`), and a refused password says why (`password_too_short`, `password_too_long`, `password_too_common`). Password managers, autofill and paste must work, and showing the password while it is typed should be offered.

The three paths in mail, `/verify-email`, `/reset-password` and `/confirm-email`, are fixed: the page reads the token from `location.hash`, which the browser never sends to a server.

## Interactions

Each is one call. Liking, Saving and undoing either answer 204 with no body, and repeating one changes nothing, so the UI can show the change at once and send the call behind it.

- **Like** and **un-Like**: `PUT` and `DELETE /api/images/{id}/like`.
- **Save** to one or more Boards: `PUT /api/boards/{board}/saves/{image}` per Board; **remove** from one: `DELETE` on the same path. The Image's `board_ids` says which Boards already hold it.
- **Create a Board while Saving**: `POST /api/boards` with `name` (1 to 100 characters, 201 with the Board's `id` and `name`), then Save to it. A name the User already has is 409 `board_name_taken`.
- **Rename** a Board: `PATCH /api/boards/{id}` with `name`; the same 409 for a name taken.
- **Delete** a Board: `DELETE /api/boards/{id}`. Its Saves go with it, and the Images stay Liked and on other Boards. It cannot be undone.

Saves have no notes and a Board has no order but newest first.

## States

- **Loading**: the first page of a list, and the next page as the User nears the end. Image bytes load after the item, from runway's URL.
- **The end of a list**: `next_cursor: null`.
- **A short page**: My Likes and a Board leave out Images runway has Hidden, so a page can hold fewer items than asked, or none, with a `next_cursor` that still goes on. The UI keeps loading until `next_cursor` is `null`. [likes-next.json](design-brief-samples/likes-next.json) is short for this reason.
- **Empty**: no Likes yet; no Boards yet (`{"items": []}`); a Board with no Saves (`cover: null`, `save_count: 0`); a Feed whose filters match nothing.
- **An Image that vanished (Hidden)**: runway's Admins can hide an Image, a Collection or a Designer. It disappears from every list, Likes and Boards included, without an error, and comes back if it is unhidden; its page is 404. A Board's `save_count` still counts it, so the count can exceed the Images shown: Tailoring in [boards.json](design-brief-samples/boards.json) counts 2 and shows 1. A Collection or Designer with no visible Image has a `null` cover.
- **Signed out**: any call answers 401 `unauthorized` once the session ends (after 30 days, sign-out on this browser, a password change or reset elsewhere, or a Disabled User). The UI goes to sign-in and comes back to where the User was.
- **Errors**: every failure has the body `{"error": {"code", "message"}}`, with `guidance` on a refused password.
  - 400 for a query or path the API cannot read: a broken, stale or hand-edited link, not a failure of the site. The UI says the link is wrong and offers the page without it, such as the Feed unfiltered or a list from its first page.
    - `invalid_filter`: a Feed filter value the API does not take: a `designer` or `city` that is not an id, and, once [#64](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway-site/issues/64) is done, a `category`, `gender`, `kind` or Season the catalogue does not know (today those answer 502, below).
    - `invalid_order`: an `order` other than `shuffle` or `newest`.
    - `invalid_cursor`: a `cursor` this site did not give out, on the Feed, an Image Collection's Images, My Likes or a Board, and after #64 on the Designer index too.
    - `invalid_limit`: a `limit` outside 1 to 100, on My Likes or a Board.
    - `invalid_image`: an Image id of 0 or less, when Liking, un-Liking or Saving.
  - 403 `cross_site_request` and 415 `unsupported_media_type`: a `POST`, `PUT`, `PATCH` or `DELETE` that did not come from the site's own origin, or whose body is not `application/json`. They are not states to design: the UI meets neither when it is served from the API's origin and sends JSON. A prototype running against `devenv up` must be served from that origin too, or through a proxy that serves it and `/api` from one origin, since the backend sends no CORS headers.
  - 404 `not_found`: an Image, Collection, Designer or Board that does not exist, is Hidden, or is another User's.
  - 409 `board_name_taken`; 422 for a refused field (`invalid_email`, `invalid_display_name`, `invalid_name`, `wrong_password`, `email_taken`, `invalid_token`, the password codes).
  - 429 `too_many_requests` with `Retry-After` in seconds, on sign-up, sign-in, the resend and the reset request, which are limited per email address and per IP address.
  - 502 `catalogue_failure` and 504 `catalogue_timeout`: the catalogue is down, failing or too slow. Every catalogue page can fail this way, and so can My Likes, My Boards and a Board, which show catalogue Images; Likes, Saves and Board changes still work. Offer to try again. Until #64 is done, a `category`, `gender` or `kind` the catalogue refuses also answers 502; design it as the 400 `invalid_filter` #64 makes it.
  - 500 `internal`.

```json
{"error": {"code": "board_name_taken", "message": "you already have a Board of that name"}}
{"error": {"code": "password_too_common", "message": "the password is too common or has appeared in a data breach; choose a different one", "guidance": "Choose a long password you do not use anywhere else, at least 15 characters; a password manager can make and remember one for you."}}
```

## The limits of v1

Out of scope, so the prototype leaves them out ([ADR 0004](adr/0004-likes-and-boards-are-private.md) and the Out of Scope of the backend and data PRDs, [#3](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway-site/issues/3) and [#2](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway-site/issues/2)):

- no sharing of Boards or Images, no public Boards and no public profiles;
- no Like counts, nor any count of how many Users did anything;
- no following Designers or Users, no recommendations, and no ranking of the Feed by Likes;
- no notes on Saves and no reordering of a Board;
- no admin screens, moderation or reporting: a User is Disabled from the host's command line;
- no sign-in with Google, Apple or passkeys, and no CAPTCHA.

## What to deliver

A prototype, in any form: static HTML, CSS and JavaScript, or a framework. It has every page above, both views of a list of Images, the interactions and the states, and runs on the samples in [design-brief-samples/](design-brief-samples/) or against `devenv up`. Submit it as a pull request that adds `prototype/` to runway-site, with a README saying how to open it.

What follows it: an issue in `config`, assigned to the Operator, to add a frontend planner and implementer suited to the prototype's technology; then a PRD that wires the prototype to `/api` and serves it from the backend's origin at `/` ([ADR 0001](adr/0001-site-backend-is-the-only-catalogue-client.md)).
