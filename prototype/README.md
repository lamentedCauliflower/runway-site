# The UI prototype

A prototype of runway-site's UI, made from [the design brief](../docs/design-brief.md): every page, both views of a list of Images, the interactions and the states. It is static HTML, CSS and one JavaScript module with no build step, served by a small Python server that needs nothing outside the standard library. It needs a current browser, and was tried in Chromium.

## Open it

On the samples, with nothing else running:

```sh
python3 prototype/serve.py
```

Open http://127.0.0.1:8000 and sign in as `ada@example.com` with the password `a long enough password`. `unverified@example.com` and `disabled@example.com` take the same password and are refused as the API refuses them.

The server fakes the API in memory from [`docs/design-brief-samples/`](../docs/design-brief-samples/), so a change lasts until it stops. Mail is printed in its terminal; open the link in it to verify an address, set a new password or confirm a new email address. The photographs are stand-ins it draws: a flat figure at each Rendition's size, in a colour picked by the Image's id.

The states that take some finding:

- **Paging and short pages.** `--page 3`, the default, gives pages of three, so every list pages by `next_cursor`, and a page that held a Hidden Image comes back short. `--page 100` gives each list in one page.
- **Loading.** `--delay 0.35`, the default, is how long each answer takes, in seconds; `--delay 3` gives time to watch the loading timer.
- **Hidden.** Image 5 is Hidden. It is on Ada's Tailoring Board, which counts two Saves and shows one, and among her Likes, which skip it.
- **Empty.** Knitwear is an empty Board. A new account has no Likes and no Boards.
- **Errors.** http://127.0.0.1:8000/fake/fault/502, `/504` or `/500` makes every catalogue read fail until http://127.0.0.1:8000/fake/fault/off; `--fault 502` starts that way. A wrong filter in the address, such as `/?kind=nope`, answers 400. Clearing the cookie while signed in gives the next call a 401.

Against the running backend:

```sh
devenv up
python3 prototype/serve.py --api http://127.0.0.1:8082
```

The server then passes `/api` through to the backend unchanged, so the prototype and the API share one origin, as the CSRF rules need. Mail goes to Mailpit at http://127.0.0.1:8025, and its links name the backend's port, 8082: open the same path and `#token=` on port 8000. Two things here are untested. The session cookie is `Secure`, and if a browser will not keep it on `http://127.0.0.1`, sign-in does not stick. The Season filter sends `season_year` and `season_term`, which wait on #64.

## The pages

| Address | Page |
| --- | --- |
| `/` | The Feed, with its filters in the address: `designer`, `category`, `gender`, `city`, `kind`, `season_year`, `season_term` and `order` |
| `/designers`, `/designers?q=` | The Designer index, and search |
| `/designers/1` | A Designer |
| `/collections/1`, `/collections/1?ic=` | A Collection, with one of its Image Collections |
| `/images/1` | An Image, with the rest of its show |
| `/likes` | My Likes |
| `/boards`, `/boards/2` | My Boards, and a Board |
| `/account` | The account: display name, password, email address, and deleting it |
| `/sign-in`, `/sign-up` | Sign-in, with the resend link for an unverified address, and sign-up |
| `/verify-email#token=` | Verifying an address |
| `/reset-password`, `/reset-password#token=` | Asking for a reset link, and setting the new password |
| `/confirm-email#token=` | Confirming a new email address, signed in |

Every list of Images has the two views, Grid and One at a time, switched from the dock; the choice is kept in the browser, and switching keeps the Image you were at in view.

## Why it looks like this

- **The colours are taken from [Bomb Rush Cyberfunk](https://en.wikipedia.org/wiki/Bomb_Rush_Cyberfunk)'s key art.** The ground is its afternoon sky, a dull teal, and the words are the green-black of its cel outlines. A teal ground tints how a photograph's colour reads, where the grey card it replaced did not.
- **One hue, the acid yellow of the tag sprayed across that art, marks what only the User sees**: their Likes, their Boards, their name and the Liked and Saved marks. A tag claims a wall for its writer. Nothing else is yellow.
- **Red, from the protagonist's cybernetic head, marks an error** and nothing else.
- **The words hang low and to the left**, from one line 6% of the width in. The dock at the bottom left holds where you are and the way to every page. On the Feed it reads its filters as a sentence, and each phrase opens its choices.
- **A Collection opens on its show as one long exposure**: the first looks laid over each other, each at 1/(n + 1), so the stack is their mean. A photograph comes up out of the dark as it arrives, and loading counts its seconds like a bulb exposure.
- **Where no photograph can show**, signed out, in an empty list and on an error, the words run along the arc a light leaves across a long exposure.
- **The type is [Anybody](fonts/OFL.txt)**, under the SIL Open Font License, at its widest for statements and its narrowest for look numbers.

## The files

`index.html`, `style.css` and `app.js` are the UI; `fonts/` holds Anybody. `serve.py` serves them, answers every other path with `index.html` so the mail links open their pages, and either proxies `/api` or fakes it.
