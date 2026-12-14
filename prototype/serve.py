#!/usr/bin/env python3
"""Serve the prototype and its API from one origin, as the site will be.

    python3 prototype/serve.py                              # the API faked from the samples
    python3 prototype/serve.py --api http://127.0.0.1:8082  # the API of `devenv up`

Every path outside /api that is not a file of the prototype answers index.html,
so the paths in the site's mail open the app. Standard library only.
"""

import argparse
import base64
import difflib
import hashlib
import json
import mimetypes
import random
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

HERE = Path(__file__).resolve().parent
SAMPLES = HERE.parent / "docs" / "design-brief-samples"
TERMS = ["year_only", "cruise", "spring_summer", "prefall", "fall_winter"]  # a year's Seasons, oldest first
CATEGORIES = {"ready_to_wear", "haute_couture", "swim", "bridal"}
GENDERS = {"women", "men"}
KINDS = {"runway", "details", "atmosphere", "backstage", "lookbook"}
GUIDANCE = (
    "Choose a long password you do not use anywhere else, at least 15 characters; "
    "a password manager can make and remember one for you."
)
COMMON = {"passwordpassword", "123456789012345", "qwertyuiopasdfgh", "iloveyouiloveyou"}  # stands in for the blocklist
SESSION = "fake-session"
PALETTE = ["#2f4858", "#33658a", "#86bbd8", "#f6ae2d", "#f26419"]  # the sample catalogue's colours


class Refusal(Exception):
    def __init__(self, status, code, message, guidance=None, retry_after=None):
        super().__init__(message)
        self.status, self.code, self.message = status, code, message
        self.guidance, self.retry_after = guidance, retry_after


def sample(name):
    return json.loads((SAMPLES / name).read_text())


def cursor_out(offset, seed=None):
    return base64.urlsafe_b64encode(json.dumps([offset, seed]).encode()).decode().rstrip("=")


def cursor_in(value):
    if value is None:
        return 0, None
    try:
        offset, seed = json.loads(base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)))
        if isinstance(offset, int) and offset >= 0:
            return offset, seed
    except (ValueError, TypeError):
        pass
    raise Refusal(400, "invalid_cursor", "cursor is not one this site gave out")


def stand_in(image, size):
    """A placeholder Rendition: a flat figure in a colour picked by the Image's id, so the grid,
    the show and its long exposure read as runway photographs would."""
    r = image["renditions"][size]
    w, h, kind = r["width"], r["height"], image["image_collection"]["kind"]
    rnd = random.Random(image["id"])
    colour = PALETTE[image["id"] % len(PALETTE)]
    zoom = {"details": 2.6, "backstage": 1.35, "atmosphere": 0.45}.get(kind, 1)
    fh = h * 0.86 * zoom  # the figure, nine heads tall
    u = fh / 9
    x = w / 2 + rnd.uniform(-0.04, 0.04) * w
    top = {"details": -0.9 * u, "atmosphere": h * 0.4}.get(kind, h * 0.07)
    hem = rnd.choice([5.6, 7.0, 8.4])
    sway = rnd.uniform(0.6, 2.2) * u
    skin = rnd.choice(["#8d5a3b", "#c58c62", "#e2b48f", "#5b3a29"])
    back = rnd.choice(["#d8d4cc", "#2b2b2e", "#bcc3c9", "#e9e4da"])
    if rnd.random() < 0.35:
        legs = f'<path d="M{x-.9*u},{top+4*u} L{x-1.1*u},{top+9*u} L{x-.2*u},{top+9*u} L{x},{top+5*u} L{x+.2*u},{top+9*u} L{x+1.1*u},{top+9*u} L{x+.9*u},{top+4*u}Z" fill="{colour}"/>'
        hem = 4.2
    else:
        legs = f'<rect x="{x-.6*u}" y="{top+4*u}" width="{.35*u}" height="{5*u}" fill="{skin}"/><rect x="{x+.25*u}" y="{top+4*u}" width="{.35*u}" height="{5*u}" fill="{skin}"/>'
    body = (
        f'<path d="M{x-1.1*u},{top+1.5*u} L{x+1.1*u},{top+1.5*u} L{x+.8*u},{top+3.3*u} '
        f'L{x+sway},{top+hem*u} L{x-sway},{top+hem*u} L{x-.8*u},{top+3.3*u}Z" fill="{colour}"/>'
    )
    arms = (
        f'<rect x="{x-1.45*u}" y="{top+1.6*u}" width="{.32*u}" height="{2.6*u}" fill="{skin}" transform="rotate(6 {x-1.3*u} {top+1.6*u})"/>'
        f'<rect x="{x+1.13*u}" y="{top+1.6*u}" width="{.32*u}" height="{2.6*u}" fill="{skin}" transform="rotate(-6 {x+1.3*u} {top+1.6*u})"/>'
    )
    head = f'<ellipse cx="{x}" cy="{top+.5*u}" rx="{.36*u}" ry="{.5*u}" fill="{skin}"/><rect x="{x-.12*u}" y="{top+.9*u}" width="{.24*u}" height="{.7*u}" fill="{skin}"/>'
    floor = f'<rect x="0" y="{top+9*u}" width="{w}" height="{h}" fill="#000" opacity=".18"/>' if zoom <= 1 else ""
    label = f'{kind} · image {image["id"]} · {size}'
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
        f'<rect width="{w}" height="{h}" fill="{back}"/>{floor}{legs}{arms}{body}{head}'
        f'<text x="{w*.03}" y="{h*.97}" font-family="sans-serif" font-size="{max(9, w/42):.0f}" fill="#888">{label}</text></svg>'
    )


