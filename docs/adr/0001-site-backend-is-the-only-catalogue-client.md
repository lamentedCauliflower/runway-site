# The site's backend is the only Client of the Catalogue API

The Catalogue API takes an API key on every `/v1` call, and the site shows nothing without sign-in. So the browser talks only to the site's backend, a JSON API under `/api` with an OpenAPI description, served from the same origin as the frontend. The backend holds the key of one Declared Client, calls the Catalogue API server-side, and adds to every Image it returns whether the signed-in User Likes it and which of their Boards hold it. The API is shaped by the catalogue and the Users' data, not by any screen, so the UI can be designed and built after it, in whatever the prototype is made with.

Rendition bytes are the exception: the browser loads them straight from the Catalogue API's `/v1/renditions/<sha256>` URLs, which need no key and are cached for a year (runway's ADR 0007).

## Considered Options

- The browser calls the Catalogue API itself: rejected. The key would ship to every browser, so anyone could read the catalogue without signing in, and the API would need CORS for the site.
- The backend proxies Rendition bytes too: rejected. It doubles the traffic through the backend for bytes that are already immutable and cacheable at runway's URL.

## Consequences

Whoever holds a Rendition's URL can open it without signing in. The URL is a sha256 and cannot be guessed, but it can be shared. We accepted that.
