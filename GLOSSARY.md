# runway-site

The site where fashion designers browse the runway catalogue for inspiration, Like its Images and Save them to Boards. The catalogue's terms (Designer, Collection, Season, Category, Gender, City, Image Collection, Image, Rendition, Source, Hidden, Client, Catalogue API) are runway's and mean exactly what [runway's glossary](https://ferromancer.luna.monkeymeat.xyz/gitea/ferro/runway/src/branch/main/GLOSSARY.md) says.

## Language

### People

**User**:
A person with an account on the site, who signs in with an email address and a password.
_Avoid_: member, customer, account (for the person), Admin (runway's term for who signs in to its Admin Console)

**Display name**:
The name a User must give at sign-up and may change at any time, by which the site greets them. It is shown to that User alone and need not be unique; Users are told apart by their email address.
_Avoid_: username, handle, nickname, profile name

**Verified**:
Of a User: has followed the link sent to their email address. Only a Verified User signs in.
_Avoid_: confirmed, activated

**Disabled**:
Of a User: barred from signing in by a command on the host, with their Likes and Boards kept.
_Avoid_: banned, suspended, blocked, locked

### Saving

**Like**:
A User's private mark on one Image.
_Avoid_: favourite, heart, upvote, love

**Board**:
A User's named, private set of Images.
_Avoid_: collection (runway's Collection is a Designer's presentation), album, folder, moodboard, list

**Save**:
One Image on one Board, put there by the Board's User at a given time; to Save is to put it there.
_Avoid_: pin, bookmark, add

### Browsing

**Feed**:
The endless list of visible Images the site opens on, narrowed by filters, in the order the User picks: shuffled, the default, a fresh random order each time the Feed is opened; or newest first.
_Avoid_: timeline, stream, gallery, explore, home

**Grid**:
One of the two views of a list of Images: an endless masonry grid of thumbnails, each at its own aspect ratio.
_Avoid_: masonry, wall, gallery, tiles

**One at a time**:
The other view of a list of Images: one full-size Image after another.
_Avoid_: feed view, carousel, slideshow, lightbox, single view