class Fake:
    """The API faked in memory from docs/design-brief-samples, with the sample User's
    Likes and Boards. Pages are short, so the samples' few Images take several."""

    def __init__(self, page, delay, fault):
        self.page, self.delay, self.fault = page, delay, fault
        self.lock = threading.Lock()
        self.clock = 0
        self.images = {}
        for name in ("feed-newest-all-kinds.json", "feed.json", "likes.json", "likes-next.json", "image.json"):
            data = sample(name)
            for item in data.get("items", [data]):
                image = {k: v for k, v in item.items() if k not in ("liked", "board_ids")}
                for size in ("thumbnail", "full"):
                    image["renditions"][size]["url"] = f"/fake/renditions/{item['id']}/{size}.svg"
                self.images[item["id"]] = image
        self.collections, self.ics = {}, {}
        for image in self.images.values():
            self.collections.setdefault(image["collection"]["id"], image["collection"])
            ic = image["image_collection"]
            self.ics.setdefault(ic["id"], {**ic, "collection": image["collection"]["id"]})
        self.designers = {d["id"]: d["name"] for d in sample("designers.json")["items"]}
        self.merged = {6: 1}  # Designer 6 was merged into 1: asking for it answers with 1
        self.cities = sample("cities.json")["items"]
        self.seasons = sample("seasons.json")["items"]
        # Image 5, look 1 of Aurora Vale's Fall / Winter 2025 show, is Hidden in the
        # sample catalogue: Tailoring still counts it, and My Likes leave it out.
        self.users = {
            1: self.user("ada@example.com", "Ada L.", likes=[1, 5, 17, 13],
                         boards={1: ("Tailoring", [5, 1]), 2: ("Colour", [9, 1]), 3: ("Knitwear", [])}),
            2: self.user("unverified@example.com", "Una", verified=False),
            3: self.user("disabled@example.com", "Dee", disabled=True),
        }
        self.next_user, self.next_board = 4, 4
        self.sessions, self.tokens, self.hits = {}, {}, {}

    def tick(self):
        self.clock += 1
        return self.clock

    def user(self, email, name, likes=(), boards=None, verified=True, disabled=False):
        u = {"email": email, "display_name": name, "password": "a long enough password",
             "verified": verified, "disabled": disabled, "likes": {}, "boards": {}}
        for i in likes:
            u["likes"][i] = self.tick()
        for bid, (bname, saves) in (boards or {}).items():
            u["boards"][bid] = {"name": bname, "saves": {i: self.tick() for i in saves}}
        return u

    # --- the catalogue -------------------------------------------------------

    def item(self, u, i):
        return {**self.images[i], "liked": i in u["likes"],
                "board_ids": sorted(b for b, board in u["boards"].items() if i in board["saves"])}

    def paged(self, u, ids, offset, size, seed=None):
        more = offset + size < len(ids)
        return {"items": [self.item(u, i) for i in ids[offset:offset + size] if i in self.images],
                "next_cursor": cursor_out(offset + size, seed) if more else None}

    def newest(self, i):
        img = self.images[i]
        s = img["collection"]["season"]
        return (-s["year"], -TERMS.index(s["term"]), -img["collection"]["id"],
                img["image_collection"]["id"], img["position"])

    def cover(self, u, cid):
        ids = [i for i, img in self.images.items() if img["collection"]["id"] == cid]
        ids.sort(key=lambda i: (self.images[i]["image_collection"]["kind"] != "runway",
                                self.images[i]["image_collection"]["id"], self.images[i]["position"]))
        return self.item(u, ids[0]) if ids else None

    def collection(self, u, cid):
        return {**self.collections[cid], "cover": self.cover(u, cid)}

    def designer_collections(self, did):
        cs = [c for c in self.collections.values() if c["designer"]["id"] == did]
        return sorted(cs, key=lambda c: (-c["season"]["year"], -TERMS.index(c["season"]["term"]), -c["id"]))

    def designer_cover(self, u, did):
        cs = self.designer_collections(did)
        return self.cover(u, cs[0]["id"]) if cs else None

    def feed(self, u, q, _):
        order = q.get("order", "shuffle")
        if order not in ("shuffle", "newest"):
            raise Refusal(400, "invalid_order", f"order must be shuffle or newest: {order!r}")

        def ident(key):
            v = q.get(key, "")
            if v and not re.fullmatch(r"\d+", v):
                raise Refusal(400, "invalid_filter", f"{key} must be an id: {v!r}")
            return int(v) if v else None

        def code(key, allowed):
            if key in q and q[key] not in allowed:
                raise Refusal(400, "invalid_filter", f"the catalogue has no {key} {q[key]!r}")
            return q.get(key)

        designer, city = ident("designer"), ident("city")
        category, gender = code("category", CATEGORIES), code("gender", GENDERS)
        kind = code("kind", KINDS | {"all"}) or "runway"
        year = code("season_year", {str(s["year"]) for s in self.seasons})
        term = code("season_term", set(TERMS))
        ids = [i for i, img in self.images.items() if
               (kind == "all" or img["image_collection"]["kind"] == kind)
               and designer in (None, img["collection"]["designer"]["id"])
               and city in (None, (img["collection"]["city"] or {}).get("id"))
               and category in (None, img["collection"]["category"])
               and gender in (None, img["collection"]["gender"])
               and year in (None, str(img["collection"]["season"]["year"]))
               and term in (None, img["collection"]["season"]["term"])]
        offset, seed = cursor_in(q.get("cursor"))
        if order == "newest":
            ids.sort(key=self.newest)
        else:
            seed = seed if seed is not None else random.getrandbits(32)
            ids.sort(key=lambda i: hashlib.sha256(f"{seed}:{i}".encode()).digest())
        return 200, self.paged(u, ids, offset, self.page, seed)

    def image(self, u, q, _, iid):
        if int(iid) not in self.images:
            raise Refusal(404, "not_found", "the catalogue has no such page")
        return 200, self.item(u, int(iid))

    def designer_list(self, u, q, _):
        offset, _seed = cursor_in(q.get("cursor"))
        text = q.get("q", "").strip().lower()
        ids = sorted(self.designers, key=lambda d: self.designers[d].lower())
        if text:
            ids.sort(key=lambda d: (not self.designers[d].lower().startswith(text),
                                    -difflib.SequenceMatcher(None, text, self.designers[d].lower()).ratio()))
        more = offset + self.page < len(ids)
        return 200, {"items": [{"id": d, "name": self.designers[d], "cover": self.designer_cover(u, d)}
                               for d in ids[offset:offset + self.page]],
                     "next_cursor": cursor_out(offset + self.page) if more else None}

    def designer(self, u, q, _, did):
        did = self.merged.get(int(did), int(did))
        if did not in self.designers:
            raise Refusal(404, "not_found", "the catalogue has no such page")
        return 200, {"id": did, "name": self.designers[did], "cover": self.designer_cover(u, did),
                     "collections": [self.collection(u, c["id"]) for c in self.designer_collections(did)]}

    def collection_page(self, u, q, _, cid):
        if int(cid) not in self.collections:
            raise Refusal(404, "not_found", "the catalogue has no such page")
        ics = sorted((ic for ic in self.ics.values() if ic["collection"] == int(cid)), key=lambda ic: ic["id"])
        return 200, {**self.collection(u, int(cid)), "image_collections": [{"id": ic["id"], "kind": ic["kind"]} for ic in ics]}

    def ic_images(self, u, q, _, icid):
        if int(icid) not in self.ics:
            raise Refusal(404, "not_found", "the catalogue has no such page")
        offset, _seed = cursor_in(q.get("cursor"))
        ids = sorted((i for i, img in self.images.items() if img["image_collection"]["id"] == int(icid)),
                     key=lambda i: self.images[i]["position"])
        return 200, self.paged(u, ids, offset, self.page)

    def cities_list(self, u, q, _):
        return 200, {"items": self.cities, "next_cursor": None}

    def seasons_list(self, u, q, _):
        return 200, {"items": self.seasons, "next_cursor": None}

    # --- Likes and Boards ----------------------------------------------------

    def limit(self, q):
        v = q.get("limit")
        if v is None or v == "":
            return self.page
        if not re.fullmatch(r"\d+", v) or not 1 <= int(v) <= 100:
            raise Refusal(400, "invalid_limit", f"limit must be 1 to 100: {v!r}")
        return int(v)

    def positive(self, iid):
        if int(iid) <= 0:
            raise Refusal(400, "invalid_image", "an Image id is positive")
        return int(iid)

    def like(self, u, q, _, iid):
        u["likes"].setdefault(self.positive(iid), self.tick())
        return 204, None

    def unlike(self, u, q, _, iid):
        u["likes"].pop(self.positive(iid), None)
        return 204, None

    def likes(self, u, q, _):
        offset, _seed = cursor_in(q.get("cursor"))
        ids = sorted(u["likes"], key=lambda i: -u["likes"][i])
        return 200, self.paged(u, ids, offset, self.limit(q))

    def board_of(self, u, bid):
        if int(bid) not in u["boards"]:
            raise Refusal(404, "not_found", "no such Board")
        return u["boards"][int(bid)]

    def board_name(self, u, body, bid=None):
        name = str(body.get("name", "")).strip()
        if not 1 <= len(name) <= 100:
            raise Refusal(422, "invalid_name", "a Board name is 1 to 100 characters")
        if any(b["name"].lower() == name.lower() for i, b in u["boards"].items() if i != bid):
            raise Refusal(409, "board_name_taken", "you already have a Board of that name")
        return name

    def boards(self, u, q, _):
        def last(b):
            return max(b["saves"].values(), default=-1)
        items = []
        for bid, b in sorted(u["boards"].items(), key=lambda kv: -last(kv[1])):
            shown = sorted((i for i in b["saves"] if i in self.images), key=lambda i: -b["saves"][i])
            items.append({"id": bid, "name": b["name"], "save_count": len(b["saves"]),
                          "cover": self.item(u, shown[0]) if shown else None})
        return 200, {"items": items}

    def board_create(self, u, q, body):
        name = self.board_name(u, body)
        bid, self.next_board = self.next_board, self.next_board + 1
        u["boards"][bid] = {"name": name, "saves": {}}
        return 201, {"id": bid, "name": name}

    def board_rename(self, u, q, body, bid):
        board = self.board_of(u, bid)
        board["name"] = self.board_name(u, body, int(bid))
        return 200, {"id": int(bid), "name": board["name"]}

    def board_delete(self, u, q, _, bid):
        self.board_of(u, bid)
        del u["boards"][int(bid)]
        return 204, None

    def board_saves(self, u, q, _, bid):
        board = self.board_of(u, bid)
        offset, _seed = cursor_in(q.get("cursor"))
        ids = sorted(board["saves"], key=lambda i: -board["saves"][i])
        return 200, self.paged(u, ids, offset, self.limit(q))

    def save(self, u, q, _, bid, iid):
        self.board_of(u, bid)["saves"].setdefault(self.positive(iid), self.tick())
        return 204, None

    def unsave(self, u, q, _, bid, iid):
        self.board_of(u, bid)["saves"].pop(self.positive(iid), None)
        return 204, None

    # --- accounts ------------------------------------------------------------

    def by_email(self, email):
        return next((uid for uid, u in self.users.items() if u["email"] == email.strip().lower()), None)

    def throttle(self, endpoint, email):
        key, now = (endpoint, email.strip().lower()), time.time()
        hits = [t for t in self.hits.get(key, []) if now - t < 900]
        if len(hits) >= 5:
            raise Refusal(429, "too_many_requests", "too many requests; try again later",
                          retry_after=int(900 - (now - hits[0])) + 1)
        self.hits[key] = hits + [now]

    def mail(self, to, text):
        print(f"\n  ✉  to {to}: {text}\n", flush=True)

    def token(self, purpose, uid, hours, extra=None):
        t = secrets.token_urlsafe(24)
        self.tokens[t] = (purpose, uid, time.time() + hours * 3600, extra)
        return t

    def redeem(self, purpose, body):
        t = self.tokens.pop(str(body.get("token", "")), None)
        if not t or t[0] != purpose or t[2] < time.time() or t[1] not in self.users:
            raise Refusal(422, "invalid_token", "the link is unknown, used or expired")
        return t

    @staticmethod
    def email_ok(email):
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
            raise Refusal(422, "invalid_email", "the email address is not valid")
        return email.lower()

    @staticmethod
    def password_ok(password, email):
        if len(password) < 15:
            raise Refusal(422, "password_too_short", "the password must be at least 15 characters", GUIDANCE)
        if len(password) > 1024:
            raise Refusal(422, "password_too_long", "the password must be at most 1024 characters", GUIDANCE)
        if password.lower() in {email.lower(), email.split("@")[0].lower()}:
            raise Refusal(422, "password_too_common", "the password must not be your email address or its local part", GUIDANCE)
        if password.lower() in COMMON | {"runway-site"}:
            raise Refusal(422, "password_too_common",
                          "the password is too common or has appeared in a data breach; choose a different one", GUIDANCE)
        return password

    @staticmethod
    def display_name_ok(name):
        name = str(name).strip()
        if not 1 <= len(name) <= 50:
            raise Refusal(422, "invalid_display_name", "the Display name must be 1 to 50 characters")
        return name

    def sign_up(self, base, body):
        email = self.email_ok(str(body.get("email", "")).strip())
        name = self.display_name_ok(body.get("display_name", ""))
        password = self.password_ok(str(body.get("password", "")), email)
        self.throttle("sign-up", email)
        if self.by_email(email):
            self.mail(email, "someone tried to sign up with this address, which already has an account")
        else:
            uid, self.next_user = self.next_user, self.next_user + 1
            self.users[uid] = {**self.user(email, name, verified=False), "password": password}
            self.mail(email, f"verify at {base}/verify-email#token={self.token('verify', uid, 24)}")
        return 202, {"status": "accepted"}

    def verify(self, base, body):
        _, uid, _, _ = self.redeem("verify", body)
        self.users[uid]["verified"] = True
        return 200, {"status": "verified"}

    def resend(self, base, body):
        email = str(body.get("email", ""))
        self.throttle("resend", email)
        uid = self.by_email(email)
        if uid and not self.users[uid]["verified"]:
            self.mail(email, f"verify at {base}/verify-email#token={self.token('verify', uid, 24)}")
        return 202, {"status": "accepted"}

    def sign_in(self, base, body):
        email, password = str(body.get("email", "")), str(body.get("password", ""))
        self.throttle("sign-in", email)
        uid = self.by_email(email)
        if not uid or self.users[uid]["password"] != password:
            raise Refusal(401, "invalid_credentials", "the email address or password is incorrect")
        u = self.users[uid]
        if not u["verified"]:
            raise Refusal(403, "email_not_verified", "verify your email address before signing in")
        if u["disabled"]:
            raise Refusal(403, "user_disabled", "this account is disabled")
        return 200, {"email": u["email"], "display_name": u["display_name"]}, self.session(uid)

    def session(self, uid):
        token = secrets.token_urlsafe(24)
        self.sessions[token] = uid
        return [("Set-Cookie", f"{SESSION}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000")]

    def end_sessions(self, uid, keep=None):
        self.sessions = {t: s for t, s in self.sessions.items() if s != uid or t == keep}

    def reset(self, base, body):
        email = str(body.get("email", ""))
        self.throttle("reset", email)
        uid = self.by_email(email)
        if uid:
            self.mail(email, f"choose a new password at {base}/reset-password#token={self.token('reset', uid, 1)}")
        return 202, {"status": "accepted"}

    def reset_confirm(self, base, body):
        _, uid, _, _ = self.redeem("reset", body)
        u = self.users[uid]
        u["password"] = self.password_ok(str(body.get("new_password", "")), u["email"])
        self.end_sessions(uid)
        self.mail(u["email"], f"your password was changed; if it was not you, reset it at {base}/reset-password")
        return 200, {"status": "reset"}

    def sign_out(self, u, q, body, token=None):
        self.sessions.pop(token, None)
        return 204, None, [("Set-Cookie", f"{SESSION}=; Path=/; Max-Age=0")]

    def me(self, u, q, body):
        return 200, {"email": u["email"], "display_name": u["display_name"]}

    def me_rename(self, u, q, body):
        u["display_name"] = self.display_name_ok(body.get("display_name", ""))
        return 200, {"email": u["email"], "display_name": u["display_name"]}

    def me_password(self, u, q, body, token=None):
        if body.get("current_password") != u["password"]:
            raise Refusal(422, "wrong_password", "the password is incorrect")
        u["password"] = self.password_ok(str(body.get("new_password", "")), u["email"])
        uid = self.sessions[token]
        self.end_sessions(uid)
        return 200, {"email": u["email"], "display_name": u["display_name"]}, self.session(uid)

    def me_delete(self, u, q, body, token=None):
        if body.get("password") != u["password"]:
            raise Refusal(422, "wrong_password", "the password is incorrect")
        uid = self.sessions[token]
        self.end_sessions(uid)
        del self.users[uid]
        return 204, None, [("Set-Cookie", f"{SESSION}=; Path=/; Max-Age=0")]

    def me_email(self, u, q, body, token=None, base=""):
        email = self.email_ok(str(body.get("email", "")).strip())
        self.mail(email, f"confirm this address at {base}/confirm-email#token={self.token('email', self.sessions[token], 24, email)}")
        self.mail(u["email"], f"someone asked to move this account to {email}")
        return 202, {"status": "accepted"}

    def me_email_confirm(self, u, q, body, token=None, base=""):
        _, uid, _, email = self.redeem("email", body)
        if uid != self.sessions[token]:
            raise Refusal(422, "invalid_token", "the link is unknown, used or expired")
        if self.by_email(email):
            raise Refusal(422, "email_taken", "the email address is no longer available")
        u["email"] = email
        return 200, {"status": "changed", "email": email}


# The routes: method, path, handler name, and whether it reads the catalogue
# (so --fault and /fake/fault make it fail as the catalogue would).
OPEN = {"sign_up", "verify", "resend", "sign_in", "reset", "reset_confirm"}
NEEDS_TOKEN = {"sign_out", "me_password", "me_delete", "me_email", "me_email_confirm"}
NEEDS_BASE = {"me_email", "me_email_confirm"}
ROUTES = [
    ("GET", r"/api/images", "feed", True),
    ("GET", r"/api/images/(-?\d+)", "image", True),
    ("PUT", r"/api/images/(-?\d+)/like", "like", False),
    ("DELETE", r"/api/images/(-?\d+)/like", "unlike", False),
    ("GET", r"/api/likes", "likes", True),
    ("GET", r"/api/cities", "cities_list", True),
    ("GET", r"/api/seasons", "seasons_list", True),
    ("GET", r"/api/designers", "designer_list", True),
    ("GET", r"/api/designers/(\d+)", "designer", True),
    ("GET", r"/api/collections/(\d+)", "collection_page", True),
    ("GET", r"/api/image-collections/(\d+)/images", "ic_images", True),
    ("GET", r"/api/boards", "boards", True),
    ("POST", r"/api/boards", "board_create", False),
    ("PATCH", r"/api/boards/(\d+)", "board_rename", False),
    ("DELETE", r"/api/boards/(\d+)", "board_delete", False),
    ("GET", r"/api/boards/(\d+)/saves", "board_saves", True),
    ("PUT", r"/api/boards/(\d+)/saves/(-?\d+)", "save", False),
    ("DELETE", r"/api/boards/(\d+)/saves/(-?\d+)", "unsave", False),
    ("POST", r"/api/sign-up", "sign_up", False),
    ("POST", r"/api/verify-email", "verify", False),
    ("POST", r"/api/verify-email/resend", "resend", False),
    ("POST", r"/api/sign-in", "sign_in", False),
    ("POST", r"/api/password-reset", "reset", False),
    ("POST", r"/api/password-reset/confirm", "reset_confirm", False),
    ("POST", r"/api/sign-out", "sign_out", False),
    ("GET", r"/api/me", "me", False),
    ("PATCH", r"/api/me", "me_rename", False),
    ("DELETE", r"/api/me", "me_delete", False),
    ("PUT", r"/api/me/password", "me_password", False),
    ("POST", r"/api/me/email", "me_email", False),
    ("POST", r"/api/me/email/confirm", "me_email_confirm", False),
]
FAULTS = {
    "502": (502, "catalogue_failure", "the catalogue could not be read"),
    "504": (504, "catalogue_timeout", "the catalogue did not answer in time"),
    "500": (500, "internal", "the request could not be completed"),
}


class Handler(BaseHTTPRequestHandler):
    api = None  # the backend's base URL, or None to fake it
    fake = None

    def do_GET(self):
        self.route()

    do_POST = do_PUT = do_PATCH = do_DELETE = do_GET

    def route(self):
        path = urlsplit(self.path).path
        if path.startswith("/api"):
            return self.proxy() if self.api else self.faked()
        if path.startswith("/fake/") and self.fake:
            return self.fake_extra(path)
        self.static(path)

    def send(self, status, body=b"", ctype="application/json", headers=()):
        self.send_response(status)
        if body:
            self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        if not any(k.lower() == "cache-control" for k, _ in headers):
            self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def static(self, path):
        file = (HERE / path.lstrip("/")).resolve()
        if not (file.is_relative_to(HERE) and file.is_file()):
            file = HERE / "index.html"
        types = {".js": "text/javascript", ".woff2": "font/woff2", ".css": "text/css", ".html": "text/html"}
        ctype = types.get(file.suffix) or mimetypes.guess_type(file.name)[0] or "application/octet-stream"
        self.send(200, file.read_bytes(), ctype + ("; charset=utf-8" if ctype.startswith("text/") else ""))

    def proxy(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0)) or None
        skip = {"host", "connection", "accept-encoding", "content-length"}
        headers = {k: v for k, v in self.headers.items() if k.lower() not in skip}
        request = urllib.request.Request(self.api + self.path, data=body, method=self.command, headers=headers)
        try:
            response = urllib.request.urlopen(request, timeout=60)
        except urllib.error.HTTPError as e:
            response = e
        except urllib.error.URLError as e:
            message = f"serve.py could not reach {self.api}: {e.reason}"
            return self.send(502, json.dumps({"error": {"code": "internal", "message": message}}).encode())
        data = response.read()
        drop = {"transfer-encoding", "connection", "content-length", "date", "server", "content-type"}
        self.send(response.getcode(), data, response.headers.get("Content-Type", "application/json"),
                  [(k, v) for k, v in response.headers.items() if k.lower() not in drop])

    def faked(self):
        f = self.fake
        time.sleep(f.delay)
        parts = urlsplit(self.path)
        query = dict(parse_qsl(parts.query, keep_blank_values=True))
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        cookie = SimpleCookie(self.headers.get("Cookie", ""))
        token = cookie[SESSION].value if SESSION in cookie else None
        try:
            if self.command not in ("GET", "HEAD"):
                if self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin":
                    raise Refusal(403, "cross_site_request", "the request did not come from this site")
                if raw and not self.headers.get("Content-Type", "").startswith("application/json"):
                    raise Refusal(415, "unsupported_media_type", "the body must be application/json")
            try:
                body = json.loads(raw) if raw else {}
            except ValueError:
                raise Refusal(400, "invalid_body", "the body is not JSON") from None
            for method, pattern, name, reads in ROUTES:
                m = re.fullmatch(pattern, parts.path)
                if m and method == self.command:
                    break
            else:
                raise Refusal(401, "unauthorized", "sign in first")
            with f.lock:
                base = f"http://{self.headers.get('Host')}"
                if name in OPEN:
                    result = getattr(f, name)(base, body)
                else:
                    uid = f.sessions.get(token)
                    if uid not in f.users or f.users[uid]["disabled"]:
                        raise Refusal(401, "unauthorized", "sign in first")
                    if reads and f.fault:
                        raise Refusal(*FAULTS[f.fault])
                    extra = {"token": token} if name in NEEDS_TOKEN else {}
                    if name in NEEDS_BASE:
                        extra["base"] = base
                    result = getattr(f, name)(f.users[uid], query, body, *m.groups(), **extra)
            status, payload, *headers = result
            self.send(status, json.dumps(payload).encode() if payload is not None else b"",
                      headers=headers[0] if headers else ())
        except Refusal as r:
            error = {"code": r.code, "message": r.message}
            if r.guidance:
                error["guidance"] = r.guidance
            headers = [("Retry-After", str(r.retry_after))] if r.retry_after else []
            self.send(r.status, json.dumps({"error": error}).encode(), headers=headers)

    def fake_extra(self, path):
        m = re.fullmatch(r"/fake/renditions/(\d+)/(thumbnail|full)\.svg", path)
        if m and int(m[1]) in self.fake.images:
            # Short: a browser opens 6 connections to a host, and slow stand-ins would hold
            # /api calls behind them, which renditions on runway's own origin never do.
            time.sleep(self.fake.delay / 3)
            svg = stand_in(self.fake.images[int(m[1])], m[2])
            return self.send(200, svg.encode(), "image/svg+xml", [("Cache-Control", "max-age=31536000")])
        m = re.fullmatch(r"/fake/fault/(502|504|500|off)", path)
        if m:
            self.fake.fault = None if m[1] == "off" else m[1]
            note = f"catalogue reads now answer {m[1]}" if self.fake.fault else "catalogue reads work again"
            return self.send(200, f"{note}\n".encode(), "text/plain; charset=utf-8")
        self.send(404, b"not found\n", "text/plain")

    def log_message(self, fmt, *args):
        if "/fake/renditions/" not in self.path:
            super().log_message(fmt, *args)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--port", type=int, default=8000)
    p.add_argument("--api", help="the backend's base URL, such as http://127.0.0.1:8082; without it the API is faked")
    p.add_argument("--page", type=int, default=3, help="the fake's page size (default 3, so the samples take several pages)")
    p.add_argument("--delay", type=float, default=0.35, help="seconds the fake waits before each answer (default 0.35)")
    p.add_argument("--fault", choices=sorted(FAULTS), help="the fake's catalogue reads fail with this status")
    args = p.parse_args()
    Handler.api = args.api.rstrip("/") if args.api else None
    Handler.fake = None if args.api else Fake(args.page, args.delay, args.fault)
    url = f"http://127.0.0.1:{args.port}"
    print(f"prototype on {url}, " + (f"the API proxied to {args.api}" if args.api else "the API faked from the samples"))
    if not args.api:
        print("  sign in as ada@example.com with the password: a long enough password")
        print("  unverified@example.com and disabled@example.com answer 403; mail is printed here")
        print(f"  {url}/fake/fault/502 (or 504, 500) makes catalogue reads fail; {url}/fake/fault/off ends it")
    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
